// The user's own photos (docs/25): the names of their files in the storage's photos/ directory, their order on a
// record, and adding them to and taking them off records. A photo of several aircraft is one row for each of their
// records, all naming the same file. The import of a reviewed photos file is in import/photos.ts.

import { arrivalAirportId } from "../derive.ts";
import type { RefIndex } from "../ref/index.ts";
import { PHOTO_KINDS, type Row } from "../schema/tables.ts";
import type { Store } from "../store.ts";
import { addDays, toZoned } from "../time/index.ts";
import { aircraftPhotosIn, aircraftPictureIn, isOutside, photosIn, pictureChoicesIn, pictureIn, type PictureRows } from "./picture.ts";
import { fixKey, flightPhotoDay, photoCandidates, photoDay, photoMatches, registrationsClose, type InboxPhoto, type NewSighting, type PhotoFix, type PhotoMatch, type PhotoPick } from "./inbox.ts";

export { photoTakenAt, readPhotoFacts, type PhotoFacts } from "./exif.ts";
export * from "./inbox.ts";
export * from "./names.ts";
export * from "./unused.ts";
export { isOutside, sortPhotos, type PicturePhoto, type PictureRows, type ShownPicture } from "./picture.ts";

export type PhotoOwner = "flights" | "sightings";
export type Photo = Row<"photos">;

/** What a photo shows (docs/25, "Kinds of photo"). */
export type PhotoKind = (typeof PHOTO_KINDS)[number];
export { PHOTO_KINDS };

/** A photo's kind: a row from before kinds, or with one this version does not know, is of the outside. */
export const photoKind = (p: { kind?: string | null }): PhotoKind => ((PHOTO_KINDS as readonly string[]).includes(p.kind ?? "") ? (p.kind as PhotoKind) : "outside");

/** A kind, as given: one of PHOTO_KINDS, or null. */
export const readPhotoKind = (v: unknown): PhotoKind | null => (typeof v === "string" && (PHOTO_KINDS as readonly string[]).includes(v) ? (v as PhotoKind) : null);

/**
 * The kinds taken inside the aircraft, the user on board (docs/25, "Matching"): they go with the flight the user was on
 * at the time, whatever registration could be read.
 */
export const INSIDE_KINDS: readonly PhotoKind[] = ["cockpit", "cabin", "window"];
export const isInside = (kind: PhotoKind): boolean => INSIDE_KINDS.includes(kind);

/** The store's rows as the picture's functions read them (photos/picture.ts). */
const pictureRows = (store: Store): PictureRows<Photo> => ({
  get photos() {
    return store.all("photos");
  },
  get flights() {
    return store.all("flights");
  },
  get sightings() {
    return store.all("sightings");
  },
  flight: (id) => store.get("flights", id),
  airframe: (id) => store.get("airframes", id),
});

/** A record's photos in their order: by position, then by when they were taken. */
export function photosOf(store: Store, ownerTable: PhotoOwner, ownerId: string): Photo[] {
  return photosIn(pictureRows(store), ownerTable, ownerId);
}

/** The rows of one photo, one for each record it goes with: the aircraft on it. */
export function photoRecords(store: Store, file: string): Photo[] {
  return store.all("photos").filter((p) => p.file === file);
}

/**
 * The sightings that have a photo (docs/25, "Missing photos"): one of the user's own from outside, or a link to one kept
 * elsewhere. A cockpit seen at a museum does not stand in for the photo of the aircraft.
 */
