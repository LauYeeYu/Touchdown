// The file `touchdown photos` leaves in the inbox (docs/25, "Inbox"): the photos it uploaded, each with the records the
// agent's reading matched (its subject's, and those of the other aircraft whose whole body is on it), and whether each match
// needs the user's look. Reviewed on the Import page.

import { arrivalAirportId } from "../derive.ts";
import { factsProblem, type AirframeFacts } from "../identity/facts.ts";
import { registrationMatchForm } from "../normalise/registration.ts";
import type { RefIndex } from "../ref/index.ts";
import { PHOTO_KINDS, type Row } from "../schema/tables.ts";
import type { Store } from "../store.ts";
import type { NewPhoto, PhotoForFix, PhotoForNew, PhotoOwner } from "./index.ts";
import { PHOTO_NAME_RE } from "./names.ts";

export const PHOTOS_SCHEMA = "touchdown-photos";
/**
 * Version 2 adds the other aircraft on a photo (`also`), and version 3 what each photo shows (`kind`); a version 1 file
 * is read as one with none, and a file before version 3 as one of exterior photos.
 */
export const PHOTOS_VERSION = 3;

/** What a photo shows (docs/25, "Kinds of photo"). */
export type PhotoKind = (typeof PHOTO_KINDS)[number];

/**
 * A kind, as given: one of PHOTO_KINDS, or null. "outside", the exterior's first name, kept in readings of the agent and
 * in photos files written before it was renamed, and still accepted on the command line, is the exterior.
 */
export const readPhotoKind = (v: unknown): PhotoKind | null => (v === "outside" ? "exterior" : typeof v === "string" && (PHOTO_KINDS as readonly string[]).includes(v) ? (v as PhotoKind) : null);
const MAX_PHOTOS = 5000;

/** How the agent knows the registration it gives. */
export const READ_HOW = ["read", "partial", "livery", "none"] as const;
export type ReadHow = (typeof READ_HOW)[number];

/** Another aircraft whose whole body is on a photo, beside its subject, as the agent said it. */
export interface OtherAircraft {
  registration: string | null;
  how: ReadHow;
  sure: boolean;
  airline: string | null;
  type: string | null;
}

/** What the agent saw on a photo, as it said it, or the aircraft the user said it shows (`given`). */
export interface PhotoReading {
  /** Whether an aircraft is the photo's subject: false for a photo of something else. */
  aircraft: boolean;
  /** What the photo shows (docs/25, "Kinds of photo"). None in a reading made before kinds, which said `view` instead. */
  kind?: PhotoKind | null;
  /** Before kinds: most of the aircraft's fuselage, from outside ("whole"), or a part of it. */
  view?: "whole" | "part" | null;
  registration: string | null;
  /** Read in full, in part with one record fitting it, from a livery and type only one record has, or not at all. */
  how: ReadHow;
  /** Sure enough that the user need not look: every character read, or one record that fits what is seen. */
  sure: boolean;
  airline: string | null;
  type: string | null;
  note: string | null;
  /** The other aircraft whose whole body is on it (three parked side by side, one taxiing past the subject). None in readings made before. */
  others?: OtherAircraft[];
  /**
   * Given by the user (`touchdown photos --choose`), not read by the agent: every registration read in full and sure.
   * A reader that knows none shows it as read.
   */
  given?: boolean;
}

/**
 * Whether a photo is left out (Decided with the user, docs/25, "Rules for photos"): one of no aircraft. A photo of an
 * aircraft goes in with its kind, seen whole wherever it is (a museum's included), or its cockpit, its cabin, the view
 * from its window or a detail of it.
 */
export const photoLeftOut = (r: PhotoReading | null): boolean => !!r && !r.aircraft;

/** The kind a reading gives a photo: the agent's, else exterior, as every photo was before kinds. */
export const readingKind = (r: PhotoReading | null): PhotoKind => readPhotoKind(r?.kind) ?? "exterior";

