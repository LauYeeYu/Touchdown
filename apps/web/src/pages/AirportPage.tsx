// One airport: how often the user left from it, landed at it and changed planes there, the flights, and the
// aircraft photographed there. Opened from an airport or a spotting location on any map.

import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams, useRouter } from "@tanstack/react-router";
import { sentenceGap, t } from "@touchdown/i18n";
import { Link } from "../lib/link.tsx";
import { airportName, cityName } from "@touchdown/core";
import { airportLayout, airportSummary, earlierSiteLines } from "@touchdown/core/view";
import { useApp } from "../data/context.tsx";
import { usePeriod } from "../lib/period.ts";
import { airportWithCode, codeStyle, primaryCode, secondaryCode } from "../lib/codes.ts";
import { mapFlights, mapSpots, trackInfo } from "../lib/mapdata.ts";
import { airlineLabel, countryName, dateOnly, distance, shortAirport } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { PeriodControl } from "../components/PeriodControl.tsx";
import { GlobePanel } from "../components/GlobePanel.tsx";
import { Fig } from "../components/Phrase.tsx";
import { FlightRow } from "../components/FlightRow.tsx";
import { Pager, usePaging } from "../components/Pager.tsx";
import { NotFound } from "./NotFound.tsx";
import { AirportDialog } from "../components/AirportDialog.tsx";
import { TypeCell } from "../components/TypeCell.tsx";
import { Fact, KeepList } from "../components/Facts.tsx";
import { Name, voiceOf } from "../lib/voice.tsx";
import { headline, tx } from "../lib/i18n.tsx";
import { useAirportLayout, type AirportLayout } from "../lib/airportLayout.ts";
import type { MapFlight, MapSpot } from "../components/maps.tsx";
import type { Settings } from "@touchdown/core";

const FLIGHT_PAGE = 20;
const AIRCRAFT_PAGE = 30;


