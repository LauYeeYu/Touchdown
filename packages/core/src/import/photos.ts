// The import of a reviewed photos file (docs/25, "The review"): the photos placed, with the sightings the review chose to
// correct or to make, as one import batch that can be undone.

import { saveSighting } from "../edit.ts";
import { applyAirframeFacts } from "../identity/facts.ts";
import { addPhotos, photoRecords, photoTimeAtPlace, setPicture, type NewPhoto, type Photo, type PhotoForFix, type PhotoForNew } from "../photos/index.ts";
import { proposalKey, type NewSighting, type PhotoFix, type PhotoPicture } from "../photos/inbox.ts";
import { registrationMatchForm } from "../normalise/registration.ts";
import type { RefIndex } from "../ref/index.ts";
import type { Change, Store } from "../store.ts";
import { toUtcIso } from "../time/index.ts";
import { applyChange, sightingEdit, type EditInput } from "./changes.ts";

/** The facts the lookups gave for a new sighting's aircraft, stored on the aircraft the sighting has, when they fit its records. */
function storeFacts(store: Store, ref: RefIndex, sightingId: string, n: NewSighting): void {
  for (const facts of n.facts ?? []) {
    // Read again for each: facts with a serial number the log has already merge the aircraft into that one.
    const airframeId = store.get("sightings", sightingId)?.airframeId;
    if (airframeId) applyAirframeFacts(store, ref, airframeId, facts);
  }
}

/**
 * Add photos from a reviewed photos file as one import batch (docs/25, "The review"), which the Import page lists and can
 * undo. The sightings whose registration the review chose to correct are corrected first, as `touchdown edit` would
 * correct them, then the sightings it chose to make for aircraft no record of that day has are made, once each (one
 * standing in for a sighting just corrected is that sighting), and the facts the lookups gave for each one's aircraft
 * (its serial number, its transponder address) are stored on it, as a `facts` change would store them. Each photo's time is given at its record's airport
 * when the camera kept another zone (`photoTimeAtPlace`). Every row the import touches gets a history row with
 * its version before, none for a row it creates, so undoing it puts each back, a corrected registration included. A
 * photo of several aircraft comes once for each record; the batch counts photos, not rows. A photo the log has already,
 * imported from the same file on another device while this review was open, is left out before anything is made for it.
 * Last, each aircraft's picture is the photo the review chose for it, one of these or one in the log already (docs/25,
 * "The aircraft's photo"), in the same batch, so undo puts back the one before.
 */
export function importPhotos(
  store: Store,
  ref: RefIndex,
  given: (NewPhoto | PhotoForNew | PhotoForFix)[],
  meta: { fileName: string; read: number; now?: number; newSightings?: Record<string, NewSighting>; fixes?: Record<string, PhotoFix>; pictures?: PhotoPicture[] },
): { batchId: string; added: Photo[]; sightings: number; corrected: number; pictures: number } {
  const now = meta.now ?? Date.now();
  const inLog = new Set(store.all("photos").map((p) => p.file));
  const photos = given.filter((p) => !inLog.has(p.file));
  const first = new Map<string, Change>();
  const unsubscribe = store.subscribe((list) => {
    for (const c of list) {
      if (c.table === "import_batches" || c.table === "record_history") continue;
      const k = `${c.table}|${c.id}`;
      if (!first.has(k)) first.set(k, c);
    }
  });
  let batchId = "";
  let added: Photo[] = [];
  let sightings = 0;
  let corrected = 0;
  let pictures = 0;
  try {
    store.batch(() => {
      batchId = store.insert("import_batches", { createdAt: toUtcIso(now), sourceKind: "manual", fileName: meta.fileName, mappingPreset: "touchdown_photos", rowsRead: meta.read, agentChecker: "none", status: "committed" }).id;
      // The sighting each correction and each new sighting chosen went to, by its key.
      const fixed = new Map<string, string>();
      const made = new Map<string, string>();
      for (const p of photos) {
        if (!("fix" in p) || fixed.has(p.fix)) continue;
        const f = meta.fixes?.[p.fix];
        const s = f ? store.get("sightings", f.sightingId) : null;
        if (!f || !s) continue;
        // The registration read, and what the lookups know of that aircraft: a type, its model, an airline.
        const input: EditInput = { registration: f.proposal.registration };
        if (f.proposal.typeCode) Object.assign(input, { typeCode: f.proposal.typeCode, model: f.proposal.model ?? "" });
        if (f.proposal.operator) input.airline = f.proposal.operator;
        const built = sightingEdit(store, ref, s, input);
        if ("error" in built) continue;
        applyChange(store, ref, built.change, () => [], { now, history: false });
        storeFacts(store, ref, s.id, f.proposal);
        fixed.set(p.fix, s.id);
        made.set(proposalKey(f.proposal), s.id);
        corrected++;
      }
      const rows: NewPhoto[] = photos.flatMap((p) => {
        if ("fix" in p) {
          const id = fixed.get(p.fix);
          const { fix: _, ...rest } = p;
          return id ? [{ ...rest, ownerTable: "sightings" as const, ownerId: id }] : [];
        }
        if (!("newSighting" in p)) return [p];
        const n = meta.newSightings?.[p.newSighting];
        if (!n) return [];
        let id = made.get(p.newSighting);
        if (!id) {
          id = saveSighting(store, ref, { seenOn: n.date, registrationRaw: n.registration, airportRaw: n.airport, operatorRaw: n.operator, typeCodeRaw: n.typeCode, modelRaw: n.model }).row.id;
          storeFacts(store, ref, id, n);
          made.set(p.newSighting, id);
          sightings++;
        }
        const { newSighting: _, ...rest } = p;
        return [{ ...rest, ownerTable: "sightings" as const, ownerId: id }];
      });
      // Each row's time at its record's airport, the camera's zone aside (core photoTimeAtPlace): the records the review chose included.
      added = addPhotos(store, rows.map((r) => ({ ...r, takenAt: photoTimeAtPlace(store, ref, r.takenAt ?? null, { table: r.ownerTable, id: r.ownerId }) })));
      const files = new Set(added.map((p) => p.file)).size;
      store.update("import_batches", batchId, { rowsAccepted: files, rowsRejected: Math.max(0, meta.read - files) });
      // The aircraft of each picture chosen: the one whose record of that registration has the photo.
      for (const c of meta.pictures ?? []) {
        const want = registrationMatchForm(c.registration);
        const aircraft = photoRecords(store, c.file)
          .map((p) => (p.ownerTable === "flights" ? store.get("flights", p.ownerId) : store.get("sightings", p.ownerId)))
          .find((r) => r?.airframeId && r.registration && registrationMatchForm(r.registration) === want)?.airframeId;
        if (aircraft && store.get("airframes", aircraft)?.picture !== c.file && setPicture(store, "airframes", aircraft, c.file)) pictures++;
      }
    });
  } finally {
    unsubscribe();
  }
  store.batch(() => {
    for (const c of first.values()) {
      const before = c.before as unknown as { rev?: number } | null;
      store.insert("record_history", { tableName: c.table, recordId: c.id, recordRev: before?.rev ?? null, row: (before as Record<string, unknown> | null) ?? null, changedAt: toUtcIso(now), batchId, reason: "import" });
    }
  });
  return { batchId, added, sightings, corrected, pictures };
}
