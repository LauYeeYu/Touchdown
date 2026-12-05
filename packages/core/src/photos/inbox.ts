// The file `touchdown photos` leaves in the inbox (docs/25, step 7): the photos it uploaded, each with the records the
// agent's reading matched (its subject's, and those of the other aircraft whose whole body is on it), and whether each match
// needs the user's look. Reviewed on the Import page.

import { registrationMatchForm } from "../normalise/registration.ts";
import type { Store } from "../store.ts";
import type { NewPhoto, PhotoForNew, PhotoOwner } from "./index.ts";
import { PHOTO_NAME_RE } from "./names.ts";

export const PHOTOS_SCHEMA = "touchdown-photos";
/** Version 2 adds the other aircraft on a photo (`also`); a version 1 file is read as one with none. */
export const PHOTOS_VERSION = 2;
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

/** What the agent saw on a photo, as it said it. */
export interface PhotoReading {
  /** Whether an aircraft is the photo's subject: false for a photo of something else. */
  aircraft: boolean;
  /** Most of the aircraft's fuselage, from outside ("whole"), or a part of it: a cockpit, a cabin, an engine, a detail. */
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
}

/**
 * Whether a photo is left out (Decided with the user, docs/25, "touchdown photos DIR…"): one of no aircraft, or of a
 * part of one (a cockpit, the cabin's decoration, an engine, the landing gear alone). A photo of an aircraft seen whole
 * goes in, wherever it is, a museum's included.
 */
export const photoLeftOut = (r: PhotoReading | null): boolean => !!r && (!r.aircraft || r.view === "part");

/** A sighting a photo may make: its aircraft read clearly, but no record of that day has it. Filled as `spot` fills one. */
export interface NewSighting {
  registration: string;
  date: string;
  airport: string | null;
  operator: string | null;
  typeCode: string | null;
  model: string | null;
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
}

export interface PhotosFile {
  schema: typeof PHOTOS_SCHEMA;
  version: 1 | typeof PHOTOS_VERSION;
  createdAt: string;
  checker: "claude" | "codex" | null;
  photos: InboxPhoto[];
}

const isText = (v: unknown, max: number): v is string | null => v === null || (typeof v === "string" && v.length <= max);
const isCount = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 2 ** 40;
const PREVIEW_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]{1,6000}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/;
const ID_RE = /^[0-9A-Za-z_-]{1,64}$/;
const MAX_OTHERS = 12;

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
    [n.airport, n.operator, n.typeCode, n.model].every((x) => isText(x, 80)));

