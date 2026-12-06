// The user's own photos (docs/25): the names of their files in the storage's photos/ directory, their order on a
// record, and adding them to the log as one import batch that can be undone. A photo of several aircraft is one row
// for each of their records, all naming the same file.

import type { RefIndex } from "../ref/index.ts";
import type { Row } from "../schema/tables.ts";
import { saveSighting } from "../edit.ts";
import type { NewSighting } from "./inbox.ts";
import type { Store } from "../store.ts";
import { toUtcIso } from "../time/index.ts";

export { photoTakenAt, readPhotoFacts, type PhotoFacts } from "./exif.ts";
export * from "./inbox.ts";
export * from "./names.ts";

export type PhotoOwner = "flights" | "sightings";
export type Photo = Row<"photos">;

/** A record's photos in their order: by position, then by when they were taken. */
export function photosOf(store: Store, ownerTable: PhotoOwner, ownerId: string): Photo[] {
  return sortPhotos(store.all("photos").filter((p) => p.ownerTable === ownerTable && p.ownerId === ownerId));
}

export function sortPhotos(photos: Photo[]): Photo[] {
  return photos.sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.takenAt ?? "").localeCompare(String(b.takenAt ?? "")) || a.id.localeCompare(b.id));
}

/** The rows of one photo, one for each record it goes with: the aircraft on it. */
export function photoRecords(store: Store, file: string): Photo[] {
  return store.all("photos").filter((p) => p.file === file);
}

/** The sightings that have a photo (docs/25, "Missing photos"): one of the user's own, or a link to one kept elsewhere. */
export function sightingsWithPhotos(store: Store): Set<string> {
  const out = new Set<string>();
  for (const p of store.all("photos")) if (p.ownerTable === "sightings") out.add(p.ownerId);
  for (const l of store.all("photo_links")) if (l.ownerTable === "sightings") out.add(l.ownerId);
  return out;
}

/**
 * A sighting still without a photo: none of the user's own and no link to one. A sighting whose photo count says none
 * was taken (0) is not one: nothing was missed.
 */
export const photoMissing = (s: Pick<Row<"sightings">, "id" | "photoCount">, withPhotos: ReadonlySet<string>): boolean => !withPhotos.has(s.id) && s.photoCount !== 0;

/** Whether the log keeps any photo, of the user's own or as a link: the filters for photos show only then. */
export const usesPhotos = (store: Store): boolean => store.all("photos").length > 0 || store.all("photo_links").length > 0;

/** A record's picture: its first photo, or null. */
export function recordPicture(store: Store, ownerTable: PhotoOwner, ownerId: string): Photo | null {
  return photosOf(store, ownerTable, ownerId)[0] ?? null;
}

/**
 * An aircraft's photos (docs/25, "Viewing"): those of its sightings and flights, newest first, each record's in its
 * own order. The first is the aircraft's picture.
 */
export function aircraftPhotos(store: Store, airframeId: string): Photo[] {
  const records: { table: PhotoOwner; id: string; day: string }[] = [
    ...store.all("sightings").filter((s) => s.airframeId === airframeId).map((s) => ({ table: "sightings" as const, id: s.id, day: s.seenAt ?? s.seenOn ?? "" })),
    ...store.all("flights").filter((f) => f.airframeId === airframeId).map((f) => ({ table: "flights" as const, id: f.id, day: f.departureAt ?? f.scheduledDate ?? "" })),
  ];
  const by = new Map<string, Photo[]>();
  for (const p of store.all("photos")) {
    const k = `${p.ownerTable}/${p.ownerId}`;
    by.set(k, [...(by.get(k) ?? []), p]);
  }
  // A photo with two of its records (seen landing and logged again at the gate) shows once.
  const seen = new Set<string>();
  return records
    .filter((r) => by.has(`${r.table}/${r.id}`))
    .sort((a, b) => b.day.localeCompare(a.day))
    .flatMap((r) => sortPhotos(by.get(`${r.table}/${r.id}`)!))
    .filter((p) => !seen.has(p.file) && !!seen.add(p.file));
}

/** The picture for a record: its own first photo, else its aircraft's newest. */
export function pictureFor(store: Store, ownerTable: PhotoOwner, ownerId: string, airframeId?: string | null): Photo | null {
  return recordPicture(store, ownerTable, ownerId) ?? (airframeId ? (aircraftPhotos(store, airframeId)[0] ?? null) : null);
}

/** A photo to add: its row's values, without position, which follows the record's photos already there. */
export type NewPhoto = Omit<Partial<Photo>, "id" | "position"> & { ownerTable: PhotoOwner; ownerId: string; file: string };

/**
 * Add photos to their records. Each goes after the record's photos, ordered by when it was taken. A photo the record
 * has already (the same file) is left out. Returns the rows added.
 */
export function addPhotos(store: Store, photos: NewPhoto[]): Photo[] {
  const added: Photo[] = [];
  store.batch(() => {
    const sorted = [...photos].sort((a, b) => String(a.takenAt ?? "").localeCompare(String(b.takenAt ?? "")));
    for (const p of sorted) {
      const mine = photosOf(store, p.ownerTable, p.ownerId);
      if (mine.some((m) => m.file === p.file)) continue;
      const position = mine.reduce((n, m) => Math.max(n, (m.position ?? 0) + 1), 0);
      added.push(store.insert("photos", { ...p, position }));
    }
  });
  return added;
}

/** A photo in the log added to another record as well: another aircraft on it. Null when that record has it already. */
export function addPhotoTo(store: Store, photo: Photo, owner: { table: PhotoOwner; id: string }): Photo | null {
  const { file, width, height, bytes, takenAt, source, preview } = photo;
  return addPhotos(store, [{ ownerTable: owner.table, ownerId: owner.id, file, width, height, bytes, takenAt, source, preview }])[0] ?? null;
}

/** Take a photo off a record: its row there goes, and the photo stays with its other records. Whether it was there. */
export function removePhotoFrom(store: Store, file: string, owner: { table: PhotoOwner; id: string }): boolean {
  const rows = store.all("photos").filter((p) => p.file === file && p.ownerTable === owner.table && p.ownerId === owner.id);
  store.batch(() => rows.forEach((p) => store.remove("photos", p.id)));
  return rows.length > 0;
}

/** Make a photo its record's first, the record's picture; the others follow in their order. Whether it is on the record. */
export function makeFirstPhoto(store: Store, file: string, owner: { table: PhotoOwner; id: string }): boolean {
  const mine = photosOf(store, owner.table, owner.id);
  const first = mine.find((p) => p.file === file);
  if (!first) return false;
  orderPhotos(store, [first.id, ...mine.filter((p) => p !== first).map((p) => p.id)]);
  return true;
}

/** A photo whose record is a sighting the import makes: `newSighting` names it in the import's list of new sightings. */
export type PhotoForNew = Omit<NewPhoto, "ownerTable" | "ownerId"> & { newSighting: string };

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

/** Put a record's photos in the order given; the first is the record's picture. */
export function orderPhotos(store: Store, ids: string[]): void {
  store.batch(() => ids.forEach((id, position) => store.get("photos", id)?.position !== position && store.update("photos", id, { position })));
}