export function sightingsWithPhotos(store: Store): Set<string> {
  const out = new Set<string>();
  for (const p of store.all("photos")) if (p.ownerTable === "sightings" && isOutside(p)) out.add(p.ownerId);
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

/** A record's picture: its first photo from outside, or null. */
export function recordPicture(store: Store, ownerTable: PhotoOwner, ownerId: string): Photo | null {
  return photosOf(store, ownerTable, ownerId).find(isOutside) ?? null;
}

/**
 * An aircraft's photos (docs/25, "Viewing"): those of its sightings and flights, newest first, each record's in its
 * own order. The one chosen as its picture keeps its place (docs/25, "The aircraft's photo").
 */
export function aircraftPhotos(store: Store, airframeId: string): Photo[] {
  return aircraftPhotosIn(pictureRows(store), airframeId);
}

/** An aircraft's picture (docs/25, "The aircraft's photo"): the photo chosen, while it is one of its photos from outside, else its newest from outside. */
export function aircraftPicture(store: Store, airframeId: string): Photo | null {
  return aircraftPictureIn(pictureRows(store), airframeId);
}

/**
 * The picture for a record (docs/25, "The aircraft's photo"): for a flight, the photo chosen for it among its
 * aircraft's; else the record's own first photo, else its aircraft's picture.
 */
export function pictureFor(store: Store, ownerTable: PhotoOwner, ownerId: string, airframeId?: string | null): Photo | null {
  return pictureIn(pictureRows(store), ownerTable, ownerId, airframeId);
}

/** What has a picture chosen: an aircraft, or a flight that shows another of its aircraft's photos. */
export type PictureOwner = "airframes" | "flights";

/**
 * The photos a picture is chosen from (docs/25, "The aircraft's photo"): an aircraft's from outside, and for a flight its
 * aircraft's, or its own when it has no aircraft.
 */
export function pictureChoices(store: Store, table: PictureOwner, id: string): Photo[] {
  return pictureChoicesIn(pictureRows(store), table, id);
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
  const { file, width, height, bytes, takenAt, source, preview, kind } = photo;
  return addPhotos(store, [{ ownerTable: owner.table, ownerId: owner.id, file, width, height, bytes, takenAt, source, preview, kind }])[0] ?? null;
}

/**
 * Say what a photo shows, on every row of it (docs/25, "Kinds of photo"): a photo of several aircraft has one kind.
 * Whether a row changed. A photo no longer of the outside stops being a picture, and its choice is kept (core picture.ts).
 */
export function setPhotoKind(store: Store, file: string, kind: PhotoKind): boolean {
  const rows = photoRecords(store, file).filter((p) => photoKind(p) !== kind);
  store.batch(() => rows.forEach((p) => store.update("photos", p.id, { kind })));
  return rows.length > 0;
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
 * - With its record known (`owner`): given in the offset of the record's airport (a sighting's, a flight's departure, or
 *   its arrival for a photo taken once it landed) whenever it differs, when the time there falls on the record's date
 *   (or at the arrival, the day it landed).
 * - Not known: when no record has the camera's date but one within two days has an airport whose time puts the photo
 *   on that record's date, given in that airport's offset, so the records of that day are found. Records that day at
 *   airports of two offsets leave it as the camera has it.
 * Otherwise it is left as the camera has it.
 */
export function photoTimeAtPlace(store: Store, ref: RefIndex, takenAt: string | null, owner?: PhotoMatch | null): string | null {
  const at = takenAt ? Date.parse(takenAt) : NaN;
  if (!takenAt || !Number.isFinite(at)) return takenAt;
  const cameraDay = photoDay(takenAt)!;
  // A sighting's airport, or a flight's departure, where its date is: its arrival for a photo taken once it landed (a
  // cockpit at the gate), on its date or the day it landed there.
  const atPlace = (m: PhotoMatch): string | null => {
    const s = m.table === "sightings" ? store.get("sightings", m.id) : null;
    const f = m.table === "flights" ? store.get("flights", m.id) : null;
    const landed = f ? (f.landingAt ?? f.arrivalScheduledAt ?? null) : null;
    const arrived = !!landed && at >= Date.parse(landed);
    const days = s ? [s.seenOn] : f ? [flightPhotoDay(f), ...(arrived ? [landed!.slice(0, 10)] : [])] : [];
    const tz = ref.airport(s ? s.airportId : f ? (arrived ? arrivalAirportId(f) : f.fromAirportId) : null)?.tz;
    if (!tz) return null;
    const there = toZoned(at, tz);
    return days.includes(there.slice(0, 10)) && offsetOf(there) !== offsetOf(takenAt) ? there : null;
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
    const airportId = n.airport ? (ref.airportByCode(n.airport, n.date)?.id ?? null) : null;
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