/** A sighting a photo may make: its aircraft read clearly, but no record of that day has it. Filled as `spot` fills one. */
export interface NewSighting {
  registration: string;
  date: string;
  airport: string | null;
  operator: string | null;
  typeCode: string | null;
  model: string | null;
  /**
   * What the airframe lookups know of its aircraft (a serial number, a transponder address), as `touchdown airframes`
   * gives them, stored on the aircraft with the import when they fit its records. None in a file written before; a
   * reader that knows none leaves them.
   */
  facts?: AirframeFacts[];
}

/**
 * A sighting typed one keystroke off the registration a photo read (N529QS for N429QS), with no photo of its own: the
 * review offers to correct it, in place of the new sighting (docs/25, "Reviewing").
 */
export interface PhotoFix {
  sightingId: string;
  /** Its registration now, as typed. */
  was: string;
  /** The sighting the photo would make otherwise: the registration read, and what the lookups know of it. */
  proposal: NewSighting;
}

/** A record of the log a photo goes with. */
export type PhotoMatch = { table: PhotoOwner; id: string };

/** Another aircraft on a photo, and the record of that day it matched. */
export interface AlsoOnPhoto {
  /** As read; null when it could not be. */
  registration: string | null;
  match: PhotoMatch | null;
  sure: boolean;
  proposal?: NewSighting | null;
}

export interface InboxPhoto {
  /** Its name in photos/ (core photoFileName). */
  file: string;
  width: number;
  height: number;
  bytes: number;
  takenAt: string | null;
  /** The export's file name. */
  source: string;
  preview: string | null;
  /** The record its subject matched; null when the review places it. */
  match: PhotoMatch | null;
  /** The match needs no look from the user. */
  sure: boolean;
  /** What the agent saw; null without an agent. */
  reading: PhotoReading | null;
  /** A sighting to make for it, when its registration was read but no record of that day has it. */
  proposal?: NewSighting | null;
  /** The other aircraft whose whole body is on it, each with its own match. */
  also?: AlsoOnPhoto[];
  /** What it shows, as the agent or the user said; none in a file before version 3, whose photos are exterior. */
  kind?: PhotoKind;
}

/** The kind of a photo in a photos file: its own, else the agent's reading's, else exterior. */
export const inboxPhotoKind = (p: Pick<InboxPhoto, "kind" | "reading">): PhotoKind => readPhotoKind(p.kind) ?? readingKind(p.reading);

/**
 * The photo chosen as an aircraft's picture with a photos file (docs/25, "The aircraft's photo"): one of the file's
 * photos, or one of the aircraft's in the log already, kept as its picture as the new ones come.
 */
export interface PhotoPicture {
  registration: string;
  file: string;
}

export interface PhotosFile {
  schema: typeof PHOTOS_SCHEMA;
  version: 1 | 2 | typeof PHOTOS_VERSION;
  createdAt: string;
  checker: "claude" | "codex" | null;
  photos: InboxPhoto[];
  /** The photos chosen as their aircraft's pictures; none in a file written before. A reader that knows none leaves them. */
  pictures?: PhotoPicture[];
}

const isText = (v: unknown, max: number): v is string | null => v === null || (typeof v === "string" && v.length <= max);
const isCount = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 2 ** 40;
const PREVIEW_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]{1,6000}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/;
const ID_RE = /^[0-9A-Za-z_-]{1,64}$/;
const MAX_OTHERS = 12;
/** One answer from each airframe lookup source, at most. */
const MAX_FACTS = 4;

const isMatch = (m: unknown): boolean => {
  const v = m as PhotoMatch | null;
  return v === null || (typeof v === "object" && (v.table === "sightings" || v.table === "flights") && typeof v.id === "string" && ID_RE.test(v.id));
};

const isProposal = (n: NewSighting | null | undefined): boolean =>
  n === undefined ||
  n === null ||
  (typeof n === "object" &&
    typeof n.registration === "string" &&
    !!n.registration &&
    n.registration.length <= 20 &&
    typeof n.date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(n.date) &&
    [n.airport, n.operator, n.typeCode, n.model].every((x) => isText(x, 80)) &&
    (n.facts === undefined || (Array.isArray(n.facts) && n.facts.length <= MAX_FACTS && n.facts.every((f) => !factsProblem(f as unknown as Record<string, unknown>)))));

