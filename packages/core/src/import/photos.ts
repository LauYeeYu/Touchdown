// The import of a reviewed photos file (docs/25, step 7): the photos placed, with the sightings the review chose to
// make, as one import batch that can be undone.

import { saveSighting } from "../edit.ts";
import { addPhotos, type NewPhoto, type Photo, type PhotoForNew } from "../photos/index.ts";
import type { NewSighting } from "../photos/inbox.ts";
import type { RefIndex } from "../ref/index.ts";
import type { Store } from "../store.ts";
import { toUtcIso } from "../time/index.ts";

/**
 * Add photos from a reviewed photos file as one import batch (docs/25, step 7), which the Import page lists and can
 * undo: each row added has a history row with nothing before it, so undoing removes it. Sightings the review chose to
 * make for photos whose aircraft no record of that day has are made first, once each, and undone with them. A photo of
 * several aircraft comes once for each record; the batch counts photos, not rows.
 */
export function importPhotos(
  store: Store,
  ref: RefIndex,
  photos: (NewPhoto | PhotoForNew)[],
  meta: { fileName: string; read: number; now?: number; newSightings?: Record<string, NewSighting> },
): { batchId: string; added: Photo[]; sightings: number } {
  const now = meta.now ?? Date.now();
  let batchId = "";
  let added: Photo[] = [];
  let sightings = 0;
  store.batch(() => {
    batchId = store.insert("import_batches", { createdAt: toUtcIso(now), sourceKind: "manual", fileName: meta.fileName, mappingPreset: "touchdown_photos", rowsRead: meta.read, agentChecker: "none", status: "committed" }).id;
    const made = new Map<string, string>();
    const history = (tableName: "photos" | "sightings", recordId: string) =>
      store.insert("record_history", { tableName, recordId, recordRev: null, row: null, changedAt: toUtcIso(now), batchId, reason: "import" });
    const rows: NewPhoto[] = photos.flatMap((p) => {
      if (!("newSighting" in p)) return [p];
      const n = meta.newSightings?.[p.newSighting];
      if (!n) return [];
      let id = made.get(p.newSighting);
      if (!id) {
        id = saveSighting(store, ref, { seenOn: n.date, registrationRaw: n.registration, airportRaw: n.airport, operatorRaw: n.operator, typeCodeRaw: n.typeCode, modelRaw: n.model }).row.id;
        made.set(p.newSighting, id);
        history("sightings", id);
        sightings++;
      }
      const { newSighting: _, ...rest } = p;
      return [{ ...rest, ownerTable: "sightings" as const, ownerId: id }];
    });
    added = addPhotos(store, rows);
    for (const p of added) history("photos", p.id);
    const files = new Set(added.map((p) => p.file)).size;
    store.update("import_batches", batchId, { rowsAccepted: files, rowsRejected: Math.max(0, meta.read - files) });
  });
  return { batchId, added, sightings };
}