export function AirportPage() {
  const { id } = useParams({ from: "/airports/$id" });
  const { app, version } = useApp();
  const { store, ref } = app;
  const navigate = useNavigate();
  const router = useRouter();
  const { year, setYear, years, thisYear } = usePeriod(store, version);
  const unit = app.settings().distanceUnit ?? "km";
  const ap = ref.airport(id);
  const [editing, setEditing] = useState(false);

  const data = useMemo(() => {
    const review = new Set(app.findings().filter((f) => f.severity !== "info").flatMap((f) => f.records.filter((r) => r.table === "flights").map((r) => r.id)));
    return { ...airportSummary(store, ref, id, year, codeStyle()), trackMeta: trackInfo(store), review };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, ref, version, year, id]);

  const { here, counted, visits, transitIds, sightings, spotted, days, flownOn, topOther, firstDay, review, trackMeta } = data;
  const newestFirst = useMemo(() => [...here].reverse(), [here]);
  const flightPages = usePaging(newestFirst, FLIGHT_PAGE, `${id}|${year}`, "flightsPage");
  const aircraftPages = usePaging(spotted, AIRCRAFT_PAGE, `${id}|${year}`, "aircraftPage");
  const hereKey = here.map((v) => v.f.id).join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const marks = useMemo(() => mapFlights(here, ref, unit, new Set(), store), [hereKey, version, unit]);
  const spots = useMemo(() => mapSpots(sightings, ref), [sightings, ref]);
  // The airport seen from above, once its runways and map are read (docs/31, "Airports").
  const layout = useAirportLayout(ref, ap);

  // About "you", a shared whole log's owner by name, or nobody on a link to one record: "Left from LHR 3 times"
  // (lib/voice.tsx).
  const shared = app.readOnly;
  const voice = voiceOf(app);
  const who = voice.kind === "named" ? <Name name={voice.name} /> : null;
  // An airport the log has never been to still has its page, its layout alone, in the app. A link shows only its own.
  const logged = data.everFlight || data.everSpotted;
  if (!ap || (shared && !logged)) {
    return <NotFound what={ap ? t("airport.notFound", { airport: shortAirport(id, ref), where: "link" }) : t("airport.notFound.reference")} back={{ to: "/stats", label: t("airport.notFound.back") }} />;
  }

  const name = shortAirport(id, ref);
  const code = primaryCode(ap);
  const other = secondaryCode(ap);
  const dep = visits.departures.length;
  const land = visits.landings.length;
  const trans = visits.transits.length;
  // A planned flight still to come is listed and drawn, dashed, but counted nowhere (docs/31, "Planned flights").
  const nothing = !here.length && !sightings.length;
  const planned = here.length - counted.length;
  const mapHead = (
    <>
      <span className="legend__keys">
        {here.length > 0 && (
          <span className="legend__item">
            <span className="swatch-line" />
            {t("airport.legend.flights", { code })}
          </span>
        )}
        {sightings.length > 0 && (
          <span className="legend__item">
            <span className="swatch-dot" />
            {t("airport.legend.spots")}
          </span>
        )}
        <span className="legend__item">{t("airport.legend.click")}</span>
      </span>
    </>
  );
  // The sentence opens with the period, if one is chosen: "So far in 2026", "In 2025".
  const period = year === "all" ? "all" : year === thisYear ? "current" : "past";
  const parts = `${dep ? "d" : ""}${land ? "l" : ""}${trans ? "t" : ""}`;
  const flownText = parts.length > 0;
  const fig = (text: ReactNode) => <Fig>{text}</Fig>;
  // Back to the page it was opened from in the app, else to Statistics: a tab opened on it has nothing of the app before it.
  const goBack = () => (router.history.canGoBack() ? router.history.back() : navigate({ to: "/stats" }));

  return (
    <div className="page">
      <nav className="crumbs" aria-label={t("common.back")}>
        <button type="button" className="crumbs__back" onClick={goBack}>
          <Icon name="arrow-left" /> {t("common.back")}
        </button>
      </nav>
      <div className="airport-hero">
        <h1 className="route-hero__code">{code}</h1>
        <p className="route-hero__place">
          <span className="route-hero__city">{cityName(ap) ?? airportName(ap)}</span>
          <span className="route-hero__name">
            {airportName(ap)}
            {ap.country ? ` · ${countryName(ap.country)}` : ""}
          </span>
          {other && (
            <span className="route-hero__icao">
              <span className="route-hero__sep">{"\u00a0· "}</span>
              {other}
            </span>
          )}
        </p>
      </div>
      {/* Where its code was before the airport moved, where its flights from then are shown (docs/13, "Airport history"). */}
      {earlierSiteLines(ref, ap.id, unit).map((line) => (
        <p key={line} className="airport-earlier">
          {line}
        </p>
      ))}
      {ref.isOwnAirport(ap.id) && (
        <p className="airport-own">
          {t("airport.own.note")}
          {!shared && (
            <button type="button" className="link-btn field__action" onClick={() => setEditing(true)}>
              {t("common.edit")}
            </button>
          )}
        </p>
      )}
      {editing && <AirportDialog airport={ap} onClose={() => setEditing(false)} />}
      {logged && (
      <>
      <div className="view-top view-top--airport">
        <PeriodControl year={year} years={years} onChange={setYear} />
      </div>
      <h2 className="lead lead--airport">
        {headline(
          <>
          {nothing ? (
            t("airport.lead.nothing", { airport: name, year })
          ) : (
            <>
              {flownText && (
                <>
                  {tx("airport.lead.flown", { period, year, voice: voice.kind, owner: who, cap: voice.kind === "none" && period === "all" ? "yes" : "no", parts, airport: name, dep, land, trans }, { fig })}{sentenceGap()}
                </>
              )}
              {sightings.length > 0 &&
                tx("airport.lead.spotted", { period: flownText ? "all" : period, year, voice: voice.kind, owner: who, aircraft: spotted.length, there: flownText ? "yes" : "no", airport: name, days: days.size }, { fig })}
              {!flownText && !sightings.length && planned > 0 && tx("airport.lead.planned", { voice: voice.kind, owner: who, count: planned, airport: name }, { fig })}
            </>
          )}
          </>,
        )}
      </h2>
      {nothing && year !== "all" && (
        <p>
          <button type="button" className="btn btn--quiet" onClick={() => setYear("all")}>
            {t("airport.showAll")}
          </button>
        </p>
      )}

      {(counted.length > 0 || sightings.length > 0) && (
        <dl className="facts">
          {counted.length > 0 && (
            <>
              <Fact label={t("airport.departures")} value={dep} detail={dep ? t("airport.departures.detail") : t("airport.none")} />
              <Fact label={t("airport.transits")} value={trans} detail={t("airport.transits.detail")} />
              <Fact label={t("airport.landings")} value={land} detail={land ? t("airport.landings.detail") : t("airport.none")} />
            </>
          )}
          {topOther && (
            <Fact
              label={t("airport.mostFlownWith")}
              value={
                <Link className="facts__link" to="/airports/$id" params={{ id: topOther[0] }}>
                  {airportWithCode(topOther[0], ref)}
                </Link>
              }
              detail={t("common.count.flights", { count: topOther[1] })}
            />
          )}
          {sightings.length > 0 && (
            <Fact
              label={t("airport.photographed")}
              value={t("common.count.aircraft", { count: spotted.length })}
              detail={t("airport.photographed.detail", { sightings: sightings.length, days: days.size })}
            />
          )}
          {firstDay && (
            <Fact label={t("airport.firstTime", { period: year === "all" ? "all" : "year", year })} value={dateOnly(firstDay, { day: "numeric", month: "short", year: "numeric" })} />
          )}
        </dl>
      )}

      </>
      )}

      <AirportGlobe id={id} name={name} layout={layout} flights={marks} spots={spots} unit={unit} head={logged ? mapHead : undefined} />

      {here.length > 0 && (
        <section className="section" aria-labelledby="airport-flights">
          <div className="section__head">
            <h2 className="section__title" id="airport-flights">
              {t("airport.flights")}
            </h2>
            {/* Planned flights only have nothing to count yet. */}
            {counted.length > 0 && (
              <span className="section__aside">
                {t("common.count.flights", { count: counted.length })} · {distance(counted.reduce((s, v) => s + (v.km ?? 0), 0), unit)}
              </span>
            )}
          </div>
          <div ref={flightPages.top} className="list-top" />
          <ul className="rows">
            {flightPages.slice.map((v) => (
              <FlightRow key={v.f.id} v={v} track={trackMeta.get(v.f.id) ?? null} review={review.has(v.f.id)} badge={transitIds.has(v.f.id) ? <span className="pill">{t("airport.transit")}</span> : null} />
            ))}
          </ul>
          <Pager paging={flightPages} kind="flights" />
        </section>
      )}

      {spotted.length > 0 && (
        <section className="section" aria-labelledby="airport-spotted">
          <div className="section__head">
            <h2 className="section__title" id="airport-spotted">
              {t("airport.spotted")}
            </h2>
            <span className="section__aside">{t("common.count.sightings", { count: sightings.length })}</span>
          </div>
          <div className="cols cols--aircraft" aria-hidden="true">
            <span>{t("aircraft.cols.registration")}</span>
            <span>{t("aircraft.cols.type")}</span>
            <span>{t("aircraft.cols.airline")}</span>
            <span className="num">{t("airport.cols.here")}</span>
            <span className="num">{t("aircraft.cols.flights")}</span>
            <span className="num">{t("airport.cols.lastHere")}</span>
          </div>
          <div ref={aircraftPages.top} className="list-top" />
          <ul className="rows">
            {aircraftPages.slice.map((e) => {
              const flown = e.airframeId ? (flownOn.get(e.airframeId) ?? 0) : 0;
              const body = (
                <>
                  <span className="row__route-wrap">
                    <span className="row__route">{e.registration || t("aircraft.noRegistration")}</span>
                    <span className="row__cities">{airlineLabel(e.operatorId, ref) || e.operatorRaw || t("airport.unknownOperator")}</span>
                  </span>
                  <TypeCell code={e.typeCode} />
                  <span className="row__cell row__airline">{airlineLabel(e.operatorId, ref) || e.operatorRaw || "—"}</span>
                  <span className="row__num tabular" title={t("airport.seenHere", { count: e.days.size || 1 })}>
                    <span className="dot dot--spotted" />
                    {e.count}
                    {/* On fewer days than sightings: the days under the count, which a phone, without the title, shows too. */}
                    {e.days.size > 0 && e.days.size < e.count && <span className="row__sub">{t("common.count.days", { count: e.days.size })}</span>}
                  </span>
                  <span className="row__num tabular" title={flown ? t("airport.flownOn", { where: shared ? "link" : "log" }) : ""}>
                    {flown > 0 && <span className="dot dot--flown" />}
                    {flown || "—"}
                  </span>
                  <span className="row__num row__num--date tabular">{e.last ? dateOnly(e.last, { day: "numeric", month: "short", year: "numeric" }) : "—"}</span>
                </>
              );
              return (
                <li key={e.key}>
                  {e.airframeId ? (
                    <Link className="row row--aircraft" to="/aircraft/$id" params={{ id: e.airframeId }}>
                      {body}
                    </Link>
                  ) : (
                    <Link className="row row--aircraft" to="/spotting/$id/edit" params={{ id: e.sightingId }}>
                      {body}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
          <Pager paging={aircraftPages} kind="aircraft" />
        </section>
      )}
    </div>
  );
}

/**
 * The airport's globe (docs/31, "Airports"): it opens on the airport seen from above, framed on its grounds, else its
 * runways, as a flight's opens on its flight, and zooms on to its gates. The flights to and from it go out from there,
 * and zoomed out it shows where they went. Under it, its runways and passenger buildings in words, which the globe
 * cannot give a screen reader. Without a layout it frames the flights, as other globes do.
 */
function AirportGlobe({ id, name, layout, flights, spots, unit, head }: { id: string; name: string; layout: AirportLayout | null | undefined; flights: MapFlight[]; spots: MapSpot[]; unit: Settings["distanceUnit"]; head?: ReactNode }) {
  const { app } = useApp();
  const { ref } = app;
  const navigate = useNavigate();
  const facts = useMemo(() => (layout ? airportLayout(ref, id, layout.runways, layout.parts, unit) : null), [ref, id, layout, unit]);
  // While the airport's files are read, the stage holds its place, so the globe opens on the airport at once.
  if (layout === undefined)
    return (
      <div className="map-wrap globe-panel globe-panel--route">
        {head && <div className="legend globe-panel__head">{head}</div>}
        <div className="globe-stage" />
      </div>
    );
  if (!layout && !flights.length && !spots.length) return <p className="airport-earlier">{t("airport.layout.none")}</p>;
  const buildings = facts ? (["terminal", "satellite", "pier"] as const).map((kind) => ({ kind, names: facts[kind === "terminal" ? "terminals" : kind === "satellite" ? "satellites" : "piers"] })).filter((b) => b.names.length) : [];
  return (
    <>
      <GlobePanel
        className="globe-panel--route"
        flights={flights}
        spots={spots}
        frame={layout?.frame}
        fingerScrolls
        head={head}
        airportMark={(other) => {
          const a = other === id ? null : ref.airport(other);
          return a ? { code: primaryCode(a), at: [a.lon, a.lat] } : null;
        }}
        label={flights.length ? t("airport.globeLabel", { count: flights.length, airport: name }) : t("airport.layout.label", { airport: name })}
        onFlightClick={flights.length ? (f) => navigate({ to: "/flights/$id", params: { id: f.id } }) : undefined}
        onAirportClick={(other) => other !== id && navigate({ to: "/airports/$id", params: { id: other } })}
      />
      {facts && (facts.runways.length > 0 || buildings.length > 0) && (
        <dl className="facts facts--layout">
          {facts.runways.map((r) => (
            <Fact key={r.name} label={t("airport.layout.runway", { name: r.name })} value={r.length} detail={r.width ? t("airport.layout.width", { width: r.width }) : undefined} />
          ))}
          {buildings.map((b) => (
            <Fact key={b.kind} label={t("airport.layout.buildings", { kind: b.kind, count: b.names.length })} value={<KeepList items={b.names} />} />
          ))}
        </dl>
      )}
    </>
  );
}