/** Checks a photos file. The error is for the developer: the file is written by Touchdown. */
export function readPhotosFile(json: unknown): PhotosFile | { error: string } {
  const f = json as Partial<PhotosFile> | null;
  if (!f || typeof f !== "object" || f.schema !== PHOTOS_SCHEMA) return { error: "not a photos file" };
  if (f.version !== 1 && f.version !== 2 && f.version !== PHOTOS_VERSION) return { error: `photos file version ${String(f.version)}` };
  if (f.checker !== null && f.checker !== "claude" && f.checker !== "codex") return { error: "unknown checker" };
  if (!Array.isArray(f.photos) || !f.photos.length || f.photos.length > MAX_PHOTOS) return { error: "no photos" };
  if (f.pictures !== undefined) {
    if (!Array.isArray(f.pictures) || f.pictures.length > MAX_PHOTOS) return { error: "pictures" };
    for (const c of f.pictures) if (!c || typeof c !== "object" || typeof c.registration !== "string" || !c.registration || c.registration.length > 20 || typeof c.file !== "string" || !PHOTO_NAME_RE.test(c.file)) return { error: "pictures" };
  }
  for (const [i, p] of f.photos.entries()) {
    const bad = (what: string) => ({ error: `photo ${i + 1}: ${what}` });
    if (!p || typeof p !== "object") return bad("not an object");
    const extra = Object.keys(p).filter((k) => !["file", "width", "height", "bytes", "takenAt", "source", "preview", "match", "sure", "reading", "proposal", ...(f.version === 1 ? [] : ["also"]), ...(f.version === PHOTOS_VERSION ? ["kind"] : [])].includes(k));
    if (extra.length) return bad(`unexpected ${extra.join(", ")}`);
    if (typeof p.file !== "string" || !PHOTO_NAME_RE.test(p.file)) return bad("file");
    if (!isCount(p.width) || !isCount(p.height) || !isCount(p.bytes)) return bad("size");
    if (p.takenAt !== null && (typeof p.takenAt !== "string" || !DATETIME_RE.test(p.takenAt))) return bad("takenAt");
    if (typeof p.source !== "string" || !p.source || p.source.length > 300) return bad("source");
    if (p.preview !== null && (typeof p.preview !== "string" || !PREVIEW_RE.test(p.preview))) return bad("preview");
    if (p.kind !== undefined && !readPhotoKind(p.kind)) return bad("kind");
    if (!isMatch(p.match)) return bad("match");
    if (typeof p.sure !== "boolean" || (p.sure && !p.match)) return bad("sure");
    const r = p.reading;
    if (r !== null) {
      if (typeof r !== "object" || typeof r.aircraft !== "boolean" || typeof r.sure !== "boolean" || !(READ_HOW as readonly string[]).includes(r.how)) return bad("reading");
      if (![r.registration, r.airline, r.type].every((x) => isText(x, 80)) || !isText(r.note, 500)) return bad("reading");
      if (r.view !== undefined && r.view !== null && r.view !== "whole" && r.view !== "part") return bad("reading");
      if (r.kind !== undefined && r.kind !== null && !readPhotoKind(r.kind)) return bad("reading");
      if (r.given !== undefined && typeof r.given !== "boolean") return bad("reading");
      if (r.others !== undefined) {
        if (!Array.isArray(r.others) || r.others.length > MAX_OTHERS) return bad("reading");
        for (const o of r.others) {
          if (!o || typeof o !== "object" || typeof o.sure !== "boolean" || !(READ_HOW as readonly string[]).includes(o.how)) return bad("reading");
          if (![o.registration, o.airline, o.type].every((x) => isText(x, 80))) return bad("reading");
        }
      }
    }
    if (!isProposal(p.proposal)) return bad("proposal");
    if (p.also !== undefined) {
      if (!Array.isArray(p.also) || p.also.length > MAX_OTHERS) return bad("also");
      for (const a of p.also) {
        if (!a || typeof a !== "object" || !isText(a.registration, 20) || !isMatch(a.match) || typeof a.sure !== "boolean" || (a.sure && !a.match) || !isProposal(a.proposal)) return bad("also");
      }
    }
  }
  return f as PhotosFile;
}

