// The words of the photo review and the viewer (docs/25, "The review" and "Viewing"), shared by the web app and the
// command line: an aircraft a photo may go with, by its registration over its airline and type, what the agent read on
// a photo, in a sentence for the viewer and in short for a tile or a line, and a photo's details as its viewer shows
// them, as on a photo site: its aircraft, where and when it was taken, and the camera, lens and exposure.

import { series, sentenceGap, t } from "@touchdown/i18n";
import type { InboxPhoto, NewSighting, PhotoFix, PhotoKind, PhotoMatch, PhotoPick } from "../photos/inbox.ts";
import { flightPhotoDay, inboxPhotoKind, offerFor, photoDay, pickRecord } from "../photos/inbox.ts";
import { isInside, photoKind, sortPhotos, type Photo, type PhotoOwner } from "../photos/index.ts";
import { airportName } from "../ref/index.ts";
import { searchMatcher, searchText } from "./search.ts";
import type { RefIndex } from "../ref/index.ts";
import type { Store } from "../store.ts";
import { airportWithCode, type CodeStyle } from "./codes.ts";
import { airlineLabel, dateTimeYearLabel, nf, typeName } from "./format.ts";
import type { PhotoFacts } from "../photos/exif.ts";
import { photoRecords } from "../photos/index.ts";

/** An aircraft as a chip or a line shows it: its registration, then its airline and type, or what it is. */
export interface PhotoAircraftLabel {
  registration: string;
  detail: string | null;
}

/** A record of the log: a sighting's registration over its airline and type, a flight's over its number. */
export function photoRecordLabel(store: Store, ref: RefIndex, table: PhotoOwner, id: string): PhotoAircraftLabel {
  if (table === "sightings") {
    const s = store.get("sightings", id);
    const detail = [s?.operatorId ? airlineLabel(s.operatorId, ref) : null, s?.typeCode ? typeName(s.typeCode, ref) : null].filter(Boolean).join(" · ");
    return { registration: s?.registration ?? t("ui.photos.noRegistration"), detail: detail || null };
  }
  const f = store.get("flights", id);
  return { registration: f?.registration ?? t("ui.photos.noRegistration"), detail: t("ui.photos.yourFlight", { flight: f?.flightNumber ?? "" }) };
}

/** A sighting the import would make: its registration over "New sighting" and what the lookups know of it. */
export function photoProposalLabel(n: NewSighting, ref: RefIndex): PhotoAircraftLabel {
  const about = proposalAbout(n, ref);
  return { registration: n.registration, detail: t("import.photos.newChip", { about, known: about ? "yes" : "no" }) };
}

/** What the lookups know of the aircraft of a sighting the import would make: "Embraer Phenom 300 · NetJets". */
const proposalAbout = (n: NewSighting, ref: RefIndex) => [n.typeCode ? typeName(n.typeCode, ref) : n.model, n.operator ? (ref.operatorByCode(n.operator, n.date)?.name ?? n.operator) : null].filter(Boolean).join(" · ");

/** A sighting whose registration the import would correct: the registration read over "Corrects N529QS" and what the lookups know. */
export function photoFixLabel(f: PhotoFix, ref: RefIndex): PhotoAircraftLabel {
  const about = proposalAbout(f.proposal, ref);
  return { registration: f.proposal.registration, detail: t("import.photos.fixChip", { was: f.was, about, known: about ? "yes" : "no" }) };
}

/** A pick of the review, a record, a new sighting or a correction, as a label. */
export function photoPickLabel(store: Store, ref: RefIndex, k: PhotoPick, proposals: ReadonlyMap<PhotoPick, NewSighting>, fixes?: ReadonlyMap<PhotoPick, PhotoFix>): PhotoAircraftLabel {
  const r = pickRecord(k);
  if (r) return photoRecordLabel(store, ref, r.table, r.id);
  const f = fixes?.get(k);
  if (f) return photoFixLabel(f, ref);
  const n = proposals.get(k);
  return n ? photoProposalLabel(n, ref) : { registration: k, detail: null };
}

/** "N123AB · Delta Air Lines · Boeing 737-900": a label on one line. */
export const photoLabelLine = (l: PhotoAircraftLabel) => (l.detail ? `${l.registration} · ${l.detail}` : l.registration);

/**
 * What the agent read on a photo, as sentences: the registration and how, or that the user gave it, what it looks like,
 * what is offered for an aircraft not among the day's records (a sighting typed one keystroke off to correct, or a new
 * one), the others on it.
 */