/** Checks a photos file. The error is for the developer: the file is written by Touchdown. */
export function readPhotosFile(json: unknown): PhotosFile | { error: string } {
  const f = json as Partial<PhotosFile> | null;
  if (!f || typeof f !== "object" || f.schema !== PHOTOS_SCHEMA) return { error: "not a photos file" };
  if (f.version !== 1 && f.version !== PHOTOS_VERSION) return { error: `photos file version ${String(f.version)}` };
  if (f.checker !== null && f.checker !== "claude" && f.checker !== "codex") return { error: "unknown checker" };
  if (!Array.isArray(f.photos) || !f.photos.length || f.photos.length > MAX_PHOTOS) return { error: "no photos" };
  for (const [i, p] of f.photos.entries()) {
    const bad = (what: string) => ({ error: `photo ${i + 1}: ${what}` });
    if (!p || typeof p !== "object") return bad("not an object");
    const extra = Object.keys(p).filter((k) => !["file", "width", "height", "bytes", "takenAt", "source", "preview", "match", "sure", "reading", "proposal", ...(f.version === 1 ? [] : ["also"])].includes(k));
    if (extra.length) return bad(`unexpected ${extra.join(", ")}`);
    if (typeof p.file !== "string" || !PHOTO_NAME_RE.test(p.file)) return bad("file");
    if (!isCount(p.width) || !isCount(p.height) || !isCount(p.bytes)) return bad("size");
    if (p.takenAt !== null && (typeof p.takenAt !== "string" || !DATETIME_RE.test(p.takenAt))) return bad("takenAt");
    if (typeof p.source !== "string" || !p.source || p.source.length > 300) return bad("source");
    if (p.preview !== null && (typeof p.preview !== "string" || !PREVIEW_RE.test(p.preview))) return bad("preview");
    if (!isMatch(p.match)) return bad("match");
    if (typeof p.sure !== "boolean" || (p.sure && !p.match)) return bad("sure");
    const r = p.reading;
    if (r !== null) {
      if (typeof r !== "object" || typeof r.aircraft !== "boolean" || typeof r.sure !== "boolean" || !(READ_HOW as readonly string[]).includes(r.how)) return bad("reading");
      if (![r.registration, r.airline, r.type].every((x) => isText(x, 80)) || !isText(r.note, 500)) return bad("reading");
      if (r.view !== undefined && r.view !== null && r.view !== "whole" && r.view !== "part") return bad("reading");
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

/** The records of a day a photo may belong to: the sightings that day, and flights that day with a registration. */
export function photoCandidates(store: Store, day: string): PhotoCandidate[] {
  const out: PhotoCandidate[] = [];
  for (const s of store.all("sightings")) if (s.seenOn === day) out.push({ table: "sightings", id: s.id, registration: s.registration ?? null });
  for (const f of store.all("flights")) {
    const date = f.scheduledDate ?? f.departureAt?.slice(0, 10) ?? f.departureScheduledAt?.slice(0, 10) ?? null;
    if (date === day && f.registration) out.push({ table: "flights", id: f.id, registration: f.registration });
  }
  return out;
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

/** An aircraft chosen for a photo: a record of the log ("sightings:ID"), or a sighting the import makes ("new:REG|DAY"). */
export type PhotoPick = string;

export const matchKey = (m: PhotoMatch): PhotoPick => `${m.table}:${m.id}`;

/** A proposed sighting's key: one sighting for every photo of that aircraft that day. */
export const proposalKey = (n: NewSighting): PhotoPick => `new:${registrationMatchForm(n.registration)}|${n.date}`;

/** The record a pick names, or null for a new sighting. */
export function pickRecord(k: PhotoPick): PhotoMatch | null {
  const i = k.indexOf(":");
  const table = k.slice(0, i);
  return table === "sightings" || table === "flights" ? { table, id: k.slice(i + 1) } : null;
}

/** What the review starts with: the subject's record or the new sighting offered for it, and the other aircraft matched with no doubt. */
export function firstPicks(p: InboxPhoto): PhotoPick[] {
  const picks: PhotoPick[] = [];
  const add = (k: PhotoPick) => !picks.includes(k) && picks.push(k);
  if (p.match) add(matchKey(p.match));
  else if (p.proposal) add(proposalKey(p.proposal));
  for (const a of p.also ?? []) if (a.match && a.sure) add(matchKey(a.match));
  return picks;
}

/** Placed with no doubt: its subject, and every other aircraft seen on it. */
export const photoSure = (p: InboxPhoto): boolean => p.sure && (p.also ?? []).every((a) => a.sure);

/** The aircraft seen on a photo and not chosen: a record not sure enough, or a new sighting offered. */
export function photoSuggestions(p: InboxPhoto, picks: readonly PhotoPick[]): PhotoPick[] {
  const out: PhotoPick[] = [];
  const offer = (a: { match: PhotoMatch | null; proposal?: NewSighting | null }) => {
    const k = a.match ? matchKey(a.match) : a.proposal ? proposalKey(a.proposal) : null;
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

/** The rows `importPhotos` takes for a photo placed with these aircraft: one for each. */
export function photoImportRows(p: InboxPhoto, picks: readonly PhotoPick[]): (NewPhoto | PhotoForNew)[] {
  const values = { file: p.file, width: p.width, height: p.height, bytes: p.bytes, takenAt: p.takenAt, source: p.source, preview: p.preview };
  return picks.map((k) => {
    const r = pickRecord(k);
    return r ? { ...values, ownerTable: r.table, ownerId: r.id } : { ...values, newSighting: k };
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