/** A record a photo of a day may belong to. */
export interface PhotoCandidate {
  table: PhotoOwner;
  id: string;
  registration: string | null;
}

/** The day a flight's photos have: its date, at its departure. */
export const flightPhotoDay = (f: Pick<Row<"flights">, "scheduledDate" | "departureScheduledAt">): string | null =>
  f.scheduledDate ?? f.departureScheduledAt?.slice(0, 10) ?? null;

/** The records of a day a photo may belong to: the sightings that day, and flights that day with a registration. */
export function photoCandidates(store: Store, day: string): PhotoCandidate[] {
  const out: PhotoCandidate[] = [];
  for (const s of store.all("sightings")) if (s.seenOn === day) out.push({ table: "sightings", id: s.id, registration: s.registration ?? null });
  for (const f of store.all("flights")) if (flightPhotoDay(f) === day && f.registration) out.push({ table: "flights", id: f.id, registration: f.registration });
  return out;
}

/**
 * How far from a flight's takeoff or landing a photo taken on board may be, in each direction: half a day. A photo on
 * board is taken within an hour or two of takeoff or landing, at boarding or once the aircraft is at the gate, and the
 * margin covers a delay the log's timetable times do not show. A cockpit seen elsewhere on a day of flying is caught at
 * the review, where the type the agent sees must fit the flight's.
 */
export const ON_BOARD_REACH_MS = 12 * 3600_000;

/** A flight a photo taken on board may be of, and how far the photo was from it: 0 while it was in the air. */
export interface FlightNear {
  id: string;
  registration: string | null;
  typeCode: string | null;
  gapMs: number;
}

/**
 * The flights a photo taken on board (a cockpit, a cabin, a window view) may be of (docs/25, "Matching"): the one the
 * user had just got off, or was in while it was in the air, and the one they were about to board, of those within
 * `ON_BOARD_REACH_MS`, nearest first. By the instant, not the date, so a photo before a departure after midnight, or
 * after a landing the next morning, finds its flight. Each flight's takeoff and landing, else its timetable times.
 */
export function flightsNear(store: Store, takenAt: string | null): FlightNear[] {
  const at = takenAt ? Date.parse(takenAt) : NaN;
  if (!Number.isFinite(at)) return [];
  const legs = store
    .all("flights")
    .map((f) => ({ f, up: Date.parse(f.takeoffAt ?? f.departureScheduledAt ?? ""), down: Date.parse(f.landingAt ?? f.arrivalScheduledAt ?? "") }))
    .filter((l) => Number.isFinite(l.up) && Number.isFinite(l.down));
  const before = legs.filter((l) => l.up <= at).sort((a, b) => b.up - a.up)[0];
  const after = legs.filter((l) => l.up > at).sort((a, b) => a.up - b.up)[0];
  return [before ? { l: before, gapMs: Math.max(0, at - before.down) } : null, after ? { l: after, gapMs: after.up - at } : null]
    .filter((x): x is NonNullable<typeof x> => !!x && x.gapMs <= ON_BOARD_REACH_MS)
    .sort((a, b) => a.gapMs - b.gapMs)
    .map(({ l, gapMs }) => ({ id: l.f.id, registration: l.f.registration ?? null, typeCode: l.f.typeCode ?? null, gapMs }));
}

/** Whether the type seen on a photo fits a flight's: the same type code, or one of its family, whose cockpits and cabins look alike. */
export function typeFits(ref: RefIndex, seen: string | null, flown: string | null): boolean {
  if (!seen || !flown) return false;
  if (seen.toUpperCase() === flown.toUpperCase()) return true;
  const family = ref.familyIdOf(seen);
  return !!family && family === ref.familyIdOf(flown);
}