export function photoReadingText(p: InboxPhoto, ref: RefIndex, fixes?: ReadonlyMap<PhotoPick, PhotoFix>): string {
  const r = p.reading;
  // Taken on board and put with a flight by its time, no registration read: said so.
  const onBoard = isInside(inboxPhotoKind(p)) && p.match?.table === "flights" && !r?.registration ? t("import.photos.onBoard") : null;
  if (!r || !r.aircraft) return [r ? t("import.photos.noAircraft") : t("import.photos.notRead"), onBoard].filter(Boolean).join(sentenceGap());
  const how = !r.registration ? t("import.photos.unreadable") : r.given ? t("import.photos.given", { registration: r.registration }) : t("import.photos.read", { how: r.how, registration: r.registration });
  const seen = [r.airline, r.type ? typeName(r.type, ref) : null].filter(Boolean).join(" · ");
  const others = (r.others ?? []).map((o) => o.registration ?? ([o.airline, o.type ? typeName(o.type, ref) : null].filter(Boolean).join(" ") || t("import.photos.unknownAircraft")));
  return [
    how,
    seen ? t("import.photos.seen", { what: seen }) : null,
    onBoard,
    p.match || !r.registration ? null : p.proposal ? notLogged(p.proposal, fixes) : t("import.photos.notThatDay"),
    others.length ? t("import.photos.alsoSeen", { aircraft: series(others) }) : null,
  ]
    .filter(Boolean)
    .join(sentenceGap());
}

/** For a registration no record of that day has: the correction of a sighting typed one keystroke off, or a new sighting. */
function notLogged(n: NewSighting, fixes?: ReadonlyMap<PhotoPick, PhotoFix>): string {
  const fix = fixes?.get(offerFor(n, fixes));
  return fix ? t("import.photos.fixOffered", { was: fix.was }) : t("import.photos.notLogged");
}

/** A kind of photo in words: "Cockpit", "Window view". */
export const photoKindName = (kind: PhotoKind): string => t("ui.photos.kindName", { kind });

/** What the agent read, in short, for a photo still to place: "Read N123AB · Delta Air Lines · Boeing 737-900". */
export function photoReadingShort(p: InboxPhoto, ref: RefIndex): string {
  const r = p.reading;
  if (!r?.aircraft) return r ? t("import.photos.noAircraft") : t("import.photos.notRead");
  const registration = !r.registration ? t("import.photos.unreadShort") : r.given ? r.registration : t("import.photos.readShort", { registration: r.registration });
  return [registration, r.airline, r.type ? typeName(r.type, ref) : null].filter(Boolean).join(" · ");
}

/** One line of a photo's details: what it is, and its value. */
export interface PhotoDetail {
  key: string;
  label: string;
  value: string;
}

/** An aircraft on a photo in the log, with what its record knows: one for each record the photo goes with. */
export interface PhotoAircraftDetails {
  table: PhotoOwner;
  id: string;
  registration: string;
  /** "Delta Air Lines · Airbus A321". */
  about: string | null;
  lines: PhotoDetail[];
}

/** The aircraft a photo in the log shows, each with its type, airline, serial number and where it was seen or flown. */
export function photoAircraftDetails(store: Store, ref: RefIndex, file: string, codes: CodeStyle = "iata"): PhotoAircraftDetails[] {
  return photoRecords(store, file).flatMap((p) => {
    const table = p.ownerTable as PhotoOwner;
    const r = table === "sightings" ? store.get("sightings", p.ownerId) : store.get("flights", p.ownerId);
    if (!r) return [];
    const operator = table === "sightings" ? (r as { operatorId?: string | null }).operatorId : (r as { airlineId?: string | null }).airlineId;
    const about = [operator ? airlineLabel(operator, ref) : null, r.typeCode ? typeName(r.typeCode, ref) : null].filter(Boolean).join(" · ");
    const airframe = r.airframeId ? store.get("airframes", r.airframeId) : null;
    const place =
      table === "sightings"
        ? airportWithCode((r as { airportId?: string | null }).airportId, ref, (r as { airportRaw?: string | null }).airportRaw, codes)
        : [airportWithCode((r as { fromAirportId?: string | null }).fromAirportId, ref, null, codes), airportWithCode((r as { toAirportId?: string | null }).toAirportId, ref, null, codes)].filter(Boolean).join(" → ");
    const lines: PhotoDetail[] = [
      ...(airframe?.msn ? [{ key: "serial", label: t("ui.photos.details.serial"), value: airframe.msn }] : []),
      ...(place ? [{ key: "place", label: table === "sightings" ? t("ui.photos.details.place") : t("ui.photos.details.flight"), value: place }] : []),
    ];
    return [{ table, id: r.id, registration: r.registration ?? t("ui.photos.noRegistration"), about: about || null, lines }];
  });
}

/** "SONY" and "ILCE-7M4" as "Sony ILCE-7M4"; a model that names its maker ("Canon EOS R5") as it is. */
function cameraName(make: string | null, model: string | null): string | null {
  if (!model) return make;
  if (!make || model.toLowerCase().startsWith(make.toLowerCase().split(" ")[0]!)) return model;
  const maker = make === make.toUpperCase() && make.length > 3 ? make[0] + make.slice(1).toLowerCase() : make;
  return `${maker} ${model}`;
}

/** The exposure time as photographers write it: "1/800 s", "2 s". */
function shutterText(seconds: number): string {
  if (seconds >= 1) return t("ui.photos.details.seconds", { n: nf.format(Math.round(seconds * 10) / 10) });
  return t("ui.photos.details.fraction", { n: Math.round(1 / seconds) });
}

/**
 * When a photo was taken and what took it, from its metadata and its row: the time with its offset, the camera, the lens,
 * the focal length, the exposure, its size and its file. Only what the photo holds.
 */
