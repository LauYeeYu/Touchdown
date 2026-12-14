// The user's own photos (docs/25): the names of their files in the storage's photos/ directory, their order on a
// record, and adding them to and taking them off records. A photo of several aircraft is one row for each of their
// records, all naming the same file. The import of a reviewed photos file is in import/photos.ts.

import type { RefIndex } from "../ref/index.ts";
import type { Row } from "../schema/tables.ts";
import type { Store } from "../store.ts";
import { addDays, toZoned } from "../time/index.ts";
import { fixKey, flightPhotoDay, photoCandidates, photoDay, photoMatches, registrationsClose, type InboxPhoto, type NewSighting, type PhotoFix, type PhotoMatch, type PhotoPick } from "./inbox.ts";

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
 * An aircraft's photos (docs/25, "Viewing"): the one chosen as its picture first (docs/25, "The aircraft's photo"),
 * then those of its sightings and flights, newest first, each record's in its own order. The first is the aircraft's
 * picture: its newest, until one is chosen.
 */
export function aircraftPhotos(store: Store, airframeId: string): Photo[] {
  const photos = newestPhotos(store, airframeId);
  const chosen = store.get("airframes", airframeId)?.picture;
  const i = chosen ? photos.findIndex((p) => p.file === chosen) : -1;
  return i > 0 ? [photos[i]!, ...photos.slice(0, i), ...photos.slice(i + 1)] : photos;
}