/**
 * The flight a photo taken on board goes with (docs/25, "Matching"): the one whose registration the agent read (on a
 * placard in the cockpit), else the one whose type fits what it saw, else the nearest in time. Sure when the
 * registration was read and sure, or when the type fits that flight alone. The time alone leaves it to the review,
 * with that flight chosen to start with.
 */
export function matchOnBoard(reading: PhotoReading | null, near: readonly FlightNear[], ref: RefIndex): { match: PhotoMatch | null; sure: boolean } {
  if (!near.length) return { match: null, sure: false };
  let read: PhotoMatch | null = null;
  if (reading?.registration && reading.how !== "none") {
    const m = matchAircraft(reading, near.map((f) => ({ table: "flights", id: f.id, registration: f.registration })));
    if (m.sure) return m;
    read = m.match;
  }
  // A registration read without certainty still names the flight; the type it saw may make it sure.
  const fits = near.filter((f) => typeFits(ref, reading?.type ?? null, f.typeCode));
  const hit = read?.id ?? fits[0]?.id ?? near[0]!.id;
  return { match: { table: "flights", id: hit }, sure: fits.length === 1 && fits[0]!.id === hit };
}

/**
 * The records a photo may go with, for the review's list and the agent: those of its day, and the flights near its time,
 * a flight of the day before or after among them (`flightsNear`).
 */
export function photoCandidatesAt(store: Store, takenAt: string | null): PhotoCandidate[] {
  const day = photoDay(takenAt);
  const out = day ? photoCandidates(store, day) : [];
  for (const f of flightsNear(store, takenAt)) if (!out.some((c) => c.table === "flights" && c.id === f.id)) out.push({ table: "flights", id: f.id, registration: f.registration });
  return out;
}

/**
 * The airport a photo was taken at, for a sighting made from it (docs/25, "Matching"): where the flights of its day put
 * the user at its time, at a flight's departure until it took off and at its arrival once it landed (between two
 * flights that do not meet, the nearer one's), as from a window at the gate. A photo taken while one was in the air,
 * without its time, or of a day without a flight with both its times gets the airport most of that day's sightings
 * were at. Each flight's takeoff and landing, else its scheduled departure and arrival. The airport's id, or null.
 */
