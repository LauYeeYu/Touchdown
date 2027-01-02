// The review of a photos file from `touchdown photos` (docs/25, "The review"). Each photo is a tile: the photo, the aircraft
// it goes with, and their airline and type. A photo opens full screen, where it zooms to the export to read a
// registration, and where its aircraft are chosen: those the agent placed, those it saw and left to the user, any of
// that day's records, a new sighting the file offers, the correction of a sighting typed one keystroke off the
// registration read, or none, leaving the photo out. A photo may show several
// aircraft, and goes with each of their records. In the viewer a photo is made its aircraft's photo, shown for it from
// then on (docs/25, "The aircraft's photo"), as `touchdown photos` may have chosen already. The photos placed with no
// doubt sit apart from those to look at, and
// stay where they started whatever is changed. The choices are kept in this browser until the import, so a reload
// loses none. Import adds the photos placed as one import, which can be undone. The ones still to place stay in the
// inbox, and the ones left out are removed from the storage.

import { useEffect, useMemo, useState } from "react";
import { afterPaint } from "../lib/motion.ts";
import { firstPicks, flightsNear, inboxPhotoKind, isInside, matchKey, photoDay, photoFixes, photoImportRows, photoProposals, PHOTOS_VERSION, photoSuggestions, photoSure, pickRecord, pickRegistration, readPhotoKind, registrationMatchForm, type InboxPhoto, type PhotoFix, type PhotoKind, type PhotoPick, type PhotoPicture, type PhotosFile } from "@touchdown/core";
import { photoKindName, photoPickLabel, photoReadingShort, photoReadingText } from "@touchdown/core/view";
import { inSentence, t } from "@touchdown/i18n";
import { useApp } from "../data/context.tsx";
import { beforeImport, markImported, removePhotoFiles, rewritePhotosFile, sessionLabel, useImportUnderway, waitingNow } from "../data/inbox.ts";
import { dateOnly, dateTimeYearLabel } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { REVIEW_KEY as SAVED } from "../lib/photos.ts";
import { OwnPhoto, PhotoKindSelect, PhotoViewer } from "./OwnPhotos.tsx";
import { chipLabel, dayChips, PhotoAircraft, type AircraftChip } from "./PhotoAircraft.tsx";

const BURST_MS = 30_000;

/** The aircraft chosen for a photo, or the photo left out. No picks and not out: still to place. */
type Decision = { out: boolean; picks: PhotoPick[] };


type Saved = { decisions: Record<string, Decision>; followed: string[]; pictures?: PhotoPicture[]; kinds?: Record<string, PhotoKind> };

function loadSaved(name: string): Saved | null {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED + name) ?? "null") as Saved | null;
    return v && typeof v.decisions === "object" && Array.isArray(v.followed) ? v : null;
  } catch {
    return null;
  }
}

function forget(name: string) {
  try {
    localStorage.removeItem(SAVED + name);
  } catch {
    // Nothing kept.
  }
}

export interface PhotoReviewProps {
  name: string;
  file: PhotosFile;
  /** The file's photos not in the log yet. */
  open: InboxPhoto[];
  /** Why the review opened again: the file or the log changed while it was open. */
  notice?: string | null;
  onBack: () => void;
  onDiscard: () => void;
  onImported: (added: number) => void;
  /** The file left the inbox while it was open, imported or discarded elsewhere. */
  onGone: () => void;
  /** The file was written again ("file"), or some of its photos reached the log ("log"), while it was open. */
  onChanged: (what: "file" | "log") => void;
}

