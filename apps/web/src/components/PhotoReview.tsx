// The review of a photos file from `touchdown photos` (docs/25, step 7): each photo with what the agent read on it
// and the record it goes with. A photo matched with no doubt is ready; the others wait for the user to choose that
// day's record, or to leave the photo out. Each photo opens full screen and zooms to the export, to read a
// registration. Import adds the photos placed as one import, which can be undone; the ones still to place stay in the
// inbox, and the ones left out are removed from the storage.

import { useMemo, useState } from "react";
import { photoCandidates, photoDay, registrationMatchForm, type InboxPhoto, type NewSighting, type PhotosFile, type PhotoOwner } from "@touchdown/core";
import { inSentence, sentenceGap, t } from "@touchdown/i18n";
import { useApp } from "../data/context.tsx";
import { removePhotoFiles, sessionLabel, rewritePhotosFile, markImported } from "../data/inbox.ts";
import { airlineLabel, dateTimeLabel, typeName } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { OwnPhoto, PhotoViewer } from "./OwnPhotos.tsx";

const BURST_MS = 30_000;
/** A record of the log, a sighting the import makes (by its registration and day), leaving the photo out, or not yet. */
type Choice = { table: PhotoOwner; id: string } | { newSighting: string } | "out" | null;
const key = (c: Choice) => (c === null ? "" : c === "out" ? "out" : "newSighting" in c ? `new:${c.newSighting}` : `${c.table}:${c.id}`);
const fromKey = (k: string): Choice =>
  k === "" ? null : k === "out" ? "out" : k.startsWith("new:") ? { newSighting: k.slice(4) } : { table: k.slice(0, k.indexOf(":")) as PhotoOwner, id: k.slice(k.indexOf(":") + 1) };