export function photoAirport(store: Store, takenAt: string | null): string | null {
  const day = photoDay(takenAt);
  if (!day) return null;
  const at = Date.parse(takenAt!);
  const legs = store
    .all("flights")
    .map((f) => ({ from: f.fromAirportId, to: arrivalAirportId(f), off: f.takeoffAt ?? f.departureScheduledAt, on: f.landingAt ?? f.arrivalScheduledAt, day: flightPhotoDay(f) }))
    // A flight of that day, or one that landed on it.
    .filter((l): l is typeof l & { off: string; on: string } => !!l.off && !!l.on && (l.day === day || l.on.slice(0, 10) === day))
    .map((l) => ({ ...l, up: Date.parse(l.off), down: Date.parse(l.on) }))
    .filter((l) => Number.isFinite(l.up) && Number.isFinite(l.down))
    .sort((a, b) => a.up - b.up);
  if (legs.length && Number.isFinite(at)) {
    const next = legs.findIndex((l) => at < l.up);
    const last = next === -1 ? legs.at(-1)! : next > 0 ? legs[next - 1]! : null;
    if (!last) return legs[0]!.from;
    if (at >= last.down) return next === -1 || at - last.down <= legs[next]!.up - at ? last.to : legs[next]!.from;
  }
  const counts = new Map<string, number>();
  for (const s of store.all("sightings")) if (s.seenOn === day && s.airportId) counts.set(s.airportId, (counts.get(s.airportId) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * The record a reading belongs to: the one whose registration it names. Sure when the agent was, and read the
 * registration or knew it from what only that record has. A registration no record of that day has is left to the
 * review, which shows what was read.
 */
export function matchReading(reading: PhotoReading | null, candidates: PhotoCandidate[]): { match: PhotoMatch | null; sure: boolean } {
  if (!reading?.aircraft) return { match: null, sure: false };
  return matchAircraft(reading, candidates);
}

/** The record of one aircraft on a photo, its subject or another, as `matchReading` finds it. */
export function matchAircraft(a: Pick<OtherAircraft, "registration" | "how" | "sure">, candidates: PhotoCandidate[]): { match: PhotoMatch | null; sure: boolean } {
  if (!a.registration || a.how === "none") return { match: null, sure: false };
  const want = registrationMatchForm(a.registration);
  const hits = candidates.filter((c) => c.registration && registrationMatchForm(c.registration) === want);
  // Two records of one aircraft that day (seen landing, then again): the sighting comes first, and the review says.
  const hit = hits.find((c) => c.table === "sightings") ?? hits[0];
  if (!hit) return { match: null, sure: false };
  return { match: { table: hit.table, id: hit.id }, sure: a.sure && hits.length === 1 };
}

// ---------- the review's choices (the Import page and `touchdown review`) ----------

/**
 * An aircraft chosen for a photo: a record of the log ("sightings:ID"), a sighting the import makes ("new:REG|DAY"), or
 * a sighting whose registration the import corrects ("fix:ID|new:REG|DAY").
 */
export type PhotoPick = string;

export const matchKey = (m: PhotoMatch): PhotoPick => `${m.table}:${m.id}`;

/** A proposed sighting's key: one sighting for every photo of that aircraft that day. */
export const proposalKey = (n: NewSighting): PhotoPick => `new:${registrationMatchForm(n.registration)}|${n.date}`;

/** A correction's key: the sighting, and the sighting it stands in for. */
export const fixKey = (sightingId: string, n: NewSighting): PhotoPick => `fix:${sightingId}|${proposalKey(n)}`;

/**
 * Two registrations one keystroke apart, as they compare: one character changed, added or left out, or two side by
 * side swapped (N529QS and N429QS, N955AN and N995AN, N3195J and N3159J).
 */
export function registrationsClose(a: string, b: string): boolean {
  const x = registrationMatchForm(a);
  const y = registrationMatchForm(b);
  if (!x || !y || x === y) return false;
  if (x.length === y.length) {
    const at = [...x].flatMap((c, i) => (c === y[i] ? [] : [i]));
    return at.length === 1 || (at.length === 2 && at[1] === at[0]! + 1 && x[at[0]!] === y[at[1]!] && x[at[1]!] === y[at[0]!]);
  }
  if (Math.abs(x.length - y.length) !== 1) return false;
  const [long, short] = x.length > y.length ? [x, y] : [y, x];
  return [...long].some((_, i) => long.slice(0, i) + long.slice(i + 1) === short);
}

/** What the review offers for a sighting a photo would make: the correction of a typed one when there is exactly one, else the new sighting. */
export function offerFor(n: NewSighting, fixes?: ReadonlyMap<PhotoPick, PhotoFix>): PhotoPick {
  const k = proposalKey(n);
  const mine = [...(fixes ?? new Map<PhotoPick, PhotoFix>()).entries()].filter(([, f]) => proposalKey(f.proposal) === k);
  return mine.length === 1 ? mine[0]![0] : k;
}

/** The registration a pick names: its record's, or that of the sighting the import makes or corrects. */
export function pickRegistration(store: Store, k: PhotoPick, proposals: ReadonlyMap<PhotoPick, NewSighting>, fixes?: ReadonlyMap<PhotoPick, PhotoFix>): string | null {
  const r = pickRecord(k);
  if (r) return store.get(r.table, r.id)?.registration ?? null;
  return (k.startsWith("fix:") ? fixes?.get(k)?.proposal.registration : proposals.get(k)?.registration) ?? null;
}

/**
 * The aircraft in the log a pick goes with: its record's, or for a sighting the import makes or corrects, the one
 * aircraft that registration names, if the log has one. Null for an aircraft new to the log.
 */
export function pickAirframe(store: Store, k: PhotoPick, proposals: ReadonlyMap<PhotoPick, NewSighting>, fixes?: ReadonlyMap<PhotoPick, PhotoFix>): string | null {
  const r = pickRecord(k);
  if (r) return store.get(r.table, r.id)?.airframeId ?? null;
  const reg = pickRegistration(store, k, proposals, fixes);
  const want = reg ? registrationMatchForm(reg) : "";
  const ids = new Set(store.all("registration_periods").filter((p) => p.registration && registrationMatchForm(p.registration) === want).map((p) => p.airframeId));
  return want && ids.size === 1 ? [...ids][0]! : null;
}

/** The record a pick names, or null for a new sighting or a correction. */
export function pickRecord(k: PhotoPick): PhotoMatch | null {
  const i = k.indexOf(":");
  const table = k.slice(0, i);
  return table === "sightings" || table === "flights" ? { table, id: k.slice(i + 1) } : null;
}

/**
 * What the review starts with: the subject's record, or what is offered for it (a correction, else a new sighting),
 * and the other aircraft matched with no doubt.
 */
export function firstPicks(p: InboxPhoto, fixes?: ReadonlyMap<PhotoPick, PhotoFix>): PhotoPick[] {
  const picks: PhotoPick[] = [];
  const add = (k: PhotoPick) => !picks.includes(k) && picks.push(k);
  if (p.match) add(matchKey(p.match));
  else if (p.proposal) add(offerFor(p.proposal, fixes));
  for (const a of p.also ?? []) if (a.match && a.sure) add(matchKey(a.match));
  return picks;
}

/** Placed with no doubt: its subject, and every other aircraft seen on it. */
export const photoSure = (p: InboxPhoto): boolean => p.sure && (p.also ?? []).every((a) => a.sure);

/** The aircraft seen on a photo and not chosen: a record not sure enough, or a correction or a new sighting offered. */
export function photoSuggestions(p: InboxPhoto, picks: readonly PhotoPick[], fixes?: ReadonlyMap<PhotoPick, PhotoFix>): PhotoPick[] {
  const out: PhotoPick[] = [];
  const offer = (a: { match: PhotoMatch | null; proposal?: NewSighting | null }) => {
    const k = a.match ? matchKey(a.match) : a.proposal ? offerFor(a.proposal, fixes) : null;
    if (k && !picks.includes(k) && !out.includes(k)) out.push(k);
  };
  if (p.match || p.proposal) offer(p);
  for (const a of p.also ?? []) offer(a);
  return out;
}

/** The new sightings a file's photos offer, by key. */
export function photoProposals(photos: readonly InboxPhoto[]): Map<PhotoPick, NewSighting> {
  const m = new Map<PhotoPick, NewSighting>();
  for (const p of photos) for (const n of [p.proposal, ...(p.also ?? []).map((a) => a.proposal)]) if (n) m.set(proposalKey(n), n);
  return m;
}

/** The rows `importPhotos` takes for a photo placed with these aircraft: one for each, of the kind the review gave it. */
export function photoImportRows(p: InboxPhoto, picks: readonly PhotoPick[], kind: PhotoKind = inboxPhotoKind(p)): (NewPhoto | PhotoForNew | PhotoForFix)[] {
  const values = { file: p.file, width: p.width, height: p.height, bytes: p.bytes, takenAt: p.takenAt, source: p.source, preview: p.preview, kind };
  return picks.map((k) => {
    const r = pickRecord(k);
    if (r) return { ...values, ownerTable: r.table, ownerId: r.id };
    return k.startsWith("fix:") ? { ...values, fix: k } : { ...values, newSighting: k };
  });
}

/** The records a photo goes with as matched: its subject's, then the other aircraft's, each once. */
export function photoMatches(p: Pick<InboxPhoto, "match" | "also">): PhotoMatch[] {
  const out: PhotoMatch[] = [];
  for (const m of [p.match, ...(p.also ?? []).map((a) => a.match)]) if (m && !out.some((o) => o.table === m.table && o.id === m.id)) out.push(m);
  return out;
}

/** A photo's day at the place it was taken, from its time: the day its records have. */
export const photoDay = (takenAt: string | null): string | null => (takenAt ? takenAt.slice(0, 10) : null);