export function PhotoReview({ name, file, open, notice, onBack, onDiscard, onImported, onGone, onChanged }: PhotoReviewProps) {
  const { app } = useApp();
  // In the order taken, so a burst of one aircraft sits together. Kept as the review opened: the import puts photos in
  // the log, and the list must not change under it while it works.
  const [photos] = useState(() => [...open].sort((a, b) => String(a.takenAt ?? "").localeCompare(String(b.takenAt ?? "")) || a.source.localeCompare(b.source)));
  // The file as the review read it, to find it written again elsewhere before the import (docs/21, "One file in two places").
  const [reviewed] = useState(() => waitingNow().find((w) => w.name === name)?.data ?? null);
  const proposals = useMemo(() => photoProposals(photos), [photos]);
  // The sightings typed one keystroke off a registration read, offered for correction: fixed as the review opened, as the photos are.
  const [fixes] = useState<ReadonlyMap<PhotoPick, PhotoFix>>(() => photoFixes(app.store, app.ref, photos, proposals));
  /** The choices `touchdown photos` made (core firstPicks), a correction offered in place of a new sighting. */
  const firstDecision = (p: InboxPhoto): Decision => ({ out: false, picks: firstPicks(p, fixes) });

  // A pick the log still has, or a sighting the file offers: a record removed since is dropped from saved choices.
  const valid = (k: PhotoPick) => {
    const r = pickRecord(k);
    return r ? !!app.store.get(r.table, r.id) : proposals.has(k) || (fixes.has(k) && !!app.store.get("sightings", fixes.get(k)!.sightingId));
  };
  // The photo chosen as each aircraft's picture, by its registration as compared: as `touchdown photos` or this review left it.
  const [pictures, setPictures] = useState<Map<string, PhotoPicture>>(() => {
    const list = loadSaved(name)?.pictures ?? file.pictures ?? [];
    return new Map(list.filter((c) => c && typeof c.registration === "string" && typeof c.file === "string").map((c) => [registrationMatchForm(c.registration), c]));
  });
  const [state, setState] = useState<{ decisions: Map<string, Decision>; followed: Set<string> }>(() => {
    const saved = loadSaved(name);
    return {
      decisions: new Map(
        photos.map((p) => {
          const s = saved?.decisions[p.file];
          return [p.file, s && typeof s.out === "boolean" && Array.isArray(s.picks) ? { out: s.out, picks: s.picks.filter((k) => typeof k === "string" && valid(k)) } : firstDecision(p)];
        }),
      ),
      followed: new Set((saved?.followed ?? []).filter((f) => photos.some((p) => p.file === f))),
    };
  });
  const { decisions, followed } = state;
  // What each photo shows: as the file says (core inboxPhotoKind), or as changed here.
  const [kinds, setKinds] = useState<Map<string, PhotoKind>>(() => {
    const saved = loadSaved(name)?.kinds ?? {};
    return new Map(photos.map((p) => [p.file, readPhotoKind(saved[p.file]) ?? inboxPhotoKind(p)]));
  });
  const kindOf = (p: InboxPhoto): PhotoKind => kinds.get(p.file) ?? "outside";
  // The sections are fixed when the review opens, so a photo changed stays where it is.
  const [sureFiles] = useState(() => new Set(photos.filter(photoSure).map((p) => p.file)));
  // The photo open in the viewer, by its place in the review's order.
  const [viewing, setViewing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useImportUnderway(busy);

  useEffect(() => {
    try {
      localStorage.setItem(SAVED + name, JSON.stringify({ decisions: Object.fromEntries(decisions), followed: [...followed], pictures: [...pictures.values()], kinds: Object.fromEntries(kinds) } satisfies Saved));
    } catch {
      // A private window or a full disk: the choices last as long as the page.
    }
  }, [name, decisions, followed, pictures, kinds]);

  /**
   * The registration of a photo's subject, the first aircraft chosen for it: the aircraft whose photo it may be made.
   * Only a photo of the outside is an aircraft's photo.
   */
  const subjectOf = (p: InboxPhoto): string | null => {
    const d = decisions.get(p.file);
    return d && !d.out && d.picks[0] && kindOf(p) === "outside" ? pickRegistration(app.store, d.picks[0], proposals, fixes) : null;
  };
  const isPicture = (p: InboxPhoto) => {
    const reg = subjectOf(p);
    return !!reg && pictures.get(registrationMatchForm(reg))?.file === p.file;
  };
  const togglePicture = (p: InboxPhoto) => {
    const reg = subjectOf(p);
    if (!reg) return;
    const next = new Map(pictures);
    if (isPicture(p)) next.delete(registrationMatchForm(reg));
    else next.set(registrationMatchForm(reg), { registration: reg, file: p.file });
    setPictures(next);
  };

  const decisionOf = (p: InboxPhoto): Decision => decisions.get(p.file) ?? { out: false, picks: [] };

  const decide = (p: InboxPhoto, next: Decision) => {
    const d = new Map(decisions);
    const f = new Set(followed);
    const was = decisionOf(p);
    d.set(p.file, next);
    f.delete(p.file);
    // A first aircraft chosen for a photo goes to the ones just after it in its burst that are still to place.
    if (!was.picks.length && !was.out && next.picks.length && !next.out) {
      const i = photos.indexOf(p);
      for (let j = i + 1; j < photos.length; j++) {
        const prev = photos[j - 1]!;
        const q = photos[j]!;
        if (!prev.takenAt || !q.takenAt || Date.parse(q.takenAt) - Date.parse(prev.takenAt) > BURST_MS) break;
        const dq = d.get(q.file);
        if (dq && (dq.out || dq.picks.length)) break;
        d.set(q.file, { out: false, picks: [...next.picks] });
        f.add(q.file);
      }
    }
    setState({ decisions: d, followed: f });
  };

  const chipOf = (k: PhotoPick): AircraftChip => ({ key: k, ...photoPickLabel(app.store, app.ref, k, proposals, fixes) });

  const placed = photos.filter((p) => !decisionOf(p).out && decisionOf(p).picks.length);
  const leftOut = photos.filter((p) => decisionOf(p).out);
  const waiting = photos.length - placed.length - leftOut.length;
  const toCheck = photos.filter((p) => !sureFiles.has(p.file));
  const sure = photos.filter((p) => sureFiles.has(p.file));
  // The review's order, as the page lists the photos: those to look at, then those matched, each section by day. The
  // viewer's previous and next follow it.
  const shown = [...toCheck, ...sure];

  const reading = (p: InboxPhoto) => photoReadingText(p, app.ref, fixes);
  const readShort = (p: InboxPhoto) => photoReadingShort(p, app.ref);

  const commit = async () => {
    if (busy) return;
    // The button shows it is working before the import holds the page.
    setBusy(true);
    await afterPaint();
    try {
      // Imported or written again elsewhere while the review was open: nothing is imported, and the review says so.
      const state = await beforeImport(app, name, reviewed);
      if (state === "gone") return onGone();
      const inLog = new Set(app.store.all("photos").map((p) => p.file));
      if (state === "changed") return onChanged("file");
      if (photos.some((p) => inLog.has(p.file))) return onChanged("log");
      const rows = placed.flatMap((p) => photoImportRows(p, decisionOf(p).picks, kindOf(p)));
      let added = 0;
      let batchId: string | null = null;
      if (rows.length) {
        const r = app.importPhotos(rows, name, photos.length, Object.fromEntries(proposals), Object.fromEntries(fixes), [...pictures.values()]);
        added = new Set(r.added.map((x) => x.file)).size;
        batchId = r.batchId;
      }
      try {
        // The photos' rows reach the storage before the file stops naming them, so that a look for unused photos'
        // files on another device always finds them named by one or the other (data/unusedPhotos.ts).
        if (rows.length) await app.sync?.run();
        await removePhotoFiles(app, leftOut.map((p) => p.file));
        // What is still to place waits in the inbox; a file with nothing left goes with its import.
        if (waiting) {
          const rest = photos.filter((p) => !decisionOf(p).out && !decisionOf(p).picks.length);
          // A picture chosen among the photos still to place waits with them.
          const kept = [...pictures.values()].filter((c) => rest.some((p) => p.file === c.file));
          // Each with its kind as given here: a file before kinds is written as one of this version.
          await rewritePhotosFile(app, name, { ...file, version: PHOTOS_VERSION, photos: rest.map((p) => ({ ...p, kind: kindOf(p) })), ...(kept.length ? { pictures: kept } : { pictures: undefined }) });
        }
        else if (batchId) await markImported(app, name, batchId);
        else await rewritePhotosFile(app, name, null);
      } catch {
        // The photos are in the log. The file is counted again at the next look, which drops what is in the log now.
      }
      forget(name);
      onImported(added);
    } finally {
      setBusy(false);
    }
  };

  const tile = (p: InboxPhoto) => {
    const d = decisionOf(p);
    const chips = d.picks.map(chipOf);
    // The subject's record known from part of its registration or its livery only: said on the tile.
    const how = p.reading?.how;
    const uncertain = !d.out && p.match && d.picks.includes(matchKey(p.match)) && !p.sure && (how === "partial" || how === "livery") ? how : null;
    const title = d.out ? t("import.photos.leftOut") : chips.length ? chips.map((c) => c.registration).join(" · ") : t("import.photos.notPlaced");
    const detail = d.out ? readShort(p) : chips.length === 1 ? chips[0]!.detail : chips.length ? t("import.photos.aircraftCount", { count: chips.length }) : readShort(p);
    return (
      <li key={p.file} className={`photo-tile${d.out ? " is-out" : chips.length ? "" : " is-open"}`}>
        <button type="button" className="photo-tile__open" onClick={() => setViewing(shown.indexOf(p))} aria-label={t("import.photos.zoom", { file: p.source })}>
          <OwnPhoto photo={p} size="thumb" alt="" />
        </button>
        <div className="photo-tile__words">
          <p className="photo-tile__title">
            <span>{title}</span>
            {kindOf(p) !== "outside" && <span className="photo-tile__how">{photoKindName(kindOf(p))}</span>}
            {uncertain && <span className="photo-tile__how">{t("import.photos.how", { how: uncertain })}</span>}
            {isPicture(p) && <span className="photo-tile__how">{t("ui.photos.isAircraft")}</span>}
          </p>
          {detail && <p className="photo-tile__detail">{detail}</p>}
        </div>
      </li>
    );
  };

  /** A section's photos by day, each day under its date. */
  const days = (list: InboxPhoto[], small: boolean) => {
    const groups: { day: string | null; photos: InboxPhoto[] }[] = [];
    for (const p of list) {
      const day = photoDay(p.takenAt);
      const last = groups.at(-1);
      if (last && last.day === day) last.photos.push(p);
      else groups.push({ day, photos: [p] });
    }
    return groups.map((g) => (
      <div key={g.day ?? "none"} className="photo-day">
        <h3 className="photo-day__title">
          {g.day ? dateOnly(g.day, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : t("import.photos.noTime")}
          <span>{t("ui.photos.total", { count: g.photos.length })}</span>
        </h3>
        <ul className={`photo-tiles${small ? " photo-tiles--small" : ""}`}>{g.photos.map(tile)}</ul>
      </div>
    ));
  };

  const panel = (p: InboxPhoto) => {
    const d = decisionOf(p);
    const day = photoDay(p.takenAt);
    // Taken on board with no flight chosen: the flight the user was on then, as the nearest in time, to add with one press.
    const onBoard = isInside(kindOf(p)) && !d.picks.some((k) => k.startsWith("flights:")) ? flightsNear(app.store, p.takenAt)[0] : undefined;
    const suggested = [...photoSuggestions(p, d.picks, fixes), ...(onBoard && !d.picks.includes(`flights:${onBoard.id}`) ? [`flights:${onBoard.id}`] : [])].filter((k, i, all) => all.indexOf(k) === i).map(chipOf);
    const free = (k: PhotoPick) => !d.picks.includes(k) && !suggested.some((c) => c.key === k);
    const corrections = [...fixes].filter(([k, f]) => f.proposal.date === day && free(k)).map(([k]) => k);
    const offered = [...proposals.keys()].filter((k) => proposals.get(k)!.date === day && free(k));
    // A sighting offered for correction stays among the day's records too, as it is now.
    const records = dayChips(app, day, new Set([...d.picks, ...suggested.map((c) => c.key)]), p.takenAt);
    const options = [
      ...(corrections.length ? [{ group: t("import.photos.fixesOffered"), options: corrections.map((k) => ({ value: k, label: chipLabel(chipOf(k)) })) }] : []),
      ...(offered.length ? [{ group: t("import.photos.offered"), options: offered.map((k) => ({ value: k, label: chipLabel(chipOf(k)) })) }] : []),
      ...(records.length ? [{ group: t("ui.photos.thatDay"), options: records.map((c) => ({ value: c.key, label: chipLabel(c) })) }] : []),
    ];
    return (
      <PhotoAircraft
        label={t("ui.photos.aircraft")}
        chips={d.picks.map(chipOf)}
        onRemove={(k) => decide(p, { out: false, picks: d.picks.filter((x) => x !== k) })}
        suggested={suggested}
        options={options}
        onAdd={(k) => decide(p, { out: false, picks: [...d.picks, k] })}
        empty={t("import.photos.nonePicked")}
        outNote={t("import.photos.outNote")}
        out={d.out}
      />
    );
  };

  return (
    <div className="page page--wide">
      <nav className="crumbs" aria-label={t("common.back")}>
        <button type="button" className="link-btn" onClick={onBack}>
          <Icon name="arrow-left" /> {t("import.chooseAnother")}
        </button>
      </nav>
      <h1 className="form-title">{t("import.review.title", { name: inSentence(sessionLabel(name)) })}</h1>
      <p className="lead lead--flight">{t("import.photos.lead", { count: photos.length, sure: sure.length, place: toCheck.length, agent: file.checker ?? "none" })}</p>
      {toCheck.length > 0 && (
        <section className="section photo-review">
          <div className="section__head">
            <h2 className="section__title">{t("import.photos.toPlace")}</h2>
            <span className="section__aside">{t("import.photos.zoomHint")}</span>
          </div>
          {days(toCheck, false)}
        </section>
      )}
      {sure.length > 0 && (
        <section className="section photo-review">
          <div className="section__head">
            <h2 className="section__title">{t("import.photos.matched")}</h2>
            <span className="section__aside">{t("import.photos.matchedAside")}</span>
          </div>
          {days(sure, true)}
        </section>
      )}
      {notice && (
        <p className="status-line status-line--check" role="alert">
          <Icon name="triangle-alert" />
          <span>{notice}</span>
        </p>
      )}
      <div className="commit-bar" aria-busy={busy}>
        <p role="status">
          {busy ? t("import.importing") : t("import.photos.commit", { count: placed.length, out: leftOut.length, waiting })}
          <small>{t("import.photos.kept")}</small>
        </p>
        <div className="commit-bar__actions">
          <button type="button" className="btn btn--ghost" onClick={onDiscard} disabled={busy}>
            {t("import.discardFile")}
          </button>
          <button type="button" className="btn btn--primary" onClick={() => void commit()} disabled={busy || (!placed.length && !leftOut.length)}>
            <Icon name={busy ? "loader-circle" : "check"} />
            {t("import.photos.import", { count: placed.length })}
          </button>
        </div>
      </div>
      {viewing !== null && (
        <PhotoViewer
          photos={shown}
          start={viewing}
          alt={(p) => p.source}
          onClose={() => setViewing(null)}
          caption={(p) => (
            <>
              {reading(p)}
              {p.reading?.note && <small>{p.reading.note}</small>}
              {followed.has(p.file) && <small>{t("import.photos.followed")}</small>}
              <small>
                {p.takenAt ? dateTimeYearLabel(p.takenAt) : t("import.photos.noTime")} · {p.source}
              </small>
            </>
          )}
          actions={(p) => {
            const d = decisionOf(p);
            return (
              <>
                <PhotoKindSelect value={kindOf(p)} onChange={(k) => setKinds(new Map(kinds).set(p.file, k))} />
                {subjectOf(p) && (
                  <button type="button" className="photo-viewer__text-btn" aria-pressed={isPicture(p)} onClick={() => togglePicture(p)}>
                    {isPicture(p) ? t("ui.photos.isAircraft") : t("ui.photos.makeAircraft")}
                  </button>
                )}
                {/* Left out, the photo keeps its aircraft, so Put back brings back those it had. */}
                <button type="button" className="photo-viewer__text-btn" aria-pressed={d.out} onClick={() => decide(p, d.out ? (d.picks.length ? { out: false, picks: d.picks } : firstDecision(p)) : { out: true, picks: d.picks })}>
                  {d.out ? t("import.photos.putBack") : t("import.photos.leaveOut")}
                </button>
              </>
            );
          }}
          panel={panel}
        />
      )}
    </div>
  );
}