/** A proposed sighting's key: one sighting for every photo of that aircraft that day. */
const newKey = (n: NewSighting) => `${registrationMatchForm(n.registration)}|${n.date}`;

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
  const { app, version } = useApp();
  // In the order taken, so a burst of one aircraft sits together.
  const photos = useMemo(() => [...open].sort((a, b) => String(a.takenAt ?? "").localeCompare(String(b.takenAt ?? "")) || a.source.localeCompare(b.source)), [open]);
  // A photo of an aircraft not logged that day starts with its new sighting chosen, to confirm.
  const [chosen, setChosen] = useState<Map<string, Choice>>(() => new Map(photos.map((p) => [p.file, p.match ?? (p.proposal ? { newSighting: newKey(p.proposal) } : null)])));
  const proposals = useMemo(() => new Map(photos.flatMap((p) => (p.proposal ? [[newKey(p.proposal), p.proposal] as const] : []))), [photos]);
  // Photos given their record by the one before them in a burst, so the user can see why.
  const [followed, setFollowed] = useState<Set<string>>(new Set());
  const [viewing, setViewing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const candidates = useMemo(() => {
    const byDay = new Map<string, { value: string; label: string; registration: string | null }[]>();
    for (const p of photos) {
      const day = photoDay(p.takenAt);
      if (!day || byDay.has(day)) continue;
      byDay.set(
        day,
        photoCandidates(app.store, day)
          .map((c) => ({ value: key(c), label: recordLabel(c.table, c.id), registration: c.registration }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      );
    }
    return byDay;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, version, photos]);

  function newLabel(n: NewSighting): string {
    const about = [n.typeCode ? typeName(n.typeCode, app.ref) : n.model, n.operator ? (app.ref.operatorByCode(n.operator, n.date)?.name ?? n.operator) : null].filter(Boolean).join(" · ");
    return t("import.photos.newSighting", { registration: n.registration, about, known: about ? "yes" : "no" });
  }

  function recordLabel(table: PhotoOwner, id: string): string {
    if (table === "sightings") {
      const s = app.store.get("sightings", id);
      return [s?.registration ?? t("import.photos.noRegistration"), s?.operatorId ? airlineLabel(s.operatorId, app.ref) : null, s?.typeCode ? typeName(s.typeCode, app.ref) : null].filter(Boolean).join(" · ");
    }
    const f = app.store.get("flights", id);
    return t("import.photos.yourFlight", { flight: f?.flightNumber ?? "", registration: f?.registration ?? "" });
  }

  const choose = (i: number, c: Choice) => {
    const next = new Map(chosen);
    next.set(photos[i]!.file, c);
    const follow = new Set(followed);
    follow.delete(photos[i]!.file);
    // The photos just after it in its burst that are still to place take the same record.
    if (c && c !== "out") {
      for (let j = i + 1; j < photos.length; j++) {
        const prev = photos[j - 1]!;
        const p = photos[j]!;
        if (!prev.takenAt || !p.takenAt || Date.parse(p.takenAt) - Date.parse(prev.takenAt) > BURST_MS) break;
        if (next.get(p.file) !== null && !follow.has(p.file)) break;
        next.set(p.file, c);
        follow.add(p.file);
      }
    }
    setChosen(next);
    setFollowed(follow);
  };

  const sure = photos.filter((p) => p.sure && key(chosen.get(p.file) ?? null) === key(p.match));
  const toCheck = photos.filter((p) => !sure.includes(p));
  const placed = photos.filter((p) => {
    const c = chosen.get(p.file);
    return c && c !== "out";
  });
  const leftOut = photos.filter((p) => chosen.get(p.file) === "out");
  const waiting = photos.length - placed.length - leftOut.length;

  const reading = (p: InboxPhoto) => {
    const r = p.reading;
    if (!r) return t("import.photos.notRead");
    if (!r.aircraft) return t("import.photos.noAircraft");
    const how = r.registration ? t("import.photos.read", { how: r.how, registration: r.registration }) : t("import.photos.unreadable");
    const seen = [r.airline, r.type].filter(Boolean).join(" · ");
    return [how, seen ? t("import.photos.seen", { what: seen }) : null, p.match || !r.registration ? null : p.proposal ? t("import.photos.notLogged") : t("import.photos.notThatDay")].filter(Boolean).join(sentenceGap());
  };

  const select = (p: InboxPhoto, i: number, dark = false) => {
    const day = photoDay(p.takenAt);
    const own = p.proposal ? [{ value: `new:${newKey(p.proposal)}`, label: newLabel(p.proposal) }] : [];
    // A new sighting another photo of that day proposes, so photos of one unlogged aircraft can share it.
    const others = [...proposals.entries()].filter(([k, n]) => n.date === day && k !== (p.proposal ? newKey(p.proposal) : "")).map(([k, n]) => ({ value: `new:${k}`, label: newLabel(n) }));
    const options = [...own, ...others, ...(day ? (candidates.get(day) ?? []) : [])];
    const c = chosen.get(p.file) ?? null;
    return (
      <select className={`select${dark ? " photo-viewer__select" : ""}`} value={key(c)} onChange={(e) => choose(i, fromKey(e.target.value))} aria-label={t("import.photos.recordFor", { file: p.source })}>
        <option value="">{t("import.photos.choose")}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        <option value="out">{t("import.photos.leaveOut")}</option>
      </select>
    );
  };

  const commit = async () => {
    setBusy(true);
    try {
      const rows = placed.map((p) => {
        const c = chosen.get(p.file) as Exclude<Choice, "out" | null>;
        const values = { file: p.file, width: p.width, height: p.height, bytes: p.bytes, takenAt: p.takenAt, source: p.source, preview: p.preview };
        return "newSighting" in c ? { ...values, newSighting: c.newSighting } : { ...values, ownerTable: c.table, ownerId: c.id };
      });
      let added = 0;
      let batchId: string | null = null;
      if (rows.length) {
        const r = app.importPhotos(rows, name, photos.length, Object.fromEntries(proposals));
        added = r.added.length;
        batchId = r.batchId;
      }
      try {
        await removePhotoFiles(app, leftOut.map((p) => p.file));
        // What is still to place waits in the inbox; a file with nothing left goes with its import.
        if (waiting) await rewritePhotosFile(app, name, { ...file, photos: photos.filter((p) => chosen.get(p.file) === null) });
        else if (batchId) await markImported(app, name, batchId);
        else await rewritePhotosFile(app, name, null);
      } catch {
        // The photos are in the log. The file is counted again at the next look, which drops what is in the log now.
      }
      onImported(added);
    } finally {
      setBusy(false);
    }
  };

  const card = (p: InboxPhoto) => {
    const i = photos.indexOf(p);
    const c = chosen.get(p.file) ?? null;
    return (
      <li key={p.file} className={`photo-card${c === "out" ? " is-off" : ""}`}>
        <button type="button" className="photo-strip__item" onClick={() => setViewing(i)} aria-label={t("import.photos.zoom", { file: p.source })}>
          <OwnPhoto photo={p} size="thumb" alt={p.source} />
        </button>
        <div className="photo-card__words">
          <p className="photo-card__reading">{reading(p)}</p>
          {p.reading?.note && <p className="photo-card__note">{p.reading.note}</p>}
          <p className="photo-card__when">
            {p.takenAt ? dateTimeLabel(p.takenAt) : t("import.photos.noTime")} · {p.source}
          </p>
          {select(p, i)}
          {followed.has(p.file) && <p className="photo-card__note">{t("import.photos.followed")}</p>}
        </div>
      </li>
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
        <section className="section">
          <div className="section__head">
            <h2 className="section__title">{t("import.photos.toPlace")}</h2>
            <span className="section__aside">{t("import.photos.zoomHint")}</span>
          </div>
          <ul className="photo-cards">{toCheck.map(card)}</ul>
        </section>
      )}
      {sure.length > 0 && (
        <section className="section">
          <div className="section__head">
            <h2 className="section__title">{t("import.photos.matched")}</h2>
            <span className="section__aside">{t("import.photos.matchedAside")}</span>
          </div>
          <ul className="photo-cards photo-cards--small">{sure.map(card)}</ul>
        </section>
      )}
      <div className="commit-bar">
        <p>{t("import.photos.commit", { count: placed.length, out: leftOut.length, waiting })}</p>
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
          photos={photos}
          start={viewing}
          alt={(p) => p.source}
          onClose={() => setViewing(null)}
          caption={(p) => (
            <>
              {reading(p)}
              <small>
                {p.takenAt ? dateTimeLabel(p.takenAt) : t("import.photos.noTime")} · {p.source}
              </small>
            </>
          )}
          actions={(p, i) => select(p, i, true)}
        />
      )}
    </div>
  );
}