/** An aircraft's photos, newest first, each record's in its own order. */
function newestPhotos(store: Store, airframeId: string): Photo[] {
  const records: { table: PhotoOwner; id: string; day: string }[] = [
    ...store.all("sightings").filter((s) => s.airframeId === airframeId).map((s) => ({ table: "sightings" as const, id: s.id, day: s.seenAt ?? s.seenOn ?? "" })),
    ...store.all("flights").filter((f) => f.airframeId === airframeId).map((f) => ({ table: "flights" as const, id: f.id, day: f.scheduledDate ?? "" })),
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

/** An aircraft's picture (docs/25, "The aircraft's photo"): the photo chosen, else its newest. */
export const aircraftPicture = (store: Store, airframeId: string): Photo | null => aircraftPhotos(store, airframeId)[0] ?? null;

/**
 * The picture for a record (docs/25, "The aircraft's photo"): for a flight, the photo chosen for it among its
 * aircraft's; else the record's own first photo, else its aircraft's picture.
 */
export function pictureFor(store: Store, ownerTable: PhotoOwner, ownerId: string, airframeId?: string | null): Photo | null {
  if (ownerTable === "flights") {
    const chosen = store.get("flights", ownerId)?.picture;
    const hit = chosen ? pictureChoices(store, "flights", ownerId).find((p) => p.file === chosen) : null;
    if (hit) return hit;
  }
  return recordPicture(store, ownerTable, ownerId) ?? (airframeId ? aircraftPicture(store, airframeId) : null);
}

/** What has a picture chosen: an aircraft, or a flight that shows another of its aircraft's photos. */
export type PictureOwner = "airframes" | "flights";

/**
 * The photos a picture is chosen from (docs/25, "The aircraft's photo"): an aircraft's, and for a flight its aircraft's,
 * or its own when it has no aircraft.
 */
export function pictureChoices(store: Store, table: PictureOwner, id: string): Photo[] {
  if (table === "airframes") return aircraftPhotos(store, id);
  const f = store.get("flights", id);
  if (!f) return [];
  return f.airframeId ? aircraftPhotos(store, f.airframeId) : photosOf(store, "flights", id);
}

/**
 * Choose an aircraft's picture, or the photo shown for a flight; null goes back to the aircraft's newest, or for a
 * flight to its own first photo, else its aircraft's picture. Whether the photo is one it can show.
 */
export function setPicture(store: Store, table: PictureOwner, id: string, file: string | null): boolean {
  const row = store.get(table, id);
  if (!row) return false;
  if (file !== null && !pictureChoices(store, table, id).some((p) => p.file === file)) return false;
  if ((row.picture ?? null) !== file) store.update(table, id, { picture: file });
  return true;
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

/** A date-time's offset from UTC in minutes, as written at its end ("+08:00", "Z"). */
const offsetOf = (s: string): number | null => {
  if (s.endsWith("Z")) return 0;
  const m = /([+-])(\d{2}):(\d{2})$/.exec(s);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
};

/**
 * A photo's time at the place of the record it belongs to (docs/25, "The time a photo was taken, at its place"). A
 * camera may keep another time zone than the place's: daylight saving time not set, or home time after a flight. The
 * instant is right, but the clock and offset are the camera's, a day off at times, so its records are not found.
 * - With its record known (`owner`): given in the offset of the record's airport (a sighting's, a flight's departure)
 *   whenever it differs, when the time there falls on the record's date.
 * - Not known: when no record has the camera's date but one within two days has an airport whose time puts the photo
 *   on that record's date, given in that airport's offset, so the records of that day are found. Records that day at
 *   airports of two offsets leave it as the camera has it.
 * Otherwise it is left as the camera has it.
 */
export function photoTimeAtPlace(store: Store, ref: RefIndex, takenAt: string | null, owner?: PhotoMatch | null): string | null {
  const at = takenAt ? Date.parse(takenAt) : NaN;
  if (!takenAt || !Number.isFinite(at)) return takenAt;
  const cameraDay = photoDay(takenAt)!;
  // A sighting's airport, or a flight's departure: where its date is.
  const atPlace = (m: PhotoMatch): string | null => {
    const s = m.table === "sightings" ? store.get("sightings", m.id) : null;
    const f = m.table === "flights" ? store.get("flights", m.id) : null;
    const day = s ? s.seenOn : f ? flightPhotoDay(f) : null;
    const tz = ref.airport(s ? s.airportId : f ? f.fromAirportId : null)?.tz;
    if (!day || !tz) return null;
    const there = toZoned(at, tz);
    return there.slice(0, 10) === day && offsetOf(there) !== offsetOf(takenAt) ? there : null;
  };
  if (owner) return atPlace(owner) ?? takenAt;
  if (photoCandidates(store, cameraDay).length) return takenAt;
  for (const shift of [-1, 1, -2, 2]) {
    // Records at airports of different offsets that day would give two times: left as the camera has it.
    const times = new Set(photoCandidates(store, addDays(cameraDay, shift)).map(atPlace).filter((x): x is string => !!x));
    if (times.size === 1) return [...times][0]!;
    if (times.size > 1) return takenAt;
  }
  return takenAt;
}

/** A photo whose record is a sighting the import corrects first: `fix` names it in the import's list of corrections. */
export type PhotoForFix = Omit<NewPhoto, "ownerTable" | "ownerId"> & { fix: string };

/**
 * The corrections a review of these photos offers (docs/25, "Reviewing"): for each sighting the photos would make, a
 * sighting of that day typed one keystroke off its registration (core registrationsClose), at the same airport when
 * both say one, with no photo of its own and none of these photos matched to it. A registration typed in a hurry is
 * more likely than a second aircraft so like it that no photo shows.
 */
export function photoFixes(store: Store, ref: RefIndex, photos: readonly InboxPhoto[], proposals: ReadonlyMap<PhotoPick, NewSighting>): Map<PhotoPick, PhotoFix> {
  const out = new Map<PhotoPick, PhotoFix>();
  if (!proposals.size) return out;
  const pictured = sightingsWithPhotos(store);
  const matched = new Set(photos.flatMap((p) => photoMatches(p)).filter((m) => m.table === "sightings").map((m) => m.id));
  for (const n of proposals.values()) {
    const airportId = n.airport ? (ref.airportByCode(n.airport)?.id ?? null) : null;
    for (const s of store.all("sightings")) {
      if (s.seenOn !== n.date || !s.registration || pictured.has(s.id) || matched.has(s.id)) continue;
      if (airportId && s.airportId && s.airportId !== airportId) continue;
      if (registrationsClose(s.registration, n.registration)) out.set(fixKey(s.id, n), { sightingId: s.id, was: s.registration, proposal: n });
    }
  }
  return out;
}

/** Put a record's photos in the order given; the first is the record's picture. */
export function orderPhotos(store: Store, ids: string[]): void {
  store.batch(() => ids.forEach((id, position) => store.get("photos", id)?.position !== position && store.update("photos", id, { position })));
}
