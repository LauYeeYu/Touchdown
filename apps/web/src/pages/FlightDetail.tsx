// One flight: the route at full size, the date, a sentence, the track map, dated local times, the aircraft.

import { useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { sentenceGap, t } from "@touchdown/i18n";
import { Link, useReachable } from "../lib/link.tsx";
import { BackLink } from "../lib/back.tsx";
import { extensionPercent, routeExtension } from "@touchdown/core/view";
import { airportName, cityName, completingFlights, divertedOrBack, turnedBack, daysBetween, fitTrackFile, flightAirport, flightDay, flightName, greatCircleKm, guessSeatPosition, liveryName, parseDateTime, privateOf, readTrackFile, sameLivery, toUtcIso, trackChangeFor, trackFileName, trackKml, type Airport, type Flight, type InboxChange, type RefIndex } from "@touchdown/core";
import { download } from "../lib/download.ts";
import { useApp } from "../data/context.tsx";
import { sortedFlights } from "../lib/views.ts";
import { airportWithCode, primaryCode, secondaryCode } from "../lib/codes.ts";
import { mapFlights, trackIndex } from "../lib/mapdata.ts";
import { trackSamples } from "../lib/trackStatus.ts";
import { useTypeInfo } from "../lib/typeInfo.ts";
import { airlineLabel, CABIN_LABEL, cityOf, clock, dateOnly, dayLong, dayMonthYear, dayShort, distance, durLong, localDay, modelLabel, offsetLabel, REASON_LABEL, shortAirport, TRACK_SOURCE, typeName } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { ShareButton } from "../components/ShareDialog.tsx";
import { linkFor, useShares } from "../data/shares.ts";
import { GlobePanel } from "../components/GlobePanel.tsx";
import { AltitudeChart } from "../components/charts.tsx";
import { Duration } from "../components/Duration.tsx";
import { HelpTip, Hint } from "../components/HelpTip.tsx";
import { flightVideo } from "../lib/videoContent.ts";
import type { VideoContent } from "../lib/video.ts";
import type { FigureContent } from "../lib/figure.ts";
import { flightFigure } from "../lib/preview.ts";
import { flightWords } from "../lib/figureWords.ts";
import { Credit, Photo } from "../components/Photo.tsx";
import { FlightPhotoChoice, RecordPhotos } from "../components/RecordPhotos.tsx";
import { Silhouette, trackMarker } from "../components/Silhouette.tsx";
import { flownIn, LiveryBand, photographedIn } from "../components/LiveryBand.tsx";
import { FindingList } from "../components/Findings.tsx";
import { toast } from "../components/overlay.tsx";
import { MenuButton } from "../components/Menu.tsx";
import { confirm, dueText, RemindLater } from "../components/PlannedReminder.tsx";
import { NotFound } from "./NotFound.tsx";
import { TimeCell } from "../components/TimeCell.tsx";
import { article, flightWhen } from "../lib/flightText.ts";
import { Name, voiceOf } from "../lib/voice.tsx";
import { FlightStamps } from "../components/Stamps.tsx";
import { tx } from "../lib/i18n.tsx";

/** A track file the user chose for the flight: what it would save, or why it cannot be used. */
type PickedTrack = { name: string; problem: string } | { name: string; read: number; change: Extract<InboxChange, { op: "track" }>; startKm: number | null; endKm: number | null; legs: number | null };

export function FlightDetail() {
  const { id } = useParams({ from: "/flights/$id" });
  const { app } = useApp();
  const { store, ref } = app;
  const navigate = useNavigate();
  const reachable = useReachable();
  // A share link leaves out what changes the log or is private (docs/32, "The public page"). Its sentences are about
  // a whole log's owner by name, or on a link to one record about nobody (lib/voice.tsx).
  const shared = app.readOnly;
  const voice = voiceOf(app);
  const who = voice.kind === "named" ? <Name name={voice.name} /> : null;
  const settings = app.settings();
  const unit = settings.distanceUnit ?? "km";
  const [showTicket, setShowTicket] = useState(false);
  const [picked, setPicked] = useState<PickedTrack | null>(null);
  const trackInput = useRef<HTMLInputElement>(null);
  const shareList = useShares(app.connection?.mode === "standard");
  const info = useTypeInfo();

  // Every flight, planned ones still to come too: the pager goes through them as Flights lists them.
  const all = sortedFlights(store, ref, { planned: true });
  const idx = all.findIndex((v) => v.f.id === id);
  if (idx < 0) return <NotFound what={shared ? t("flights.notFound.link") : t("flights.notFound.log")} back={{ to: "/flights", label: t("flights.allFlights") }} />;
  const v = all[idx]!;
  const f: Flight = v.f;
  // Kept in the flight's private row (docs/32, "Private data").
  const { ticketNumber } = privateOf(store, f.id);
  const prev = all[idx - 1];
  const next = all[idx + 1];
  // Each airport as it was on the flight's day: a flight before its airport moved is shown where it flew (docs/13).
  const A = flightAirport(ref, f, f.fromAirportId);
  const B = flightAirport(ref, f, f.divertedToAirportId ?? f.toAirportId);
  // Landed somewhere other than where it was going: diverted, or turned back to where it left (docs/10, "Diversions").
  const diverted = divertedOrBack(f);
  // The flight that took the user on after this one landed elsewhere, and the one this flight took them on after: the
  // pairs Routes counts once, worked out from the flights (completingFlights), never stored.
  const completes = completingFlights(all.map((o) => o.f));
  const onward = [...completes].find(([, c]) => c.after.id === f.id)?.[0];
  const onwardFlight = onward ? store.get("flights", onward) : null;
  const completed = completes.get(f.id)?.after ?? null;
  const airframe = store.get("airframes", f.airframeId);
  const track = trackIndex(store).get(f.id) ?? null;
  // The recorded positions with what was recorded at each, for the map's and the globe's hover.
  const samples = track ? trackSamples(store, f.id) : [];
  // Pointing at the track shows the flight's aircraft there, its type from above.
  const marker = trackMarker(f.typeCode, info, ref);
  const takeoffMs = f.takeoffAt ? Date.parse(f.takeoffAt) : NaN;
  const takeoff = Number.isNaN(takeoffMs) ? null : takeoffMs / 1000;
  // The route as the maps draw it: the recorded stretches and the gaps between them.
  const mark = A && B ? mapFlights([v], ref, unit, new Set(), store, Infinity)[0]! : null;
  const trackRow = store.all("tracks").find((t) => t.flightId === f.id);
  const findings = app.findingsFor("flights", f.id);
  // A planned flight still to come (docs/31, "Planned flights"); one whose time has passed is due, not confirmed yet.
  const upcoming = v.status === "upcoming";
  const onThis = f.airframeId ? all.filter((o) => o.f.airframeId === f.airframeId && (o.status !== "upcoming" || o.f.id === f.id)) : [v];
  const spotted = f.airframeId ? store.all("sightings").filter((s) => s.airframeId === f.airframeId).sort((a, b) => (a.seenOn ?? "").localeCompare(b.seenOn ?? "")) : [];
  const built = airframe?.firstFlightDate?.slice(0, 4) ?? null;
  const age = built && v.day ? Number(v.day.slice(0, 4)) - Number(built) : null;
  const typeText = f.model ? modelLabel(f.model, f.typeCode, ref, settings.modelNaming ?? "standard") : typeName(f.typeCode, ref);
  const day = v.day;
  // A special livery takes the stage: the band under the sentence shows the aircraft's photo, so its card does not.
  const livery = f.specialLivery?.trim() ? liveryName(f.specialLivery) : null;
  const picture = app.pictureFor("flights", f.id, f.airframeId);
  // The aircraft's card needs one of these to show: a registration, the aircraft's record or a photo of the flight.
  // A planned flight often has none yet, so the page leaves the card out and lists the type with the seat.
  const hasCard = Boolean(f.registration || airframe || picture);
  const cardName = f.registration ?? (typeText || t("aircraft.noRegistration"));
  const spottedInLivery = spotted.filter((s) => sameLivery(s.specialLivery, f.specialLivery));

  const slipped = f.takeoffAt && f.scheduledDate ? daysBetween(f.scheduledDate, localDay(f.takeoffAt)!) : 0;
  const { kind, landing, landingPart, days: landDays } = flightWhen(f.takeoffAt, f.landingAt, v.min);
  // The time under each airport in the heading, at that airport: takeoff and landing, else the ticket's, a planned
  // flight's. The landing's day after the takeoff's, as the times strip counts it.
  const leaves = f.takeoffAt ?? f.departureScheduledAt;
  const arrives = f.landingAt ?? f.arrivalScheduledAt;
  const laterDays = leaves && arrives ? daysBetween(localDay(leaves)!, localDay(arrives)!) : 0;
  const guessed = !f.seatPosition ? guessSeatPosition(f.seat, ref.familyIdOf(f.typeCode)) : null;

  const scrollToAircraft = () => {
    document.getElementById("aircraft")?.scrollIntoView({ behavior: "smooth", block: "start" });
    const card = document.getElementById("aircraft-card");
    if (card) {
      card.classList.remove("is-flash");
      void card.offsetWidth;
      card.classList.add("is-flash");
    }
  };
  const phraseProps = {
    role: "button" as const,
    tabIndex: 0,
    onClick: scrollToAircraft,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        scrollToAircraft();
      }
    },
  };

  // The flight in a sentence: its number, else "the flight", and its date when known.
  const subject = subjectWords(f);
  // Where the flight that took the user on would leave from and go: where this one landed, and where it was going.
  const onwardWords = divertedWords(f, B, ref);
  const remove = () => {
    const linked = linkFor(shareList, "flight", f.id) ? "yes" : "no";
    if (!window.confirm(t("flights.detail.delete.confirm", { ...subject, linked }))) return;
    app.deleteRecord("flights", f.id);
    toast(t("flights.detail.delete.done"));
    navigate({ to: "/flights" });
  };

  // A recorded track from a file (docs/23, "Sources"): checked against the flight and shown before it is saved,
  // then saved as a one-change import, so the Import page's history can undo it.
  const pickTrack = async (file: File) => {
    const read = readTrackFile(file.name, await file.text());
    if ("error" in read) return setPicked({ name: file.name, problem: read.error });
    const fit = fitTrackFile(read.points, f, ref);
    if ("problem" in fit) return setPicked({ name: file.name, problem: fit.problem });
    setPicked({ name: file.name, read: fit.points.length, change: trackChangeFor(f.id, { ...read, points: fit.points }, fit.coverage), startKm: fit.startKm, endKm: fit.endKm, legs: fit.legs });
  };
  const saveTrack = () => {
    if (!picked || "problem" in picked) return;
    app.applyChanges([picked.change], () => true, picked.name);
    setPicked(null);
    toast(trackRow ? t("flights.detail.track.replacedToast") : t("flights.detail.track.savedToast"));
  };
  const dropTrack = () => {
    if (!window.confirm(t("flights.detail.track.removeConfirm", subject))) return;
    app.applyChanges([{ op: "removeTrack", flightId: f.id }], () => true, t("flights.detail.track.removedBatch", subject));
    toast(t("flights.detail.track.removedToast"));
  };
  const chooseTrack = () => trackInput.current?.click();
  // The recorded track as KML: it opens in Google Earth in 3D and plays back there, and it reads back in here.
  const downloadTrack = () => {
    if (!trackRow || !A || !B) return;
    const points = store
      .all("track_points")
      .filter((p) => p.trackId === trackRow.id)
      .map((p) => ({ t: p.t, lat: p.lat, lon: p.lon, altitudeFt: p.altitudeFt, groundSpeedKt: p.groundSpeedKt, headingDeg: p.headingDeg }));
    const title = [flightName(f) ?? t("flights.flight"), `${v.fromCode} → ${v.toCode}`, v.day ? dayMonthYear(v.day) : null].filter(Boolean).join(" · ");
    const name = trackFileName(flightName(f), A.iata ?? A.icao ?? v.fromCode, B.iata ?? B.icao ?? v.toCode, v.day, "kml");
    download(name, trackKml(points, { title, source: trackRow.attribution }), "application/vnd.google-earth.kml+xml");
  };
  const pickedPanel = picked && (
    <div className={`finding track-file${"problem" in picked ? " finding--error" : ""}`} role="status">
      <Icon name={"problem" in picked ? "circle-x" : "route"} />
      <div className="finding__body">
        <span className="finding__rule">{picked.name}</span>
        <p className="finding__text">{"problem" in picked ? t("flights.detail.track.unusable", { problem: picked.problem }) : trackSummary(picked)}</p>
        <div className="finding__actions">
          {!("problem" in picked) && (
            <button type="button" className="btn btn--primary btn--small" onClick={saveTrack}>
              <Icon name="check" />
              {trackRow ? t("flights.detail.track.replace") : t("flights.detail.track.save")}
            </button>
          )}
          <button type="button" className="btn btn--quiet btn--small" onClick={chooseTrack}>
            {t("flights.detail.track.another")}
          </button>
          <button type="button" className="btn btn--quiet btn--small" onClick={() => setPicked(null)}>
            {t("common.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
  function trackSummary(p: Extract<PickedTrack, { change: unknown }>): string {
    const c = p.change;
    const first = toUtcIso(c.points[0]![0] * 1000);
    const last = toUtcIso(c.points[c.points.length - 1]![0] * 1000);
    const ends = c.coverage === "partial" && p.startKm !== null && p.endKm !== null;
    const source = TRACK_SOURCE[c.provider];
    const summary = t("flights.detail.track.summary", {
      coverage: ends ? "partialEnds" : c.coverage,
      startKm: ends ? Math.round(p.startKm!) : "",
      endKm: ends ? Math.round(p.endKm!) : "",
      from: v.fromCode,
      to: v.toCode,
      thinned: p.read > c.points.length ? "yes" : "no",
      read: p.read,
      kept: c.points.length,
      distance: distance(c.distanceKm, unit),
      date: dayMonthYear(first.slice(0, 10)),
      start: first.slice(11, 16),
      end: last.slice(11, 16),
      known: source ? "yes" : "no",
      source: source ?? "",
    });
    const cut = p.legs ? t("flights.detail.track.legs", { legs: p.legs }) : null;
    const old = trackRow?.provider ? TRACK_SOURCE[trackRow.provider] : undefined;
    const replaces = trackRow ? t("flights.detail.track.replaces", { known: old ? "yes" : "no", source: old ?? "" }) : null;
    return [summary, cut, replaces].filter(Boolean).join(" ");
  }

  const altitude =
    track && trackRow
      ? store
          .all("track_points")
          .filter((p) => p.trackId === trackRow.id && p.altitudeFt !== null)
          .sort((a, b) => a.seq - b.seq)
      : [];
  // The distance flown beyond the great circle, once its track's positions are in this browser.
  const extension = track ? routeExtension(store, ref, f) : null;
  // What the flight's distance is: entered, flown along its track, or the great circle (core flightDistanceKm).
  const distanceBasis = f.distanceKmOverride !== null && f.distanceKmOverride !== undefined ? "entered" : v.flown ? "track" : "greatCircle";
  const greatCircle = greatCircleKm(f, ref);
  /**
   * The flight's map as an image (components/FigureDialog.tsx), with the words the page shows (lib/figureWords.ts):
   * its name and route, its day and distance, and its figures. Never a private field.
   */
  const figureContent = (): FigureContent => ({ flights: flightFigure(app, f), ...flightWords({ store, ref, settings }, v) });
  /** The image's and the video's file name: the flight's name, route and day, as a track's. */
  const fileName = (ext: string) => trackFileName(flightName(f), A?.iata ?? A?.icao ?? v.fromCode, B?.iata ?? B?.icao ?? v.toCode, v.day, ext);
  /** The flight as a video (components/VideoDialog.tsx): the image's title, line and statistics, the aircraft along its track. */
  const videoContent = (): VideoContent => {
    const words = figureContent();
    return flightVideo(app, v, { title: words.title ?? "", subtitle: words.subtitle, stats: words.stats });
  };
  const t0 = altitude[0]?.t ?? 0;
  const fromOffset = f.takeoffAt ? parseDateTime(f.takeoffAt)!.offsetMin : 0;

  // The route on a globe, under its legend row, in a box 430px high (280px when narrow), with the great circle dashed
  // beside a recorded track.
  const mapHead = (
    <span className="legend__keys">
        {track ? (
          <>
            {/* What the legend's items mean, and where the track comes from, on hover or a tap (components/HelpTip.tsx). */}
            <Hint className="legend__item" text={[t("flights.detail.legend.recordedTitle"), trackRow?.attribution].filter(Boolean).join(" ")}>
              <span className="swatch-line" />
              {t("flights.detail.recordedTrack")}
            </Hint>
            {!!mark?.gaps?.length && (
              <Hint className="legend__item" text={t("flights.detail.legend.gapTitle")}>
                <span className="swatch-line swatch-line--unrecorded" />
                {t("flights.legend.notRecorded")}
              </Hint>
            )}
            {/* A flight that turned back has no great circle. */}
            {!turnedBack(f) && (
              <span className="legend__item">
                <span className="swatch-line swatch-line--faint" />
                {t("flights.detail.legend.greatCircle")}
              </span>
            )}
          </>
        ) : trackRow && !shared ? (
          <Hint className="legend__item" text={t("flights.detail.legend.syncTitle")}>
            <span className="swatch-line" />
            {t("flights.detail.legend.notHere")}
          </Hint>
        ) : !trackRow && turnedBack(f) ? (
          <span className="legend__item">{t("flights.row.track.back.title")}</span>
        ) : (
          <span className="legend__item">
            <span className="swatch-line" />
            {trackRow ? t("flights.detail.legend.loading") : t("flights.detail.legend.none")}
          </span>
        )}
    </span>
  );
  // The airports as the route's heading reads them out, or nothing for an unknown one.
  const heroFrom = shortAirport(A, ref) || f.fromRaw || "";
  const heroTo = shortAirport(flightAirport(ref, f, f.toAirportId), ref) || f.toRaw || "";
  const routeWhat = { numbered: subject.numbered, flight: subject.flight, from: A ? shortAirport(A, ref) : "", to: B ? shortAirport(B, ref) : "" };
  const routeMap =
    !A || !B ? null : (
      <GlobePanel
        className="globe-panel--route"
        closeUp
        fingerScrolls
        flights={mark ? [mark] : []}
        spots={[]}
        greatCircles={track && !turnedBack(f) ? [[[A.lon, A.lat], [B.lon, B.lat]]] : undefined}
        samples={samples}
        takeoff={takeoff}
        marker={marker}
        airportMark={(id) => {
          const a = flightAirport(ref, f, id);
          return a ? { code: primaryCode(a), at: [a.lon, a.lat] } : null;
        }}
        head={mapHead}
        label={t("flights.detail.map.globe", routeWhat)}
        onAirportClick={reachable("/airports/$id", undefined) ? (airport) => navigate({ to: "/airports/$id", params: { id: airport } }) : undefined}
      />
    );

  return (
    <div className="page">
      <nav className="crumbs" aria-label={t("flights.detail.nav")}>
        <BackLink to="/flights">
          <Icon name="arrow-left" /> {t("flights.allFlights")}
        </BackLink>
        <span className="crumbs__pager">
          {prev && (
            <Link to="/flights/$id" params={{ id: prev.f.id }} title={t("flights.detail.previous")}>
              <Icon name="arrow-left" />
              {flightName(prev.f) ?? `${prev.fromCode} → ${prev.toCode}`}
            </Link>
          )}
          {next && (
            <Link to="/flights/$id" params={{ id: next.f.id }} title={t("flights.detail.next")}>
              {flightName(next.f) ?? `${next.fromCode} → ${next.toCode}`}
              <Icon name="arrow-right" />
            </Link>
          )}
        </span>
      </nav>

      <div className="route-hero">
        <div className="route-hero__end">
          <h1 className="route-hero__code" aria-label={t("flights.detail.hero.from", { flight: flightName(f) ?? t("flights.flight"), known: heroFrom ? "yes" : "no", airport: heroFrom })}>
            {primaryCode(A, f.fromRaw)}
          </h1>
          {leaves && <HeroTime dt={leaves} scheduled={!f.takeoffAt} label={t("flights.detail.time.takeoff", { code: v.fromCode })} />}
          <p className="route-hero__place">
            <span className="route-hero__city">{A ? (cityName(A) ?? airportName(A)) : (f.fromRaw ?? t("flights.detail.hero.unknown"))}</span>
            {A && <HeroAirportLink airport={A} />}
          </p>
        </div>
        <div className="route-hero__mid" aria-hidden="true">
          <svg viewBox="0 0 200 56" preserveAspectRatio="none">
            <path className="arcline" d="M4 50 C 50 4, 150 4, 196 50" vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="route-hero__stat">
            {v.min !== null && (
              <b>
                <Duration min={v.min} pad={false} />
              </b>
            )}
            {v.min !== null && v.km !== null && <span className="route-hero__dot"> · </span>}
            {v.km !== null && <span className="route-hero__km">{distance(v.km, unit)}</span>}
          </div>
        </div>
        <div className="route-hero__end route-hero__end--to">
          <p className="route-hero__code" aria-label={t("flights.detail.hero.to", { known: heroTo ? "yes" : "no", airport: heroTo })}>
            {primaryCode(B, f.toRaw)}
          </p>
          {arrives && <HeroTime dt={arrives} scheduled={!f.landingAt} label={t("flights.detail.time.landing", { code: v.toCode })} days={laterDays} />}
          <p className="route-hero__place">
            <span className="route-hero__city">{B ? (cityName(B) ?? airportName(B)) : (f.toRaw ?? t("flights.detail.hero.unknown"))}</span>
            {B && <HeroAirportLink airport={B} />}
            {/* Landed somewhere other than where it was going: said under where it landed, in the flown ink. */}
            {diverted && (
              <span className="route-hero__diverted">
                {tx("flights.detail.hero.diverted", { back: turnedBack(f) ? "yes" : "no", code: primaryCode(flightAirport(ref, f, f.toAirportId), f.toRaw) }, { part: (text) => <span className="route-hero__diverted-part">{text}</span> })}
              </span>
            )}
          </p>
        </div>
      </div>
      <div className="flight-date-row">
        <p className="flight-date">
          <b>{day ? dayLong(day) : t("flights.detail.noDate")}</b>
          {flightName(f) && ` · ${flightName(f)}`}
          {f.airlineId && ` · ${airlineLabel(f.airlineId, ref)}`}
          {upcoming && <span className="pill flight-date__pill">{t("flights.list.planned")}</span>}
          {diverted && <span className="pill flight-date__pill">{t("flights.list.diverted", { back: turnedBack(f) ? "yes" : "no" })}</span>}
        </p>
        {shared ? (
          samples.length > 1 && (
            <div className="actions">
              <button type="button" className="btn btn--quiet btn--small" onClick={downloadTrack}>
                <Icon name="download" />
                {t("flights.detail.track.kml")}
              </button>
            </div>
          )
        ) : (
          <div className="actions">
            <Link className="btn btn--quiet btn--small" to="/flights/$id/edit" params={{ id: f.id }}>
              <Icon name="pencil" />
              {t("common.edit")}
            </Link>
            {/* The link, the image and the video, in one dialog: the video where both airports are known. */}
            <ShareButton kind="flight" subject={f.id} image={{ content: figureContent, name: fileName }} video={A && B ? { content: videoContent, name: fileName("mp4") } : undefined} />
            {/* A flight has no track before it flies. */}
            {upcoming ? null : trackRow ? (
              <MenuButton
                className="btn btn--quiet btn--small"
                label={t("flights.detail.recordedTrack")}
                items={[
                  ...(samples.length > 1 ? [{ label: t("flights.detail.track.menu.download"), icon: <Icon name="download" />, onSelect: downloadTrack }] : []),
                  { label: t("flights.detail.track.menu.replace"), icon: <Icon name="upload" />, onSelect: chooseTrack },
                  { label: t("flights.detail.track.menu.remove"), icon: <Icon name="trash" />, onSelect: dropTrack },
                ]}
              >
                <Icon name="route" />
                {t("flights.detail.track.menu.button")}
              </MenuButton>
            ) : (
              <>
                <button type="button" className="btn btn--quiet btn--small" onClick={chooseTrack} title={t("flights.detail.track.add.title")}>
                  <Icon name="route" />
                  {t("flights.detail.track.add.label")}
                </button>
                {/* The title's words, for a phone, which shows no title. */}
                <HelpTip touch label={t("flights.detail.track.add.about")} text={t("flights.detail.track.add.title")} />
              </>
            )}
            {/* Landed elsewhere, and no flight after it took the user on yet: the form for that flight, filled in. */}
            {diverted && !upcoming && !onwardFlight && (
              <>
                <Link className="btn btn--quiet btn--small" to="/flights/new" search={{ after: f.id }} title={t("flights.detail.onward.add.title", onwardWords)}>
                  <Icon name="tickets-plane" />
                  {t("flights.detail.onward.add.label")}
                </Link>
                <HelpTip touch label={t("flights.detail.onward.add.about")} text={t("flights.detail.onward.add.title", onwardWords)} />
              </>
            )}
            <button type="button" className="btn btn--quiet btn--small" onClick={remove}>
              <Icon name="trash" />
              {t("common.delete")}
            </button>
            <input
              ref={trackInput}
              type="file"
              accept=".csv,.kml,.gpx,text/csv,application/vnd.google-earth.kml+xml,application/gpx+xml"
              className="visually-hidden"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void pickTrack(file);
                e.target.value = "";
              }}
            />
          </div>
        )}
      </div>

      <p className="lead lead--flight">
        {/* A planned flight: still to come, or in the owner's app, its time passed and not confirmed yet. */}
        {upcoming ? tx("flights.detail.planned.lead", {
          voice: voice.kind,
          name: who,
          from: cityOf(f.fromAirportId, ref) || (f.fromRaw ?? ""),
          to: cityOf(f.divertedToAirportId ?? f.toAirportId, ref) || (f.toRaw ?? ""),
        }) : v.status === "due" && !shared ? t("flights.detail.planned.leadDue", {
          from: cityOf(f.fromAirportId, ref) || (f.fromRaw ?? ""),
          to: cityOf(f.divertedToAirportId ?? f.toAirportId, ref) || (f.toRaw ?? ""),
        }) : tx(
          "flights.detail.lead",
          {
            kind,
            airborne: v.min !== null ? "yes" : "no",
            duration: v.min !== null ? durLong(v.min) : "",
            aircraft: f.registration ? (typeText ? "both" : "reg") : typeText ? "type" : "none",
            reg: f.registration ?? "",
            article: typeText ? article(typeText) : "a",
            type: typeText,
            livery: livery && (f.registration || typeText) ? "yes" : "no",
            liveryName: livery ?? "",
            built: built ? "yes" : "no",
            year: built ?? "",
            // A diverted flight's landing is said by the sentence after, which names where it was going.
            landing: B && !diverted ? landing : "none",
            city: B ? (cityName(B) ?? airportName(B)) : "",
            landingPart,
            days: landDays,
          },
          {
            phrase: (text) =>
              hasCard ? (
                <span className="phrase phrase--flown" {...phraseProps}>
                  {text}
                </span>
              ) : (
                text
              ),
          },
        )}
        {diverted && !upcoming && v.status !== "due" && (
          <>
            {sentenceGap()}
            {t("flights.detail.diverted", divertedWords(f, B, ref))}
            {onwardFlight && (
              <>
                {sentenceGap()}
                {tx("flights.detail.onward", { ...subjectWords(onwardFlight), planned: divertedWords(f, B, ref).planned }, { link: (text) => <Link to="/flights/$id" params={{ id: onwardFlight.id }}>{text}</Link> })}
              </>
            )}
          </>
        )}
        {completed && (
          <>
            {sentenceGap()}
            {tx(
              "flights.detail.completes",
              { ...subjectWords(completed), ...divertedWords(completed, flightAirport(ref, completed, completed.divertedToAirportId), ref) },
              { link: (text) => <Link to="/flights/$id" params={{ id: completed.id }}>{text}</Link> },
            )}
          </>
        )}
        {onThis.length > 1 && (
          <>
            {sentenceGap()}
            {tx("flights.detail.flownOn", { voice: voice.kind, name: who, count: onThis.length })}
          </>
        )}{sentenceGap()}
        {spotted[0] && (
          <span className="phrase phrase--spotted" {...phraseProps}>
            {tx("flights.detail.photographed", {
              voice: voice.kind,
              name: who,
              place: spotted[0].airportId ? "yes" : "no",
              city: spotted[0].airportId ? (cityName(ref.airport(spotted[0].airportId)) ?? shortAirport(spotted[0].airportId, ref)) : "",
              dated: spotted[0].seenOn ? "yes" : "no",
              date: spotted[0].seenOn ? dateOnly(spotted[0].seenOn, { day: "numeric", month: "long", year: "numeric" }) : "",
            })}
          </span>
        )}
      </p>

      {livery && (
        <LiveryBand
          names={[livery]}
          reg={f.registration}
          own={picture}
          alt={t("flights.detail.livery.alt", { registered: f.registration ? "yes" : "no", reg: f.registration ?? "", type: typeText })}
          linked={!!(airframe && f.registration)}
          about={
            <>
              {airframe && f.registration ? (
                <Link className="stretch__link" to="/aircraft/$id" params={{ id: airframe.id }}>
                  {f.registration}
                </Link>
              ) : (
                f.registration
              )}
              {[typeText, f.airlineId && airlineLabel(f.airlineId, ref)].filter(Boolean).map((t) => ` · ${t}`)}
            </>
          }
          facts={[
            { label: t("flights.detail.livery.flownIn"), value: flownIn(onThis.filter((o) => sameLivery(o.f.specialLivery, f.specialLivery)).length, onThis.length) },
            ...(spottedInLivery.length ? [{ label: t("flights.detail.livery.photographedIn"), value: photographedIn(spottedInLivery.map((s) => s.seenOn)) }] : []),
          ]}
        />
      )}
      {v.status === "due" && !shared && (
        /* As the track file's panel: the reminder's words, then Confirm, Update and "Remind me later". */
        <div className="finding planned-band" role="status">
          <Icon name="tickets-plane" />
          <div className="finding__body">
            <p className="finding__text">
              {dueText(f, ref)}
              {sentenceGap()}
              {t("flights.planned.delete")}
            </p>
            <div className="finding__actions">
              <button type="button" className="btn btn--primary btn--small" onClick={() => confirm(app, f.id)}>
                <Icon name="check" />
                {t("flights.planned.confirm")}
              </button>
              <Link className="btn btn--quiet btn--small" to="/flights/$id/edit" params={{ id: f.id }}>
                <Icon name="pencil" />
                {t("flights.planned.update")}
              </Link>
              <RemindLater app={app} ids={[f.id]} />
            </div>
          </div>
        </div>
      )}
      {pickedPanel}
      {routeMap}

      {(f.boardingAt || f.takeoffAt || f.landingAt || f.departureScheduledAt || f.arrivalScheduledAt || v.km !== null || extension) && (
        <div className="times">
          {f.boardingAt && <TimeCell label={t("flights.detail.time.boarding")} dt={f.boardingAt} />}
          {/* The ticket's times, until the flight's own are known: a planned flight's (docs/31, "Planned flights"). */}
          {f.departureScheduledAt && !f.takeoffAt && <TimeCell label={t("flights.detail.time.departure", { code: v.fromCode })} dt={f.departureScheduledAt} />}
          {f.arrivalScheduledAt && !f.landingAt && <TimeCell label={t("flights.detail.time.arrival", { code: v.toCode })} dt={f.arrivalScheduledAt} />}
          {f.takeoffAt && (
            <TimeCell
              label={t("flights.detail.time.takeoff", { code: v.fromCode })}
              dt={f.takeoffAt}
              extra={
                slipped > 0 &&
                f.scheduledDate && (
                  <p className="time__date">{tx("flights.detail.time.scheduled", { date: dateOnly(f.scheduledDate) }, { late: (text) => <span className="plus-day">{text}</span> })}</p>
                )
              }
            />
          )}
          {f.landingAt && (
            <div className="time">
              <p className="time__label">{t("flights.detail.time.landing", { code: v.toCode })}</p>
              <p className="time__clock">{clock(f.landingAt)}</p>
              <p className="time__date">
                {dayShort(localDay(f.landingAt)!)} · {offsetLabel(f.landingAt)}
                {landDays > 0 && <span className="plus-day">{t("flights.detail.time.plusDays", { count: landDays })}</span>}
              </p>
            </div>
          )}
          {v.min !== null && (
            <div className="time">
              <p className="time__label">{t("flights.detail.time.inAir")}</p>
              <p className="time__clock">
                <Duration min={v.min} />
              </p>
            </div>
          )}
          {v.km !== null && (
            <div className="time">
              <p className="time__label">
                {t("flights.detail.distance.label", { basis: distanceBasis })}
                {distanceBasis === "track" && v.flown?.minimum && <HelpTip label={t("flights.detail.distance.about")} text={t("flights.detail.distance.minimum")} />}
              </p>
              <p className="time__clock">{distance(v.km, unit)}</p>
              <p className="time__date">
                {distanceBasis === "track" ? (greatCircle !== null ? t("flights.detail.time.greatCircle", { distance: distance(greatCircle, unit) }) : "") : t("flights.detail.distance.basis", { basis: distanceBasis })}
              </p>
            </div>
          )}
          {extension && (
            <div className="time">
              <p className="time__label">
                {t("flights.detail.extension.label")}
                <HelpTip label={t("stats.extension.about")} text={t("flights.detail.extension.title", { minimum: extension.minimum ? "yes" : "no" })} />
              </p>
              <p className="time__clock">{extensionPercent(extension.percent)}</p>
              <p className="time__date">{t("flights.detail.extension.detail", { extra: distance(extension.extraKm, unit) })}</p>
            </div>
          )}
        </div>
      )}

      {altitude.length > 10 && (
        <section className="section" aria-labelledby="alt-title">
          <div className="section__head">
            <h2 className="section__title" id="alt-title">
              {t("flights.detail.altitude.title")}
            </h2>
            {trackRow?.attribution ? (
              <Hint className="section__aside" text={trackRow.attribution}>
                {t("common.count.points", { count: altitude.length })}
              </Hint>
            ) : (
              <span className="section__aside">{t("common.count.points", { count: altitude.length })}</span>
            )}
          </div>
          <div className="chart">
            <AltitudeChart
              points={altitude.map((p) => {
                const local = new Date((p.t + fromOffset * 60) * 1000).toISOString().slice(11, 16);
                return { min: (p.t - t0) / 60, alt: p.altitudeFt ?? 0, gs: p.groundSpeedKt, clock: t("flights.detail.altitude.clock", { time: local, code: v.fromCode }) };
              })}
            />
          </div>
        </section>
      )}

      <section className={hasCard ? "section detail-grid" : "section"}>
        {hasCard && (
          <div id="aircraft">
            <div className="section__head">
              <h2 className="section__title">{t("flights.detail.aircraft.title")}</h2>
              <FlightPhotoChoice flightId={f.id} name={f.registration ?? typeText} />
            </div>
            {/* The whole card opens the aircraft's page, as on Home; the flights listed in it keep their own links. */}
            <article className={`card aircraft-card${airframe ? " stretch" : ""}`} id="aircraft-card">
              {!livery && <Photo reg={f.registration} own={picture} alt={`${f.registration ?? ""}, ${typeText}`} />}
              <div className="card__body">
                {/* The registration and the type, with the type's silhouette at the right (G11), as the lists draw it. */}
                <div className="card__head">
                  <div className="card__name">
                    {airframe ? (
                      <Link className="card__reg stretch__link" to="/aircraft/$id" params={{ id: airframe.id }}>
                        {cardName}
                      </Link>
                    ) : (
                      <span className="card__reg">{cardName}</span>
                    )}
                    <span className="card__type">
                      {[f.registration ? typeText : "", f.airlineId ? airlineLabel(f.airlineId, ref) : ""].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                  <Silhouette code={f.typeCode} size={48} />
                </div>
                <ul className="card__events">
                  {onThis.map((o) => (
                    <li key={o.f.id}>
                      <span className="dot dot--flown" />
                      {/* One item beside the dot, so the date follows the link with no gap before its comma. */}
                      <span>
                        {o.f.id === f.id ? (
                          t("flights.detail.aircraft.thisFlight")
                        ) : (
                          <Link to="/flights/$id" params={{ id: o.f.id }}>
                            {o.f.flightNumber ?? t("flights.flight")} {o.fromCode} → {o.toCode}
                          </Link>
                        )}
                        {o.day && `, ${dayMonthYear(o.day)}`}
                      </span>
                    </li>
                  ))}
                  {spotted.map((s) => (
                    <li key={s.id}>
                      <span className="dot dot--spotted" />
                      {t("flights.detail.aircraft.spotted", { place: s.airportId ? "yes" : "no", airport: s.airportId ? airportWithCode(s.airportId, ref) : "" })}
                      {s.seenOn && `, ${dayMonthYear(s.seenOn)}`}
                    </li>
                  ))}
                </ul>
                {airframe && (
                  <p className="identity">
                    <Icon name="info" />
                    <span>
                      {t("flights.detail.aircraft.identity", {
                        aged: age !== null && built ? "yes" : "no",
                        built: built ?? "",
                        age: age ?? 0,
                        serial: airframe.provisional ? "unknown" : "known",
                        msn: airframe.msn ?? "",
                      })}
                    </span>
                  </p>
                )}
                {!livery && <Credit reg={f.registration} own={picture} />}
              </div>
            </article>
          </div>
        )}
        <div>
          <div className="section__head">
            <h2 className="section__title">{t("flights.detail.seat.title")}</h2>
          </div>
          <dl className={hasCard ? "dl" : "dl dl--wide"}>
            <div>
              <dt>{t("flights.detail.seat.seat")}</dt>
              <dd>
                {f.seat ?? "—"}
                {f.seatPosition && <span className="muted"> · {t("flights.detail.seat.position", { position: f.seatPosition })}</span>}
                {guessed && <span className="muted"> · {t("flights.detail.seat.guess", { position: guessed })}</span>}
              </dd>
            </div>
            <div>
              <dt>{t("flights.detail.seat.cabin")}</dt>
              <dd>{f.cabinClass ? CABIN_LABEL[f.cabinClass] : "—"}</dd>
            </div>
            <div>
              <dt>{t("flights.detail.seat.fare")}</dt>
              <dd>
                {f.fareBrand ?? (f.bookingClass ? "" : "—")}
                {f.bookingClass && <span className="muted">{f.fareBrand ? " · " : ""}{t("flights.detail.seat.bookingClass", { code: f.bookingClass })}</span>}
              </dd>
            </div>
            {f.reason && (
              <div>
                <dt>{t("flights.detail.seat.reason")}</dt>
                <dd>{REASON_LABEL[f.reason]}</dd>
              </div>
            )}
            <div>
              <dt>{t("flights.detail.seat.flight")}</dt>
              <dd>
                {f.flightNumber ?? "—"}
                {f.flightNumber && ref.operator(f.airlineId)?.icao && <span className="muted"> · {ref.operator(f.airlineId)!.icao}{f.flightNumber.replace(/^[A-Z0-9]{2}/, "")}</span>}
              </dd>
            </div>
            <div>
              <dt>{t("flights.detail.seat.airports")}</dt>
              <dd>
                {[A?.iata, A?.icao].filter(Boolean).join(" / ") || f.fromRaw} → {[B?.iata, B?.icao].filter(Boolean).join(" / ") || f.toRaw}
              </dd>
            </div>
            {/* The card names the type, so the list does only without one. */}
            {!hasCard && typeText && (
              <div>
                <dt>{t("flights.detail.seat.type")}</dt>
                <dd>{typeText}</dd>
              </div>
            )}
            {(f.departureGate || f.departureTerminal) && (
              <div>
                <dt>{t("flights.detail.seat.gate")}</dt>
                <dd>
                  {f.departureTerminal && `${t("flights.detail.seat.terminal", { terminal: f.departureTerminal })} · `}
                  {f.departureGate}
                </dd>
              </div>
            )}
            {(f.specialLivery || f.livery) && (
              <div>
                <dt>{t("flights.detail.seat.livery")}</dt>
                <dd>
                  {livery ?? f.livery}
                  {livery && <span className="muted"> · {t("flights.detail.seat.special")}</span>}
                </dd>
              </div>
            )}
            {!shared && (
              <div>
                <dt>{t("flights.detail.seat.ticket")}</dt>
                <dd>
                  {!ticketNumber ? (
                    <span className="muted">{t("flights.detail.seat.notRecorded")}</span>
                  ) : showTicket ? (
                    <>
                      {ticketNumber}{sentenceGap()}
                      <button type="button" className="link-btn link-btn--after" onClick={() => setShowTicket(false)}>
                        {t("flights.detail.seat.hide")}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="muted">{t("flights.detail.seat.hidden")}</span>{sentenceGap()}
                      <button type="button" className="link-btn link-btn--after" onClick={() => setShowTicket(true)}>
                        {t("flights.detail.seat.show")}
                      </button>
                    </>
                  )}
                </dd>
              </div>
            )}
          </dl>
          {/* A link to one record lacks the rest of the log its stamps depend on (docs/31, "Stamps"). */}
          {voice.kind !== "none" && <FlightStamps flight={f} />}
          {f.notes && (
            <>
              <h3 className="subhead">{t("flights.detail.notes")}</h3>
              <p className="notes">{f.notes}</p>
            </>
          )}
          <h3 className="subhead">{t("flights.detail.source.title")}</h3>
          <p className="status-line">
            <Icon name="info" />
            <span>{t("flights.detail.source.text", { source: f.sourceKind ?? "manual" })}</span>
          </p>
          {findings.length ? (
            <FindingList findings={findings} />
          ) : (
            <p className="status-line status-line--good">
              <Icon name="circle-check" />
              <span>{t("flights.detail.checksPassed")}</span>
            </p>
          )}
        </div>
      </section>

      {/* The flight's own photos: taken on board (its cockpit, its cabin, the view from its window), or of it at the gate. */}
      <RecordPhotos table="flights" id={f.id} name={flightName(f) ?? f.registration ?? typeText} look="section" />

      <nav className="pager-foot" aria-label={t("flights.detail.pager")}>
        {prev ? (
          <Link className="prev" to="/flights/$id" params={{ id: prev.f.id }}>
            <small>{t("flights.detail.previous")}</small>
            <span>
              {flightName(prev.f) ?? t("flights.flight")} · {prev.fromCode} → {prev.toCode}
            </span>
          </Link>
        ) : (
          <span />
        )}
        {next && (
          <Link className="next" to="/flights/$id" params={{ id: next.f.id }}>
            <small>{t("flights.detail.next")}</small>
            <span>
              {flightName(next.f) ?? t("flights.flight")} · {next.fromCode} → {next.toCode}
            </span>
          </Link>
        )}
      </nav>
    </div>
  );
}

/** A flight in a sentence: its number, else "the flight", and its date when known. */
function subjectWords(f: Flight) {
  const day = flightDay(f);
  return { numbered: f.flightNumber ? "yes" : "no", flight: f.flightNumber ?? "", dated: day ? "yes" : "no", date: day ? dayMonthYear(day) : "" };
}

/**
 * The places in "It diverted to … on its way to …": the cities, or the airports' short names when both are in one
 * city ("Shanghai Hongqiao", "Shanghai Pudong").
 */
function divertedWords(f: Flight, landed: Airport | null, ref: RefIndex) {
  const going = flightAirport(ref, f, f.toAirportId);
  const oneCity = !!landed && !!going && cityName(landed) === cityName(going);
  return {
    back: turnedBack(f) ? "yes" : "no",
    city: !landed ? "" : oneCity ? shortAirport(landed, ref) : (cityName(landed) ?? airportName(landed)),
    planned: oneCity ? shortAirport(going, ref) : cityOf(f.toAirportId, ref) || (f.toRaw ?? ""),
  };
}

/**
 * An airport's name and other code in a flight's heading, which open the airport's page, with a chevron at the end as
 * a map's tooltip has. The city above them is not the link: a city may have several airports (London's LHR and LGW).
 * An airport with one code keeps its name on a phone, where names are left out, so the link is never a chevron alone.
 */
function HeroAirportLink({ airport }: { airport: Airport }) {
  const other = secondaryCode(airport);
  return (
    <Link className={`route-hero__airport${other ? "" : " route-hero__airport--name"}`} to="/airports/$id" params={{ id: airport.id }}>
      <span className="route-hero__name">{airportName(airport)}</span>
      <span className="route-hero__icao">
        {other && <span className="route-hero__sep">{"\u00a0· "}</span>}
        {other}
        <Icon name="chevron-right" className="route-hero__chev" />
      </span>
    </Link>
  );
}

/**
 * A time under an airport's code in a flight's heading: the clock at that airport and its UTC offset, as the times
 * strip has it (DESIGN.md, "Route hero"), with the "+1 day" pill when it falls on a later day. A ticket's time says it
 * is the scheduled one, so it is not taken for a takeoff or a landing. The strip's label goes before it for a screen
 * reader.
 */
function HeroTime({ dt, scheduled, label, days = 0 }: { dt: string; scheduled: boolean; label: string; days?: number }) {
  const time = (
    <span className="route-hero__when">
      <span className="route-hero__clock">{clock(dt)}</span> {offsetLabel(dt)}
    </span>
  );
  return (
    <p className="route-hero__time">
      {scheduled ? (
        tx("flights.detail.hero.scheduled", { time }, { label: (text) => <span className="route-hero__label">{text}</span> })
      ) : (
        <>
          <span className="visually-hidden">{label} </span>
          {time}
        </>
      )}
      {days > 0 && <span className="plus-day">{t("flights.detail.time.plusDays", { count: days })}</span>}
    </p>
  );
}

export function flightTitle(f: Flight): string {
  return [flightName(f), flightDay(f)].filter(Boolean).join(" · ");
}
