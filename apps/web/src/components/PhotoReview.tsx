// The review of a photos file from `touchdown photos` (docs/25, step 7). Each photo is a tile: the photo, the aircraft
// it goes with, and their airline and type. A photo opens full screen, where it zooms to the export to read a
// registration, and where its aircraft are chosen: those the agent placed, those it saw and left to the user, any of
// that day's records, a new sighting the file offers, or none, leaving the photo out. A photo may show several
// aircraft, and goes with each of their records. The photos placed with no doubt sit apart from those to look at, and
// stay where they started whatever is changed. The choices are kept in this browser until the import, so a reload
// loses none. Import adds the photos placed as one import, which can be undone. The ones still to place stay in the
// inbox, and the ones left out are removed from the storage.

import { useEffect, useMemo, useState } from "react";
import { photoDay, registrationMatchForm, type AlsoOnPhoto, type InboxPhoto, type NewSighting, type PhotoMatch, type PhotoOwner, type PhotosFile } from "@touchdown/core";
import { inSentence, sentenceGap, series, t } from "@touchdown/i18n";
import { useApp } from "../data/context.tsx";
import { markImported, removePhotoFiles, rewritePhotosFile, sessionLabel } from "../data/inbox.ts";
import { dateOnly, dateTimeLabel, typeName } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { REVIEW_KEY as SAVED } from "../lib/photos.ts";
import { OwnPhoto, PhotoViewer } from "./OwnPhotos.tsx";
import { chipLabel, dayChips, PhotoAircraft, recordChip, type AircraftChip } from "./PhotoAircraft.tsx";

const BURST_MS = 30_000;

/** An aircraft chosen for a photo: a record of the log ("sightings:ID"), or a sighting the import makes ("new:REG|DAY"). */
type Choice = string;
/** The aircraft chosen for a photo, or the photo left out. No picks and not out: still to place. */
type Decision = { out: boolean; picks: Choice[] };

const matchKey = (m: PhotoMatch) => `${m.table}:${m.id}`;
/** A proposed sighting's key: one sighting for every photo of that aircraft that day. */
const newKey = (n: NewSighting) => `new:${registrationMatchForm(n.registration)}|${n.date}`;

/** The choices `touchdown photos` made: the subject's record or new sighting, and the other aircraft it was sure of. */
function firstDecision(p: InboxPhoto): Decision {
  const picks: Choice[] = [];
  const add = (k: Choice) => !picks.includes(k) && picks.push(k);
  if (p.match) add(matchKey(p.match));
  else if (p.proposal) add(newKey(p.proposal));
  for (const a of p.also ?? []) if (a.match && a.sure) add(matchKey(a.match));
  return { out: false, picks };
}

/** Placed with no doubt: its subject, and every other aircraft seen on it. */
const sureOf = (p: InboxPhoto) => p.sure && (p.also ?? []).every((a) => a.sure);

/** The other aircraft seen on a photo and not chosen: a record not sure enough, or a new sighting to make. */
function suggestionsOf(p: InboxPhoto, picks: Choice[]): Choice[] {
  const out: Choice[] = [];
  const offer = (a: Pick<AlsoOnPhoto, "match" | "proposal">) => {
    const k = a.match ? matchKey(a.match) : a.proposal ? newKey(a.proposal) : null;
    if (k && !picks.includes(k) && !out.includes(k)) out.push(k);
  };
  if (p.match || p.proposal) offer(p);
  for (const a of p.also ?? []) offer(a);
  return out;
}

type Saved = { decisions: Record<string, Decision>; followed: string[] };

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
  onBack: () => void;
  onDiscard: () => void;
  onImported: (added: number) => void;
}