export function photoCameraDetails(facts: PhotoFacts | null, photo: { takenAt: string | null; width: number | null; height: number | null; source: string | null }, bytes: number | null): PhotoDetail[] {
  const out: PhotoDetail[] = [];
  const add = (key: string, label: string, value: string | null) => value && out.push({ key, label, value });
  add("taken", t("ui.photos.details.taken"), photo.takenAt ? dateTimeYearLabel(photo.takenAt) : null);
  if (facts) {
    add("camera", t("ui.photos.details.camera"), cameraName(facts.make, facts.camera));
    add("lens", t("ui.photos.details.lens"), facts.lens);
    if (facts.focalLength)
      add(
        "focal",
        t("ui.photos.details.focal"),
        t("ui.photos.details.mm", { n: nf.format(facts.focalLength), full: facts.focal35 && facts.focal35 !== Math.round(facts.focalLength) ? nf.format(facts.focal35) : "none" }),
      );
    const exposure = [facts.exposure ? shutterText(facts.exposure) : null, facts.aperture ? t("ui.photos.details.aperture", { n: nf.format(facts.aperture) }) : null, facts.iso ? t("ui.photos.details.iso", { n: facts.iso }) : null].filter(Boolean);
    add("exposure", t("ui.photos.details.exposure"), exposure.join(" · ") || null);
    add("artist", t("ui.photos.details.artist"), facts.artist);
    add("copyright", t("ui.photos.details.copyright"), facts.copyright);
  }
  const mb = bytes ? t("ui.photos.details.megabytes", { n: nf.format(Math.round(bytes / 100_000) / 10) }) : null;
  add("size", t("ui.photos.details.size"), [photo.width && photo.height ? t("ui.photos.details.pixels", { width: photo.width, height: photo.height }) : null, mb].filter(Boolean).join(" · ") || null);
  add("file", t("ui.photos.details.file"), photo.source);
  return out;
}

// ---------- every photo in the log (the Photos page and `touchdown photos list`) ----------

/** A photo of the log, once whatever the number of aircraft on it. */
export interface PhotoListItem {
  /** Its first row: its file, size, time, preview and kind. */
  photo: Photo;
  /** The records it goes with, one per aircraft on it. */
  records: PhotoMatch[];
  /** Each aircraft, as a chip shows it: its registration over its airline and type, or the flight. */
  labels: PhotoAircraftLabel[];
  kind: PhotoKind;
  /** The day it was taken, else its record's. */
  day: string | null;
  /** What a search reads (docs/31, "Searching"): the registrations, airlines, types, flights, airports, kind and file name. */
  text: string;
}

/** Every photo of the log, once each, newest first (docs/25, "The Photos page"). */
export function photoList(store: Store, ref: RefIndex): PhotoListItem[] {
  const byFile = new Map<string, Photo[]>();
  for (const p of store.all("photos")) byFile.set(p.file, [...(byFile.get(p.file) ?? []), p]);
  const out: PhotoListItem[] = [];
  for (const rows of byFile.values()) {
    const [photo] = sortPhotos([...rows]);
    const records = rows.map((r) => ({ table: r.ownerTable as PhotoOwner, id: r.ownerId }));
    const words: (string | null | undefined)[] = [photo!.source, photoKindName(photoKind(photo!))];
    let recordDay: string | null = null;
    for (const m of records) {
      const s = m.table === "sightings" ? store.get("sightings", m.id) : null;
      const f = m.table === "flights" ? store.get("flights", m.id) : null;
      const r = s ?? f;
      if (!r) continue;
      recordDay ??= s ? s.seenOn : f ? flightPhotoDay(f) : null;
      const operator = s ? s.operatorId : f?.airlineId;
      const airports = s ? [s.airportId] : f ? [f.fromAirportId, f.toAirportId, f.divertedToAirportId] : [];
      words.push(r.registration, r.typeCode, r.typeCode ? typeName(r.typeCode, ref) : null, operator ? airlineLabel(operator, ref) : null, f?.flightNumber);
      for (const id of airports) {
        const a = ref.airport(id);
        if (a) words.push(a.iata, a.icao, airportName(a));
      }
    }
    out.push({ photo: photo!, records, labels: records.map((m) => photoRecordLabel(store, ref, m.table, m.id)), kind: photoKind(photo!), day: photoDay(photo!.takenAt) ?? recordDay, text: searchText(words) });
  }
  return out.sort((a, b) => String(b.photo.takenAt ?? b.day ?? "").localeCompare(String(a.photo.takenAt ?? a.day ?? "")) || a.photo.file.localeCompare(b.photo.file));
}

/** The photos a kind, a year and a search leave, each as given or all. */
export function shownPhotos(items: readonly PhotoListItem[], o: { kind?: PhotoKind | "" | null; year?: string | null; search?: string }): PhotoListItem[] {
  const match = searchMatcher(o.search ?? "");
  return items.filter((i) => (!o.kind || i.kind === o.kind) && (!o.year || i.day?.startsWith(o.year)) && (!match || match(i.text)));
}