export function PhotoReview({ name, file, open, onBack, onDiscard, onImported }: PhotoReviewProps) {
  const { app } = useApp();
  // In the order taken, so a burst of one aircraft sits together.
  const photos = useMemo(() => [...open].sort((a, b) => String(a.takenAt ?? "").localeCompare(String(b.takenAt ?? "")) || a.source.localeCompare(b.source)), [open]);
  const proposals = useMemo(() => {
    const m = new Map<string, NewSighting>();
    for (const p of photos) for (const n of [p.proposal, ...(p.also ?? []).map((a) => a.proposal)]) if (n) m.set(newKey(n), n);
    return m;
  }, [photos]);

  // A pick the log still has, or a sighting the file offers: a record removed since is dropped from saved choices.
  const valid = (k: Choice) => (k.startsWith("new:") ? proposals.has(k) : !!app.store.get(k.slice(0, k.indexOf(":")) as PhotoOwner, k.slice(k.indexOf(":") + 1)));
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
  // The sections are fixed when the review opens, so a photo changed stays where it is.
  const [sureFiles] = useState(() => new Set(photos.filter(sureOf).map((p) => p.file)));
  const [viewing, setViewing] = useState<{ list: InboxPhoto[]; at: number } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(SAVED + name, JSON.stringify({ decisions: Object.fromEntries(decisions), followed: [...followed] } satisfies Saved));
    } catch {
      // A private window or a full disk: the choices last as long as the page.
    }
  }, [name, decisions, followed]);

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

  const chipOf = (k: Choice): AircraftChip => {
    if (k.startsWith("new:")) {
      const n = proposals.get(k)!;
      const about = [n.typeCode ? typeName(n.typeCode, app.ref) : n.model, n.operator ? (app.ref.operatorByCode(n.operator, n.date)?.name ?? n.operator) : null].filter(Boolean).join(" · ");
      return { key: k, registration: n.registration, detail: t("import.photos.newChip", { about, known: about ? "yes" : "no" }) };
    }
    const i = k.indexOf(":");
    return recordChip(app, k.slice(0, i) as PhotoOwner, k.slice(i + 1));
  };

  const placed = photos.filter((p) => !decisionOf(p).out && decisionOf(p).picks.length);
  const leftOut = photos.filter((p) => decisionOf(p).out);
  const waiting = photos.length - placed.length - leftOut.length;
  const toCheck = photos.filter((p) => !sureFiles.has(p.file));
  const sure = photos.filter((p) => sureFiles.has(p.file));

  /** What the agent saw, as a sentence for the viewer. */
  const reading = (p: InboxPhoto) => {
    const r = p.reading;
    if (!r) return t("import.photos.notRead");
    if (!r.aircraft) return t("import.photos.noAircraft");
    const how = r.registration ? t("import.photos.read", { how: r.how, registration: r.registration }) : t("import.photos.unreadable");
    const seen = [r.airline, r.type ? typeName(r.type, app.ref) : null].filter(Boolean).join(" · ");
    const others = (r.others ?? []).map((o) => o.registration ?? ([o.airline, o.type ? typeName(o.type, app.ref) : null].filter(Boolean).join(" ") || t("import.photos.unknownAircraft")));
    return [
      how,
      seen ? t("import.photos.seen", { what: seen }) : null,
      p.match || !r.registration ? null : p.proposal ? t("import.photos.notLogged") : t("import.photos.notThatDay"),
      others.length ? t("import.photos.alsoSeen", { aircraft: series(others) }) : null,
    ]
      .filter(Boolean)
      .join(sentenceGap());
  };

  /** A tile's second line for a photo still to place: what the agent read, in short. */
  const readShort = (p: InboxPhoto) => {
    const r = p.reading;
    if (!r?.aircraft) return r ? t("import.photos.noAircraft") : t("import.photos.notRead");
    return [r.registration ? t("import.photos.readShort", { registration: r.registration }) : t("import.photos.unreadShort"), r.airline, r.type ? typeName(r.type, app.ref) : null].filter(Boolean).join(" · ");
  };

  const commit = async () => {
    setBusy(true);
    try {
      const rows = placed.flatMap((p) => {
        const values = { file: p.file, width: p.width, height: p.height, bytes: p.bytes, takenAt: p.takenAt, source: p.source, preview: p.preview };
        return decisionOf(p).picks.map((k) => {
          if (k.startsWith("new:")) return { ...values, newSighting: k };
          const i = k.indexOf(":");
          return { ...values, ownerTable: k.slice(0, i) as PhotoOwner, ownerId: k.slice(i + 1) };
        });
      });
      let added = 0;
      let batchId: string | null = null;
      if (rows.length) {
        const r = app.importPhotos(rows, name, photos.length, Object.fromEntries(proposals));
        added = new Set(r.added.map((x) => x.file)).size;
        batchId = r.batchId;
      }
      try {
        await removePhotoFiles(app, leftOut.map((p) => p.file));
        // What is still to place waits in the inbox; a file with nothing left goes with its import.
        if (waiting) await rewritePhotosFile(app, name, { ...file, photos: photos.filter((p) => !decisionOf(p).out && !decisionOf(p).picks.length) });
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

  const tile = (list: InboxPhoto[]) => (p: InboxPhoto) => {
    const d = decisionOf(p);
    const chips = d.picks.map(chipOf);
    // The subject's record known from part of its registration or its livery only: said on the tile.
    const how = p.reading?.how;
    const uncertain = !d.out && p.match && d.picks.includes(matchKey(p.match)) && !p.sure && (how === "partial" || how === "livery") ? how : null;
    const title = d.out ? t("import.photos.leftOut") : chips.length ? chips.map((c) => c.registration).join(" · ") : t("import.photos.notPlaced");
    const detail = d.out ? readShort(p) : chips.length === 1 ? chips[0]!.detail : chips.length ? t("import.photos.aircraftCount", { count: chips.length }) : readShort(p);
    return (
      <li key={p.file} className={`photo-tile${d.out ? " is-out" : chips.length ? "" : " is-open"}`}>
        <button type="button" className="photo-tile__open" onClick={() => setViewing({ list, at: list.indexOf(p) })} aria-label={t("import.photos.zoom", { file: p.source })}>
          <OwnPhoto photo={p} size="thumb" alt="" />
        </button>
        <div className="photo-tile__words">
          <p className="photo-tile__title">
            <span>{title}</span>
            {uncertain && <span className="photo-tile__how">{t("import.photos.how", { how: uncertain })}</span>}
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
        <ul className={`photo-tiles${small ? " photo-tiles--small" : ""}`}>{g.photos.map(tile(list))}</ul>
      </div>
    ));
  };

  const panel = (p: InboxPhoto) => {
    const d = decisionOf(p);
    if (d.out) return <p className="photo-viewer__out">{t("import.photos.outNote")}</p>;
    const day = photoDay(p.takenAt);
    const suggested = suggestionsOf(p, d.picks).map(chipOf);
    const offered = [...proposals.keys()].filter((k) => proposals.get(k)!.date === day && !d.picks.includes(k) && !suggested.some((c) => c.key === k));
    const records = dayChips(app, day, new Set([...d.picks, ...suggested.map((c) => c.key)]));
    const options = [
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
      <div className="commit-bar">
        <p>
          {t("import.photos.commit", { count: placed.length, out: leftOut.length, waiting })}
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
      {viewing && (
        <PhotoViewer
          photos={viewing.list}
          start={viewing.at}
          alt={(p) => p.source}
          onClose={() => setViewing(null)}
          caption={(p) => (
            <>
              {reading(p)}
              {p.reading?.note && <small>{p.reading.note}</small>}
              {followed.has(p.file) && <small>{t("import.photos.followed")}</small>}
              <small>
                {p.takenAt ? dateTimeLabel(p.takenAt) : t("import.photos.noTime")} · {p.source}
              </small>
            </>
          )}
          actions={(p) => {
            const d = decisionOf(p);
            return (
              <button type="button" className="photo-viewer__text-btn" aria-pressed={d.out} onClick={() => decide(p, d.out ? firstDecision(p) : { out: true, picks: [] })}>
                {d.out ? t("import.photos.putBack") : t("import.photos.leaveOut")}
              </button>
            );
          }}
          panel={panel}
        />
      )}
    </div>
  );
}
