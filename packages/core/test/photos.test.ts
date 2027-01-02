import { describe, expect, it } from "vitest";
import {
  addPhotos,
  addPhotoTo,
  aircraftPhotos,
  deleteRecord,
  importPhotos,
  matchReading,
  photoCandidates,
  photoLeftOut,
  photoMatches,
  photoMissing,
  photoRecords,
  PHOTOS_SCHEMA,
  readPhotosFile,
  orderPhotos,
  PHOTO_FILE_RE,
  photoFileName,
  photoFileNames,
  photoName,
  photosOf,
  photoTakenAt,
  readPhotoFacts,
  RefIndex,
  saveSighting,
  sightingsWithPhotos,
  undoImport,
  usesPhotos,
} from "../src/index.ts";
import { newStore, refTables } from "./fixtures.ts";
import { aircraftPicture, mergeAirframes, photoKind, photosNamedIn, pickAirframe, pictureChoices, pictureFor, removePhotoFrom, saveFlight, setPhotoKind, setPicture, Store, unusedPhotos } from "../src/index.ts";
import { applyChanges, firstPicks, fixKey, flightsNear, inboxPhotoKind, readingKind, readPhotoKind, matchOnBoard, photoAirport, photoCandidatesAt, typeFits, photoFixes, photoTimeAtPlace, photoImportRows, photoProposals, photoSuggestions, photoSure, readChanges, registrationsClose, type InboxPhoto } from "../src/index.ts";
import { photoCameraDetails, photoList, photoReadingShort, photoReadingText, planChanges, shownPhotos } from "../src/view/index.ts";

// Every registration and date here is made up.

/** A JPEG holding only an Exif segment: IFD0 with the given ASCII and short tags, an Exif IFD and a GPS IFD. */
function jpeg(o: { little?: boolean; original?: string; offset?: string; orientation?: number; model?: string; gps?: boolean; xmpGps?: boolean; make?: string; lens?: string; focal?: [number, number]; fNumber?: [number, number]; exposure?: [number, number]; iso?: number }): Uint8Array {
  const little = o.little ?? true;
  const bytes: number[] = [];
  const u16 = (v: number) => (little ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const u32 = (v: number) => (little ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  // Laid out by hand: header (8), IFD0 at 8, then the Exif IFD, the GPS IFD and the strings after them.
  type Entry = { tag: number; type: number; count: number; value: number[] | string };
  const ifds: Entry[][] = [[], [], []];
  if (o.model) ifds[0]!.push({ tag: 0x0110, type: 2, count: o.model.length + 1, value: o.model });
  if (o.orientation) ifds[0]!.push({ tag: 0x0112, type: 3, count: 1, value: [...u16(o.orientation), 0, 0] });
  if (o.make) ifds[0]!.push({ tag: 0x010f, type: 2, count: o.make.length + 1, value: o.make });
  if (o.lens) ifds[1]!.push({ tag: 0xa434, type: 2, count: o.lens.length + 1, value: o.lens });
  for (const [tag, r] of [[0x920a, o.focal], [0x829d, o.fNumber], [0x829a, o.exposure]] as const) if (r) ifds[1]!.push({ tag, type: 5, count: 1, value: [...u32(r[0]), ...u32(r[1])] });
  if (o.iso) ifds[1]!.push({ tag: 0x8827, type: 3, count: 1, value: [...u16(o.iso), 0, 0] });
  if (o.original) ifds[1]!.push({ tag: 0x9003, type: 2, count: 20, value: o.original });
  if (o.offset) ifds[1]!.push({ tag: 0x9011, type: 2, count: 7, value: o.offset });
  if (o.gps) ifds[2]!.push({ tag: 0x0002, type: 5, count: 3, value: "\0".repeat(24) }, { tag: 0x0004, type: 5, count: 3, value: "\0".repeat(24) });
  const size = (ifd: Entry[]) => 2 + ifd.length * 12 + 4;
  const exifAt = 8 + size(ifds[0]!) + 24;
  const gpsAt = exifAt + size(ifds[1]!);
  let data = gpsAt + size(ifds[2]!);
  ifds[0]!.push({ tag: 0x8769, type: 4, count: 1, value: u32(exifAt) }, { tag: 0x8825, type: 4, count: 1, value: u32(gpsAt) });
  const extra: number[] = [];
  const write = (ifd: Entry[]) => {
    const out: number[] = [...u16(ifd.length)];
    for (const e of ifd) {
      out.push(...u16(e.tag), ...u16(e.type), ...u32(e.count));
      if (typeof e.value === "string") {
        const s = [...e.value].map((ch) => ch.charCodeAt(0)).concat([0]);
        if (s.length <= 4) out.push(...s, ...[0, 0, 0, 0].slice(s.length));
        else {
          out.push(...u32(data));
          extra.push(...s);
          data += s.length;
        }
      } else if (e.value.length > 4) {
        // A value longer than four bytes (a rational) goes after the IFDs, as a string does.
        out.push(...u32(data));
        extra.push(...e.value);
        data += e.value.length;
      } else out.push(...e.value);
    }
    out.push(0, 0, 0, 0);
    return out;
  };
  const ifd0 = write(ifds[0]!);
  // IFD0 grew by the two pointers: the others start after it and 24 bytes of room.
  const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...ifd0];
  while (tiff.length < exifAt) tiff.push(0);
  tiff.push(...write(ifds[1]!));
  tiff.push(...write(ifds[2]!));
  tiff.push(...extra);
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  bytes.push(0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255, ...app1);
  if (o.xmpGps) {
    const xmp = [..."http://ns.adobe.com/xap/1.0/\0<x:xmpmeta exif:GPSLatitude=\"42,21.6N\"/>"].map((ch) => ch.charCodeAt(0));
    bytes.push(0xff, 0xe1, (xmp.length + 2) >> 8, (xmp.length + 2) & 255, ...xmp);
  }
  bytes.push(0xff, 0xda, 0, 2, 0xff, 0xd9);
  return new Uint8Array(bytes);
}

describe("a photo's facts", () => {
  it("reads the time taken with the camera's offset, the orientation and the camera, in either byte order", () => {
    for (const little of [true, false]) {
      const facts = readPhotoFacts(jpeg({ little, original: "2026:03:14 09:26:53", offset: "-04:00", orientation: 6, model: "Camera X" }));
      expect(facts).toMatchObject({ localTime: "2026-03-14T09:26:53", offset: "-04:00", orientation: 6, hasLocation: false, camera: "Camera X", lens: null, aperture: null });
      expect(photoTakenAt(facts)).toBe("2026-03-14T09:26:53-04:00");
    }
  });

  it("reads the camera's maker, the lens, the focal length and the exposure, in either byte order", () => {
    for (const little of [true, false]) {
      const facts = readPhotoFacts(jpeg({ little, original: "2026:03:14 09:26:53", model: "Camera X", make: "Maker", lens: "Lens 200-600mm", focal: [6000, 10], fNumber: [80, 10], exposure: [1, 1000], iso: 400 }));
      expect(facts).toMatchObject({ make: "Maker", lens: "Lens 200-600mm", focalLength: 600, aperture: 8, exposure: 0.001, iso: 400 });
    }
  });

  it("shows the camera, lens, focal length and exposure as a photo site does", () => {
    const facts = readPhotoFacts(jpeg({ original: "2026:03:14 09:26:53", model: "ILCE-7M4", make: "SONY", lens: "Lens 200-600mm", focal: [6000, 10], fNumber: [63, 10], exposure: [1, 800], iso: 100 }));
    const lines = photoCameraDetails(facts, { takenAt: null, width: 6000, height: 4000, source: "DSC0001.jpg" }, 4_700_000);
    expect(lines.map((l) => [l.key, l.value])).toEqual([
      ["camera", "Sony ILCE-7M4"],
      ["lens", "Lens 200-600mm"],
      ["focal", "600 mm"],
      ["exposure", "1/800 s · f/6.3 · ISO 100"],
      ["size", "6000 × 4000 px · 4.7 MB"],
      ["file", "DSC0001.jpg"],
    ]);
    // A model that names its maker keeps its own name; a photo without metadata says only what its row knows.
    expect(photoCameraDetails({ ...facts, make: "Canon", camera: "Canon EOS R5" }, { takenAt: null, width: null, height: null, source: null }, null)[0]!.value).toBe("Canon EOS R5");
    expect(photoCameraDetails(null, { takenAt: null, width: 3, height: 2, source: "a.jpg" }, null).map((l) => l.key)).toEqual(["size", "file"]);
  });

  it("takes the place's offset when the camera recorded none, and has no time without either", () => {
    const facts = readPhotoFacts(jpeg({ original: "2026:03:14 09:26:53" }));
    expect(facts.offset).toBeNull();
    expect(photoTakenAt(facts)).toBeNull();
    expect(photoTakenAt(facts, "+01:00")).toBe("2026-03-14T09:26:53+01:00");
  });

  it("knows a location in Exif's GPS or in XMP", () => {
    expect(readPhotoFacts(jpeg({ original: "2026:03:14 09:26:53" })).hasLocation).toBe(false);
    expect(readPhotoFacts(jpeg({ original: "2026:03:14 09:26:53", gps: true })).hasLocation).toBe(true);
    expect(readPhotoFacts(jpeg({ original: "2026:03:14 09:26:53", xmpGps: true })).hasLocation).toBe(true);
  });

  it("gives empty facts for a file that is not a JPEG", () => {
    expect(readPhotoFacts(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toMatchObject({ localTime: null, offset: null, orientation: 1, hasLocation: false });
  });
});

describe("photo files", () => {
  it("names a photo by its content, the same content always the same name", async () => {
    const a = await photoName(new Uint8Array([1, 2, 3]));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(await photoName(new Uint8Array([1, 2, 3]))).toBe(a);
    expect(await photoName(new Uint8Array([1, 2, 4]))).not.toBe(a);
    expect(photoFileNames(a)).toEqual([`${a}.jpg`, `${a}-2048.jpg`, `${a}-480.jpg`]);
    for (const name of photoFileNames(a)) expect(PHOTO_FILE_RE.test(name)).toBe(true);
    expect(PHOTO_FILE_RE.test(`${a}-999.jpg`)).toBe(false);
    expect(PHOTO_FILE_RE.test(`../${a}.jpg`)).toBe(false);
    expect(photoFileName(a, "thumb")).toBe(`${a}-480.jpg`);
  });
});

describe("photos in the log", () => {
  const ref = new RefIndex(refTables);
  const sighting = (store: ReturnType<typeof newStore>) =>
    saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row;

  it("adds photos after the record's own, in the order taken, and never one file twice", () => {
    const store = newStore();
    const s = sighting(store);
    addPhotos(store, [
      { ownerTable: "sightings", ownerId: s.id, file: "b".repeat(32), takenAt: "2026-03-14T09:30:00-04:00" },
      { ownerTable: "sightings", ownerId: s.id, file: "a".repeat(32), takenAt: "2026-03-14T09:26:53-04:00" },
    ]);
    const more = addPhotos(store, [
      { ownerTable: "sightings", ownerId: s.id, file: "a".repeat(32), takenAt: "2026-03-14T09:26:53-04:00" },
      { ownerTable: "sightings", ownerId: s.id, file: "c".repeat(32), takenAt: "2026-03-14T08:00:00-04:00" },
    ]);
    expect(more).toHaveLength(1);
    expect(photosOf(store, "sightings", s.id).map((p) => [p.file[0], p.position])).toEqual([["a", 0], ["b", 1], ["c", 2]]);
    const ids = photosOf(store, "sightings", s.id).map((p) => p.id);
    orderPhotos(store, [ids[2]!, ids[0]!, ids[1]!]);
    expect(photosOf(store, "sightings", s.id).map((p) => p.file[0])).toEqual(["c", "a", "b"]);
  });

  it("imports photos as one batch, which undo takes away again", () => {
    const store = newStore();
    const s = sighting(store);
    const { batchId, added } = importPhotos(store, ref, [{ ownerTable: "sightings", ownerId: s.id, file: "a".repeat(32) }, { ownerTable: "sightings", ownerId: s.id, file: "b".repeat(32) }], { fileName: "photos-1.json", read: 3 });
    expect(added).toHaveLength(2);
    expect(store.get("import_batches", batchId)).toMatchObject({ mappingPreset: "touchdown_photos", rowsRead: 3, rowsAccepted: 2, rowsRejected: 1 });
    undoImport(store, ref, batchId);
    expect(photosOf(store, "sightings", s.id)).toHaveLength(0);
    expect(store.get("sightings", s.id)).toBeTruthy();
  });

  it("makes a sighting the review chose for photos of an aircraft not logged that day, once, and undoes it with them", () => {
    const store = newStore();
    const newSightings = { n1: { registration: "N555ZZ", date: "2026-03-14", airport: "BOS", operator: null, typeCode: "B738", model: null } };
    const { batchId, added, sightings } = importPhotos(store, ref, [{ newSighting: "n1", file: "a".repeat(32) }, { newSighting: "n1", file: "b".repeat(32) }, { newSighting: "gone", file: "c".repeat(32) }], { fileName: "photos-1.json", read: 3, newSightings });
    expect([added.length, sightings]).toEqual([2, 1]);
    const made = store.all("sightings");
    expect(made).toEqual([expect.objectContaining({ registration: "N555ZZ", seenOn: "2026-03-14", typeCode: "B738" })]);
    expect(photosOf(store, "sightings", made[0]!.id)).toHaveLength(2);
    undoImport(store, ref, batchId);
    expect(store.all("sightings")).toHaveLength(0);
    expect(store.all("photos")).toHaveLength(0);
  });

  it("stores the facts the lookups gave for a new sighting's aircraft on it, and undoes them with it", () => {
    const store = newStore();
    const facts = { provider: "testsite", url: null, fetchedAt: "2026-03-14T20:00Z", registration: "N555ZZ", manufacturer: "Boeing", msn: "99555", lineNumber: null, typeText: "Boeing 737-800", typeCode: "B738", firstFlightDate: "2015-04-02", deliveryDate: null, status: null, registrations: [], icaoHex: "A1B2C3" };
    const newSightings = { n1: { registration: "N555ZZ", date: "2026-03-14", airport: "BOS", operator: null, typeCode: "B738", model: null, facts: [facts] } };
    const { batchId } = importPhotos(store, ref, [{ newSighting: "n1", file: "a".repeat(32) }], { fileName: "photos-1.json", read: 1, newSightings });
    const airframe = store.get("airframes", store.all("sightings")[0]!.airframeId!);
    expect(airframe).toMatchObject({ msn: "99555", firstFlightDate: "2015-04-02" });
    expect(store.all("registration_periods").find((p) => p.registration === "N555ZZ")?.icaoHex).toBe("a1b2c3");
    // Facts that do not fit the aircraft's records are not stored: a first flight after the day it was seen.
    const later = newStore();
    importPhotos(later, ref, [{ newSighting: "n1", file: "b".repeat(32) }], { fileName: "photos-2.json", read: 1, newSightings: { n1: { ...newSightings.n1, facts: [{ ...facts, firstFlightDate: "2027-01-01" }] } } });
    expect(later.get("airframes", later.all("sightings")[0]!.airframeId!)?.msn).toBeNull();
    undoImport(store, ref, batchId);
    expect(store.all("sightings")).toHaveLength(0);
    expect(store.all("airframes").some((a) => a.msn === "99555")).toBe(false);
  });

  it("leaves out a photo the log has already, imported on another device, and makes no sighting for it", () => {
    const store = newStore();
    const s = sighting(store);
    importPhotos(store, ref, [{ ownerTable: "sightings", ownerId: s.id, file: "a".repeat(32) }], { fileName: "photos-1.json", read: 1 });
    const newSightings = { n1: { registration: "N555ZZ", date: "2026-03-14", airport: "BOS", operator: null, typeCode: "B738", model: null } };
    const { added, sightings } = importPhotos(store, ref, [{ newSighting: "n1", file: "a".repeat(32) }], { fileName: "photos-1.json", read: 1, newSightings });
    expect([added.length, sightings]).toEqual([0, 0]);
    expect(store.all("sightings")).toHaveLength(1);
    expect(store.all("photos")).toHaveLength(1);
  });

  it("puts one photo of several aircraft with each of their records, and counts it once in the import", () => {
    const store = newStore();
    const a = sighting(store);
    const b = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
    const file = "a".repeat(32);
    const { batchId } = importPhotos(store, ref, [{ ownerTable: "sightings", ownerId: a.id, file }, { ownerTable: "sightings", ownerId: b.id, file }], { fileName: "photos-1.json", read: 1 });
    expect(store.get("import_batches", batchId)).toMatchObject({ rowsRead: 1, rowsAccepted: 1, rowsRejected: 0 });
    expect(photoRecords(store, file).map((p) => p.ownerId).sort()).toEqual([a.id, b.id].sort());
    // Added to a third record later, once.
    const c = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N789EF", airportRaw: "BOS" }).row;
    const first = photosOf(store, "sightings", a.id)[0]!;
    expect(addPhotoTo(store, first, { table: "sightings", id: c.id })).toMatchObject({ ownerId: c.id, file });
    expect(addPhotoTo(store, first, { table: "sightings", id: c.id })).toBeNull();
    expect(photoRecords(store, file)).toHaveLength(3);
    // Taken off one record, it stays with the others.
    store.remove("photos", first.id);
    expect(photoRecords(store, file).map((p) => p.ownerId).sort()).toEqual([b.id, c.id].sort());
  });

  it("finds the sightings still without a photo, counting a link as one and a photo count of 0 as none missed", () => {
    const store = newStore();
    const a = sighting(store);
    const b = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
    const c = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N789EF", airportRaw: "BOS" }).row;
    const d = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N321GH", airportRaw: "BOS" }).row;
    expect(usesPhotos(store)).toBe(false);
    addPhotos(store, [{ ownerTable: "sightings", ownerId: a.id, file: "a".repeat(32) }]);
    store.insert("photo_links", { ownerTable: "sightings", ownerId: b.id, url: "https://example.com/photo", label: null });
    store.update("sightings", d.id, { photoCount: 0 });
    const withPhotos = sightingsWithPhotos(store);
    expect(usesPhotos(store)).toBe(true);
    expect([a, b, c, store.get("sightings", d.id)!].filter((s) => photoMissing(s, withPhotos)).map((s) => s.registration)).toEqual([c.registration]);
  });

  it("counts only an exterior photo as a sighting's photo, and keeps a photo's kind on every row of it", () => {
    const store = newStore();
    const a = sighting(store);
    const b = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
    const file = "a".repeat(32);
    addPhotos(store, [{ ownerTable: "sightings", ownerId: a.id, file, kind: "cockpit" }]);
    expect(sightingsWithPhotos(store).has(a.id)).toBe(false);
    expect(addPhotoTo(store, photosOf(store, "sightings", a.id)[0]!, { table: "sightings", id: b.id })?.kind).toBe("cockpit");
    setPhotoKind(store, file, "exterior");
    expect(photoRecords(store, file).map((p) => p.kind)).toEqual(["exterior", "exterior"]);
    expect(sightingsWithPhotos(store)).toEqual(new Set([a.id, b.id]));
    // A row from before kinds, or with a kind this version does not know, is exterior.
    expect([photoKind({ kind: null }), photoKind({ kind: "hangar" }), photoKind({ kind: "window" })]).toEqual(["exterior", "exterior", "window"]);
    // Its first name, in older readings and photos files and on the command line, is the exterior.
    expect([readPhotoKind("outside"), readPhotoKind("exterior"), readPhotoKind("Outside")]).toEqual(["exterior", "exterior", null]);
  });

  it("shows an aircraft's photo once when two of its records have it", () => {
    const store = newStore();
    const a = sighting(store);
    const b = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
    const file = "a".repeat(32);
    addPhotos(store, [{ ownerTable: "sightings", ownerId: a.id, file }, { ownerTable: "sightings", ownerId: b.id, file }]);
    expect(aircraftPhotos(store, a.airframeId!)).toHaveLength(1);
  });

  it("leaves out a photo of no aircraft, and keeps one of an aircraft, seen whole or in part, with its kind", () => {
    const r = (o: object) => ({ aircraft: true, registration: null, how: "none" as const, sure: false, airline: null, type: null, note: null, ...o });
    expect(photoLeftOut(r({ kind: "exterior" }))).toBe(false);
    expect(photoLeftOut(r({ kind: "cockpit" }))).toBe(false);
    expect(photoLeftOut(r({ aircraft: false }))).toBe(true);
    expect(photoLeftOut(null)).toBe(false);
    expect([readingKind(r({ kind: "window" })), readingKind(r({ view: "whole" })), readingKind(null)]).toEqual(["window", "exterior", "exterior"]);
  });

  it("takes a record's photos with it when the record is deleted", () => {
    const store = newStore();
    const s = sighting(store);
    addPhotos(store, [{ ownerTable: "sightings", ownerId: s.id, file: "a".repeat(32) }]);
    deleteRecord(store, ref, "sightings", s.id);
    expect(store.all("photos")).toHaveLength(0);
  });
});

describe("a photos file", () => {
  const reading = (o: Partial<Parameters<typeof matchReading>[0] & object> = {}) => ({ aircraft: true, registration: "N123AB", how: "read" as const, sure: true, airline: null, type: null, note: null, ...o });
  const photo = { file: "a".repeat(32), width: 6000, height: 4000, bytes: 5_000_000, takenAt: "2026-03-14T09:26:53-04:00", source: "DSC0001.jpg", preview: null, match: null, sure: false, reading: reading() };
  const file = (photos: unknown[], version = 2) => ({ schema: PHOTOS_SCHEMA, version, createdAt: "2026-03-14T20:00:00Z", checker: "claude", photos });

  it("reads a file Touchdown wrote, and refuses one that names another file or claims a sure match without a record", () => {
    expect("error" in readPhotosFile(file([photo]))).toBe(false);
    expect(readPhotosFile(file([{ ...photo, file: "../tables/flights" }]))).toMatchObject({ error: expect.stringContaining("file") });
    expect(readPhotosFile(file([{ ...photo, sure: true }]))).toMatchObject({ error: expect.stringContaining("sure") });
    expect(readPhotosFile(file([{ ...photo, extra: 1 }]))).toMatchObject({ error: expect.stringContaining("extra") });
    expect(readPhotosFile(file([]))).toMatchObject({ error: "no photos" });
    expect(readPhotosFile({ ...file([photo]), schema: "touchdown-inbox" })).toMatchObject({ error: "not a photos file" });
  });

  it("reads a new sighting's facts, and refuses facts it cannot store", () => {
    const facts = { provider: "testsite", url: null, fetchedAt: "2026-03-14T20:00Z", registration: "N555ZZ", manufacturer: "Boeing", msn: "99555", lineNumber: null, typeText: null, typeCode: "B738", firstFlightDate: null, deliveryDate: null, status: null, registrations: [], icaoHex: "a1b2c3" };
    const proposal = { registration: "N555ZZ", date: "2026-03-14", airport: "KBOS", operator: null, typeCode: "B738", model: null, facts: [facts] };
    expect("error" in readPhotosFile(file([{ ...photo, proposal }]))).toBe(false);
    expect(readPhotosFile(file([{ ...photo, proposal: { ...proposal, facts: [{ ...facts, icaoHex: "not hex" }] } }]))).toMatchObject({ error: expect.stringContaining("proposal") });
    expect(readPhotosFile(file([{ ...photo, proposal: { ...proposal, facts: facts } }]))).toMatchObject({ error: expect.stringContaining("proposal") });
  });

  it("reads the photos chosen as their aircraft's pictures, and refuses one that names no photo", () => {
    expect("error" in readPhotosFile({ ...file([photo]), pictures: [{ registration: "N123AB", file: "b".repeat(32) }] })).toBe(false);
    expect(readPhotosFile({ ...file([photo]), pictures: [{ registration: "N123AB", file: "../x" }] })).toMatchObject({ error: "pictures" });
    expect(readPhotosFile({ ...file([photo]), pictures: [{ registration: "", file: "b".repeat(32) }] })).toMatchObject({ error: "pictures" });
  });

  it("reads the other aircraft on a photo, and a version 1 file as one with none", () => {
    const m = { table: "sightings", id: "01ABC" };
    const others = { ...photo, match: m, reading: reading({ others: [{ registration: "N456CD", how: "read", sure: true, airline: "Delta Air Lines", type: "B739" }] }), also: [{ registration: "N456CD", match: { table: "sightings", id: "01DEF" }, sure: true }] };
    expect("error" in readPhotosFile(file([others]))).toBe(false);
    expect(readPhotosFile(file([{ ...others, also: [{ registration: "N456CD", match: null, sure: true }] }]))).toMatchObject({ error: expect.stringContaining("also") });
    expect(readPhotosFile(file([{ ...others, also: [{ registration: "N456CD", match: { table: "airframes", id: "01DEF" }, sure: false }] }]))).toMatchObject({ error: expect.stringContaining("also") });
    expect("error" in readPhotosFile(file([photo], 1))).toBe(false);
    expect(readPhotosFile(file([others], 1))).toMatchObject({ error: expect.stringContaining("also") });
    expect(readPhotosFile(file([photo], 4))).toMatchObject({ error: "photos file version 4" });
    expect(photoMatches({ match: m as never, also: [{ registration: "N456CD", match: { table: "sightings", id: "01DEF" }, sure: true }, { registration: null, match: null, sure: false }, { registration: "N123AB", match: m as never, sure: true }] })).toEqual([m, { table: "sightings", id: "01DEF" }]);
  });

  it("reads what each photo shows, a file before version 3 as exterior photos, and imports each with its kind", () => {
    const cockpit = { ...photo, kind: "cockpit", reading: reading({ registration: null, how: "none", sure: false, kind: "cockpit", type: "B752" }) };
    expect("error" in readPhotosFile(file([cockpit], 3))).toBe(false);
    expect(readPhotosFile(file([{ ...cockpit, kind: "hangar" }], 3))).toMatchObject({ error: expect.stringContaining("kind") });
    expect(readPhotosFile(file([{ ...photo, reading: reading({ kind: "hangar" as never }) }], 3))).toMatchObject({ error: expect.stringContaining("reading") });
    expect(readPhotosFile(file([cockpit], 2))).toMatchObject({ error: expect.stringContaining("kind") });
    expect([inboxPhotoKind(cockpit as InboxPhoto), inboxPhotoKind({ ...photo, reading: reading({ kind: "cabin" }) } as InboxPhoto), inboxPhotoKind(photo as InboxPhoto)]).toEqual(["cockpit", "cabin", "exterior"]);
    const p = { ...(cockpit as InboxPhoto), match: { table: "flights" as const, id: "01F1" } };
    expect(photoImportRows(p, ["flights:01F1"])).toEqual([expect.objectContaining({ kind: "cockpit", ownerId: "01F1" })]);
    expect(photoImportRows(p, ["flights:01F1"], "cabin")).toEqual([expect.objectContaining({ kind: "cabin" })]);
    // Put with a flight by its time: the review says so.
    const ref = new RefIndex(refTables);
    expect(photoReadingText(p, ref)).toBe("No registration could be read. Looks like Boeing 757-200. Put with the flight you were on when it was taken.");
    expect(photoReadingText({ ...p, reading: null }, ref)).toBe("Not read by an agent. Put with the flight you were on when it was taken.");
  });

  it("reads the aircraft the user gave for a photo, and the review says the user gave them", () => {
    const proposal = { registration: "N123AB", date: "2026-03-14", airport: "KBOS", operator: null, typeCode: null, model: null };
    const given = { ...photo, proposal, reading: reading({ given: true }) };
    expect("error" in readPhotosFile(file([given]))).toBe(false);
    expect(readPhotosFile(file([{ ...photo, reading: reading({ given: "yes" as never }) }]))).toMatchObject({ error: expect.stringContaining("reading") });
    const ref = new RefIndex(refTables);
    expect(photoReadingText(given as InboxPhoto, ref)).toBe("N123AB, as you gave it. Not among your records that day, so a new sighting is offered.");
    expect(photoReadingText({ ...given, reading: reading() } as InboxPhoto, ref)).toMatch(/^Read N123AB\./);
    expect(photoReadingShort({ ...given, proposal: null } as InboxPhoto, ref)).toBe("N123AB");
  });

  it("matches a reading to the day's record of that registration, sure only when the agent was and one record fits", () => {
    const ref = new RefIndex(refTables);
    const store = newStore();
    const a = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
    saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "D-ABCD", airportRaw: "BOS" });
    saveSighting(store, ref, { seenOn: "2026-03-15", registrationRaw: "N999ZZ", airportRaw: "BOS" });
    const day = photoCandidates(store, "2026-03-14");
    expect(day.map((c) => c.registration).sort()).toEqual(["D-ABCD", "N123AB"]);
    expect(matchReading(reading({ registration: "n123ab" }), day)).toEqual({ match: { table: "sightings", id: a.id }, sure: true });
    expect(matchReading(reading({ how: "livery", sure: false }), day)).toEqual({ match: { table: "sightings", id: a.id }, sure: false });
    expect(matchReading(reading({ registration: "N999ZZ" }), day)).toEqual({ match: null, sure: false });
    expect(matchReading(reading({ aircraft: false }), day)).toEqual({ match: null, sure: false });
    expect(matchReading(null, day)).toEqual({ match: null, sure: false });
    // The same aircraft seen twice that day: the review decides.
    saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" });
    expect(matchReading(reading(), photoCandidates(store, "2026-03-14")).sure).toBe(false);
  });
});

describe("the review's choices", () => {
  const base = { file: "a".repeat(32), width: 6000, height: 4000, bytes: 1, takenAt: "2026-03-14T09:26:53-04:00", source: "DSC0001.jpg", preview: null, reading: null };
  const s1 = { table: "sightings" as const, id: "01S1" };
  const s2 = { table: "sightings" as const, id: "01S2" };
  const n = { registration: "N555ZZ", date: "2026-03-14", airport: "BOS", operator: null, typeCode: null, model: null };

  it("starts with the subject's record and the other aircraft matched with no doubt, and offers the rest", () => {
    const p: InboxPhoto = { ...base, match: s1, sure: true, also: [{ registration: "N456CD", match: s2, sure: true }, { registration: "N555ZZ", match: null, sure: false, proposal: n }] };
    expect(firstPicks(p)).toEqual(["sightings:01S1", "sightings:01S2"]);
    expect(photoSure(p)).toBe(false);
    expect(photoSuggestions(p, firstPicks(p))).toEqual(["new:N555ZZ|2026-03-14"]);
    expect([...photoProposals([p]).keys()]).toEqual(["new:N555ZZ|2026-03-14"]);
    expect(photoImportRows(p, ["sightings:01S1", "new:N555ZZ|2026-03-14"])).toEqual([
      expect.objectContaining({ file: p.file, ownerTable: "sightings", ownerId: "01S1" }),
      expect.objectContaining({ file: p.file, newSighting: "new:N555ZZ|2026-03-14" }),
    ]);
  });

  it("starts a photo of an aircraft not logged with its new sighting, and one not read with nothing", () => {
    expect(firstPicks({ ...base, match: null, sure: false, proposal: n })).toEqual(["new:N555ZZ|2026-03-14"]);
    expect(firstPicks({ ...base, match: null, sure: false })).toEqual([]);
    expect(photoSure({ ...base, match: s1, sure: true })).toBe(true);
  });
});

describe("the airport a photo was taken at", () => {
  const ref = new RefIndex(refTables);
  const id = (code: string) => ref.airportByCode(code)!.id;

  it("puts the user where the day's flights put them: at a departure until takeoff, at an arrival once landed", () => {
    const store = newStore();
    saveFlight(store, ref, { scheduledDate: "2026-03-14", flightNumber: "XY101", fromRaw: "BOS", toRaw: "JFK", takeoffAt: "2026-03-14T08:00-04:00", landingAt: "2026-03-14T09:10-04:00" });
    // Its timetable times only, and leaving from another airport than the first landed at.
    saveFlight(store, ref, { scheduledDate: "2026-03-14", flightNumber: "XY202", fromRaw: "ATL", toRaw: "SEA", departureScheduledAt: "2026-03-14T13:00-04:00", arrivalScheduledAt: "2026-03-14T15:30-07:00" });
    saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "LHR" });
    expect(photoAirport(store, "2026-03-14T07:00:00-04:00")).toBe(id("BOS"));
    expect(photoAirport(store, "2026-03-14T09:30:00-04:00")).toBe(id("JFK"));
    // Between two flights that do not meet: the nearer one's.
    expect(photoAirport(store, "2026-03-14T12:30:00-04:00")).toBe(id("ATL"));
    expect(photoAirport(store, "2026-03-14T16:00:00-07:00")).toBe(id("SEA"));
    // In the air: the day's sightings say.
    expect(photoAirport(store, "2026-03-14T08:30:00-04:00")).toBe(id("LHR"));
    expect(photoAirport(store, null)).toBeNull();
  });

  it("counts a flight that landed on the photo's day, and else takes the airport most of the day's sightings were at", () => {
    const store = newStore();
    saveFlight(store, ref, { scheduledDate: "2026-03-15", flightNumber: "XY303", fromRaw: "SEA", toRaw: "BOS", takeoffAt: "2026-03-15T23:00-07:00", landingAt: "2026-03-16T07:20-04:00" });
    expect(photoAirport(store, "2026-03-16T08:00:00-04:00")).toBe(id("BOS"));
    for (const code of ["FRA", "LHR", "FRA"]) saveSighting(store, ref, { seenOn: "2026-03-20", registrationRaw: "D-ABCD", airportRaw: code });
    expect(photoAirport(store, "2026-03-20T10:00:00+01:00")).toBe(id("FRA"));
    expect(photoAirport(store, "2026-03-21T10:00:00+01:00")).toBeNull();
  });
});

describe("the flight a photo taken on board goes with", () => {
  const ref = new RefIndex(refTables);
  // A connection: in on a 737 that lands at 11:30, out on a 757 that takes off at 13:30, and a night flight after midnight.
  const setUp = () => {
    const store = newStore();
    const inbound = saveFlight(store, ref, { scheduledDate: "2026-03-14", flightNumber: "XY101", fromRaw: "SEA", toRaw: "JFK", registrationRaw: "N101XY", typeCodeRaw: "B738", takeoffAt: "2026-03-14T03:00-07:00", landingAt: "2026-03-14T11:30-04:00" }).row;
    const outbound = saveFlight(store, ref, { scheduledDate: "2026-03-14", flightNumber: "XY202", fromRaw: "JFK", toRaw: "BOS", registrationRaw: "N202XY", typeCodeRaw: "B752", takeoffAt: "2026-03-14T13:30-04:00", landingAt: "2026-03-14T14:40-04:00" }).row;
    const night = saveFlight(store, ref, { scheduledDate: "2026-03-21", flightNumber: "XY303", fromRaw: "PVG", toRaw: "FRA", typeCodeRaw: "A333", takeoffAt: "2026-03-21T00:10+08:00", landingAt: "2026-03-21T06:30+01:00" }).row;
    return { store, inbound, outbound, night };
  };
  const reading = (o: object = {}) => ({ aircraft: true, registration: null, how: "none" as const, sure: false, airline: null, type: null, note: null, ...o });

  it("finds the flight just left and the one about to board, by the instant, over midnight too", () => {
    const { store, inbound, outbound, night } = setUp();
    expect(flightsNear(store, "2026-03-14T12:00:00-04:00").map((f) => [f.id, f.gapMs / 60_000])).toEqual([[inbound.id, 30], [outbound.id, 90]]);
    // In the air it is the flight alone, the next one more than half a day away.
    expect(flightsNear(store, "2026-03-14T14:00:00-04:00").map((f) => [f.id, f.gapMs])).toEqual([[outbound.id, 0]]);
    // The evening before a departure after midnight, dated the next day.
    expect(flightsNear(store, "2026-03-20T23:30:00+08:00").map((f) => f.id)).toEqual([night.id]);
    expect(photoCandidatesAt(store, "2026-03-20T23:30:00+08:00").map((c) => c.id)).toEqual([night.id]);
    // Far from every flight, or with no time: none.
    expect(flightsNear(store, "2026-03-17T12:00:00-04:00")).toEqual([]);
    expect(flightsNear(store, null)).toEqual([]);
  });

  it("matches by the registration read, then by the type seen, then by the nearest in time, sure only when the photo says which", () => {
    const { store, inbound, outbound } = setUp();
    const near = flightsNear(store, "2026-03-14T12:00:00-04:00");
    expect(matchOnBoard(reading(), near, ref)).toEqual({ match: { table: "flights", id: inbound.id }, sure: false });
    expect(matchOnBoard(reading({ type: "B752" }), near, ref)).toEqual({ match: { table: "flights", id: outbound.id }, sure: true });
    // An A321neo's cockpit looks like an A321's: the same family fits.
    expect([typeFits(ref, "A321", "A21N"), typeFits(ref, "b738", "B738"), typeFits(ref, "B738", "B752"), typeFits(ref, null, "B738")]).toEqual([true, true, false, false]);
    expect(matchOnBoard(reading({ type: "A333" }), near, ref)).toEqual({ match: { table: "flights", id: inbound.id }, sure: false });
    expect(matchOnBoard(reading({ registration: "N202XY", how: "read", sure: true }), near, ref)).toEqual({ match: { table: "flights", id: outbound.id }, sure: true });
    // A registration read without certainty names the flight, and the type seen makes it sure only when it fits that flight alone.
    expect(matchOnBoard(reading({ registration: "N202XY", how: "partial", sure: false, type: "B752" }), near, ref)).toEqual({ match: { table: "flights", id: outbound.id }, sure: true });
    expect(matchOnBoard(reading({ registration: "N202XY", how: "partial", sure: false, type: "B738" }), near, ref)).toEqual({ match: { table: "flights", id: outbound.id }, sure: false });
    expect(matchOnBoard(reading({ registration: "N202XY", how: "partial", sure: false }), near, ref)).toEqual({ match: { table: "flights", id: outbound.id }, sure: false });
    expect(matchOnBoard(reading({ type: "B752" }), [], ref)).toEqual({ match: null, sure: false });
  });
});

describe("every photo in the log", () => {
  const ref = new RefIndex(refTables);

  it("lists each photo once, newest first, with its aircraft, and narrows them by kind, year and search", () => {
    const store = newStore();
    const a = saveSighting(store, ref, { seenOn: "2025-03-14", registrationRaw: "N123AB", airportRaw: "BOS", typeCodeRaw: "B738" }).row;
    const b = saveSighting(store, ref, { seenOn: "2025-03-14", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
    const f = saveFlight(store, ref, { scheduledDate: "2026-06-01", flightNumber: "XY101", fromRaw: "SEA", toRaw: "JFK", registrationRaw: "N777XY", typeCodeRaw: "B752" }).row;
    addPhotos(store, [
      { ownerTable: "sightings", ownerId: a.id, file: "a".repeat(32), takenAt: "2025-03-14T10:00-04:00", source: "DSC0001.jpg" },
      { ownerTable: "sightings", ownerId: b.id, file: "a".repeat(32), takenAt: "2025-03-14T10:00-04:00", source: "DSC0001.jpg" },
      { ownerTable: "flights", ownerId: f.id, file: "b".repeat(32), takenAt: "2026-06-01T12:00-04:00", source: "DSC0002.jpg", kind: "cockpit" },
    ]);
    const all = photoList(store, ref);
    expect(all.map((i) => [i.photo.file[0], i.kind, i.day, i.labels.map((l) => l.registration)])).toEqual([
      ["b", "cockpit", "2026-06-01", ["N777XY"]],
      ["a", "exterior", "2025-03-14", ["N123AB", "N456CD"]],
    ]);
    const files = (o: Parameters<typeof shownPhotos>[1]) => shownPhotos(all, o).map((i) => i.photo.file[0]);
    expect(files({ kind: "cockpit" })).toEqual(["b"]);
    expect(files({ year: "2025" })).toEqual(["a"]);
    expect(files({ search: "n456" })).toEqual(["a"]);
    expect(files({ search: "XY101 JFK" })).toEqual(["b"]);
    expect(files({ search: "Cockpit" })).toEqual(["b"]);
    expect(files({ search: "757" })).toEqual(["b"]);
    expect(files({ kind: "", year: null, search: "" })).toEqual(["b", "a"]);
  });
});

describe("the time a photo was taken, at its place", () => {
  const ref = new RefIndex(refTables);

  it("gives a photo dated by a camera on another time zone the time at the airport of the record it belongs to", () => {
    const store = newStore();
    saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" });
    // On China time at Boston: the morning of the 15th there is the evening of the 14th at Boston, the same instant.
    expect(photoTimeAtPlace(store, ref, "2026-03-15T08:30:00+08:00")).toBe("2026-03-14T20:30-04:00");
    // A camera on the right time, or a day no record near it fits, is left as it is.
    expect(photoTimeAtPlace(store, ref, "2026-03-14T20:30:00-04:00")).toBe("2026-03-14T20:30:00-04:00");
    expect(photoTimeAtPlace(store, ref, "2026-03-20T08:30:00+08:00")).toBe("2026-03-20T08:30:00+08:00");
    expect(photoTimeAtPlace(store, ref, null)).toBeNull();
  });

  it("keeps the camera's time when its own day has records, and when the records near it are at airports of two offsets", () => {
    const store = newStore();
    saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" });
    saveSighting(store, ref, { seenOn: "2026-03-15", registrationRaw: "N456CD", airportRaw: "HND" });
    expect(photoTimeAtPlace(store, ref, "2026-03-15T08:30:00+08:00")).toBe("2026-03-15T08:30:00+08:00");
    const two = newStore();
    saveSighting(two, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" });
    saveSighting(two, ref, { seenOn: "2026-03-14", registrationRaw: "N789EF", airportRaw: "SEA" });
    expect(photoTimeAtPlace(two, ref, "2026-03-15T11:30:00+08:00")).toBe("2026-03-15T11:30:00+08:00");
  });

  it("gives a photo taken once a flight landed the time at its arrival, the camera still on the departure's", () => {
    const store = newStore();
    const f = saveFlight(store, ref, { scheduledDate: "2026-03-14", flightNumber: "XY101", fromRaw: "SEA", toRaw: "BOS", takeoffAt: "2026-03-14T09:00-07:00", landingAt: "2026-03-14T17:20-04:00" }).row;
    const at = { table: "flights" as const, id: f.id };
    expect(photoTimeAtPlace(store, ref, "2026-03-14T14:50:00-07:00", at)).toBe("2026-03-14T17:50-04:00");
    // Before takeoff, at the departure, it is already at the place's time.
    expect(photoTimeAtPlace(store, ref, "2026-03-14T08:20:00-07:00", at)).toBe("2026-03-14T08:20:00-07:00");
  });

  it("gives a photo with its record the time at the record's airport: another day, or daylight saving time not set", () => {
    const store = newStore();
    const s = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "LHR" }).row;
    const at = { table: "sightings" as const, id: s.id };
    expect(photoTimeAtPlace(store, ref, "2026-03-15T06:10:00+08:00", at)).toBe("2026-03-14T22:10+00:00");
    // Summer time on the camera in March, before London's starts: the same day, an hour off.
    expect(photoTimeAtPlace(store, ref, "2026-03-14T23:10:00+01:00", at)).toBe("2026-03-14T22:10+00:00");
    // Already at the place's offset, or on another day there than the record's: as the camera has it.
    expect(photoTimeAtPlace(store, ref, "2026-03-14T22:10:00+00:00", at)).toBe("2026-03-14T22:10:00+00:00");
    expect(photoTimeAtPlace(store, ref, "2026-03-16T10:00:00+08:00", at)).toBe("2026-03-16T10:00:00+08:00");
    // Boston on summer time from 8 March: a camera still on standard time is an hour behind.
    const b = saveSighting(store, ref, { seenOn: "2026-03-28", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
    expect(photoTimeAtPlace(store, ref, "2026-03-28T13:05:00-05:00", { table: "sightings", id: b.id })).toBe("2026-03-28T14:05-04:00");
  });
});

describe("a typed registration corrected from a photo", () => {
  const ref = new RefIndex(refTables);
  const day = "2026-03-14";
  const n = { registration: "N995DL", date: day, airport: "BOS", operator: "DAL", typeCode: "A321", model: null };
  const photo = (file: string, extra: Partial<InboxPhoto> = {}): InboxPhoto => ({ file: file.repeat(32), width: 6000, height: 4000, bytes: 1, takenAt: `${day}T09:26:53-04:00`, source: `${file}.jpg`, preview: null, reading: null, match: null, sure: false, proposal: n, ...extra });

  it("takes two registrations one keystroke apart: one character changed, added or left out, or two side by side swapped", () => {
    expect(registrationsClose("N529QS", "N429QS")).toBe(true);
    expect(registrationsClose("N955AN", "N995AN")).toBe(true);
    expect(registrationsClose("N3195J", "N3159J")).toBe(true);
    expect(registrationsClose("N3195J", "N31955J")).toBe(true);
    expect(registrationsClose("G-ABCD", "GABCD")).toBe(false);
    expect(registrationsClose("N529QS", "N428QS")).toBe(false);
    expect(registrationsClose("N3195J", "N5193J")).toBe(false);
  });

  it("offers a sighting of that day and place typed one keystroke off, with no photo, in place of a new sighting", () => {
    const store = newStore();
    const add = (registrationRaw: string, airportRaw = "BOS") => saveSighting(store, ref, { seenOn: day, registrationRaw, airportRaw, typeCodeRaw: "B738" }).row;
    const typed = add("N955DL");
    const pictured = add("N995DK");
    addPhotos(store, [{ ownerTable: "sightings", ownerId: pictured.id, file: "f".repeat(32) }]);
    add("N995DJ", "JFK");
    const matched = add("N995DH");
    add("N995XX");
    const photos = [photo("a"), photo("b", { match: { table: "sightings", id: matched.id }, sure: true, proposal: null })];
    const fixes = photoFixes(store, ref, photos, photoProposals(photos));
    const k = fixKey(typed.id, n);
    expect([...fixes.keys()]).toEqual([k]);
    expect(fixes.get(k)).toEqual({ sightingId: typed.id, was: "N955DL", proposal: n });
    expect(firstPicks(photos[0]!, fixes)).toEqual([k]);
    expect(photoImportRows(photos[0]!, [k])).toEqual([expect.objectContaining({ file: "a".repeat(32), fix: k })]);
    // Two sightings one keystroke off: the new sighting is offered, and both corrections are listed.
    const other = add("N996DL");
    const two = photoFixes(store, ref, photos, photoProposals(photos));
    expect([...two.keys()].sort()).toEqual([k, fixKey(other.id, n)].sort());
    expect(firstPicks(photos[0]!, two)).toEqual(["new:N995DL|2026-03-14"]);
  });

  it("corrects the sighting as an edit would and puts the photos with it, and undo puts its registration back", () => {
    const store = newStore();
    const typed = saveSighting(store, ref, { seenOn: day, registrationRaw: "N955DL", airportRaw: "BOS", typeCodeRaw: "B738", modelRaw: "737-832" }).row;
    const photos = [photo("a"), photo("b")];
    const proposals = photoProposals(photos);
    const fixes = photoFixes(store, ref, photos, proposals);
    const k = fixKey(typed.id, n);
    // One photo with the correction, the next with the new sighting it stands in for: one sighting all the same.
    const rows = [...photoImportRows(photos[0]!, [k]), ...photoImportRows(photos[1]!, ["new:N995DL|2026-03-14"])];
    const r = importPhotos(store, ref, rows, { fileName: "photos-1.json", read: 2, newSightings: Object.fromEntries(proposals), fixes: Object.fromEntries(fixes) });
    expect([r.corrected, r.sightings, r.added.length]).toEqual([1, 0, 2]);
    expect(store.all("sightings")).toHaveLength(1);
    expect(store.get("sightings", typed.id)).toMatchObject({ registration: "N995DL", typeCode: "A321", model: null, operatorId: "op_dal" });
    expect(photosOf(store, "sightings", typed.id).map((p) => p.file[0])).toEqual(["a", "b"]);
    undoImport(store, ref, r.batchId);
    expect(store.get("sightings", typed.id)).toMatchObject({ registration: "N955DL", typeCode: "B738", model: "737-832", operatorId: null });
    expect(store.all("photos")).toHaveLength(0);
  });
});

describe("changes to photos in the log", () => {
  const ref = new RefIndex(refTables);
  const file = "a".repeat(32);
  const setUp = () => {
    const store = newStore();
    const a = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
    const b = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
    addPhotos(store, [
      { ownerTable: "sightings", ownerId: a.id, file, source: "DSC0001.jpg" },
      { ownerTable: "sightings", ownerId: a.id, file: "b".repeat(32), source: "DSC0002.jpg", takenAt: "2026-03-14T09:00:00-04:00" },
    ]);
    return { store, a, b };
  };

  it("reads only well-formed photo changes", () => {
    expect("changes" in readChanges([{ op: "photoAdd", file, table: "sightings", id: "01ABC" }])).toBe(true);
    expect(readChanges([{ op: "photoAdd", file: "../tables/flights", table: "sightings", id: "01ABC" }])).toMatchObject({ error: expect.stringContaining("file") });
    expect(readChanges([{ op: "photoRemove", file, table: "airframes", id: "01ABC" }])).toMatchObject({ error: expect.stringContaining("table") });
    expect(readChanges([{ op: "photoFirst", file, table: "sightings", id: "01ABC", extra: 1 }])).toMatchObject({ error: expect.any(String) });
  });

  it("gives a photo its time at the place on every row of it, shows it before and after, and undoes it", () => {
    const { store, b } = setUp();
    const two = "b".repeat(32);
    applyChanges(store, ref, [{ op: "photoAdd", file: two, table: "sightings", id: b.id }], () => true, { fileName: "photo-1.json", now: Date.UTC(2026, 2, 20, 10) });
    expect(readChanges([{ op: "photoTime", file: two, takenAt: "2026-03-14 10:00" }])).toMatchObject({ error: expect.any(String) });
    const change = { op: "photoTime" as const, file: two, takenAt: "2026-03-14T10:00-03:00" };
    const plan = planChanges(store, ref, [change]).changes[0]!;
    expect([plan.status, plan.title]).toEqual(["pending", expect.stringContaining("DSC0002.jpg")]);
    expect(plan.lines.map((l) => [l.label, l.before, l.after])).toEqual([["Taken", "09:00 Sat, 14 Mar 2026 · UTC−4", "10:00 Sat, 14 Mar 2026 · UTC−3"]]);
    const { batchId } = applyChanges(store, ref, [change], () => true, { fileName: "photo-2.json", now: Date.UTC(2026, 2, 20, 11) });
    expect(photoRecords(store, two).map((r) => r.takenAt)).toEqual(["2026-03-14T10:00-03:00", "2026-03-14T10:00-03:00"]);
    expect(planChanges(store, ref, [change]).changes[0]!.status).toBe("done");
    undoImport(store, ref, batchId);
    expect(photoRecords(store, two).map((r) => r.takenAt)).toEqual(["2026-03-14T09:00:00-04:00", "2026-03-14T09:00:00-04:00"]);
  });

  it("gives a photo its kind on every row of it, shows it before and after, and undoes it", () => {
    const { store, b } = setUp();
    const two = "b".repeat(32);
    applyChanges(store, ref, [{ op: "photoAdd", file: two, table: "sightings", id: b.id }], () => true, { fileName: "photo-1.json", now: Date.UTC(2026, 2, 20, 10) });
    expect(readChanges([{ op: "photoKind", file: two, kind: "hangar" }])).toMatchObject({ error: expect.any(String) });
    expect(readChanges([{ op: "photoKind", file: "../x", kind: "cockpit" }])).toMatchObject({ error: expect.any(String) });
    expect(readChanges([{ op: "photoKind", file: two, kind: "outside" }])).toEqual({ changes: [{ op: "photoKind", file: two, kind: "exterior" }] });
    const change = { op: "photoKind" as const, file: two, kind: "cockpit" as const };
    expect("changes" in readChanges([change])).toBe(true);
    const plan = planChanges(store, ref, [change]).changes[0]!;
    expect([plan.status, plan.action, plan.title]).toEqual(["pending", "Photo's kind", expect.stringContaining("DSC0002.jpg")]);
    expect(plan.lines.map((l) => [l.label, l.before, l.after])).toEqual([["Kind", "Exterior", "Cockpit"]]);
    const { batchId } = applyChanges(store, ref, [change], () => true, { fileName: "photo-2.json", now: Date.UTC(2026, 2, 20, 11) });
    expect(photoRecords(store, two).map((r) => r.kind)).toEqual(["cockpit", "cockpit"]);
    expect(planChanges(store, ref, [change]).changes[0]!.status).toBe("done");
    undoImport(store, ref, batchId);
    expect(photoRecords(store, two).map((r) => photoKind(r))).toEqual(["exterior", "exterior"]);
  });

  it("puts a photo with another record, shows the aircraft on it before and after, and undoes it", () => {
    const { store, a, b } = setUp();
    const add = { op: "photoAdd" as const, file, table: "sightings" as const, id: b.id };
    const plan = planChanges(store, ref, [add]).changes[0]!;
    expect(plan.status).toBe("pending");
    expect(plan.lines.map((l) => [l.label, l.before, l.after])).toEqual([
      ["Photo", "", "DSC0001.jpg"],
      ["Aircraft on the photo", "N123AB", "N123AB, N456CD"],
    ]);
    const { batchId } = applyChanges(store, ref, [add], () => true, { fileName: "photos-1.json" });
    expect(photosOf(store, "sightings", b.id).map((p) => p.file)).toEqual([file]);
    expect(planChanges(store, ref, [add]).changes[0]!.status).toBe("done");
    undoImport(store, ref, batchId);
    expect(photosOf(store, "sightings", b.id)).toHaveLength(0);
    expect(photosOf(store, "sightings", a.id)).toHaveLength(2);
  });

  it("takes a photo off a record and makes another first, each undone", () => {
    const { store, a } = setUp();
    expect(photosOf(store, "sightings", a.id).map((p) => p.source)).toEqual(["DSC0001.jpg", "DSC0002.jpg"]);
    const first = { op: "photoFirst" as const, file: "b".repeat(32), table: "sightings" as const, id: a.id };
    expect(planChanges(store, ref, [first]).changes[0]!.lines.map((l) => [l.before, l.after])).toEqual([["DSC0001.jpg", "DSC0002.jpg"]]);
    const one = applyChanges(store, ref, [first], () => true, { fileName: "photos-1.json", now: Date.parse("2026-03-15T10:00:00Z") });
    expect(photosOf(store, "sightings", a.id).map((p) => p.source)).toEqual(["DSC0002.jpg", "DSC0001.jpg"]);
    undoImport(store, ref, one.batchId);
    expect(photosOf(store, "sightings", a.id).map((p) => p.source)).toEqual(["DSC0001.jpg", "DSC0002.jpg"]);
    const remove = { op: "photoRemove" as const, file, table: "sightings" as const, id: a.id };
    const two = applyChanges(store, ref, [remove], () => true, { fileName: "photos-2.json", now: Date.parse("2026-03-15T11:00:00Z") });
    expect(photosOf(store, "sightings", a.id).map((p) => p.source)).toEqual(["DSC0002.jpg"]);
    expect(planChanges(store, ref, [remove]).changes[0]!.status).toBe("done");
    undoImport(store, ref, two.batchId);
    expect(photosOf(store, "sightings", a.id).map((p) => p.source)).toEqual(["DSC0001.jpg", "DSC0002.jpg"]);
  });

  it("says when a photo or its record is gone", () => {
    const { store, b } = setUp();
    expect(planChanges(store, ref, [{ op: "photoAdd", file: "c".repeat(32), table: "sightings", id: b.id }]).changes[0]!.status).toBe("missing");
    expect(planChanges(store, ref, [{ op: "photoFirst", file, table: "sightings", id: b.id }]).changes[0]!.status).toBe("missing");
    expect(planChanges(store, ref, [{ op: "photoAdd", file, table: "sightings", id: "01NOPE" }]).changes[0]!.status).toBe("missing");
  });
});

describe("the aircraft's photo", () => {
  const ref = new RefIndex(refTables);
  const [older, newer, other] = ["a".repeat(32), "b".repeat(32), "c".repeat(32)];
  const setUp = () => {
    const store = newStore();
    const seen = saveSighting(store, ref, { seenOn: "2025-03-14", registrationRaw: "N123AB", airportRaw: "BOS", specialLivery: "Pride" }).row;
    const again = saveSighting(store, ref, { seenOn: "2026-06-01", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
    const elsewhere = saveSighting(store, ref, { seenOn: "2026-06-01", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
    const flight = saveFlight(store, ref, { scheduledDate: "2025-03-20", flightNumber: "XY101", fromRaw: "BOS", toRaw: "JFK", registrationRaw: "N123AB" }).row;
    addPhotos(store, [
      { ownerTable: "sightings", ownerId: seen.id, file: older, source: "OLDER.jpg", takenAt: "2025-03-14T10:00-04:00" },
      { ownerTable: "sightings", ownerId: again.id, file: newer, source: "NEWER.jpg", takenAt: "2026-06-01T10:00-04:00" },
      { ownerTable: "sightings", ownerId: elsewhere.id, file: other, source: "OTHER.jpg", takenAt: "2026-06-01T11:00-04:00" },
    ]);
    const aircraft = store.get("sightings", seen.id)!.airframeId!;
    return { store, seen, again, flight: store.get("flights", flight.id)!, aircraft };
  };
  const files = (photos: { file: string }[]) => photos.map((p) => p.file);

  it("shows an aircraft's newest photo until one is chosen, then the one chosen, its photos staying newest first", () => {
    const { store, aircraft } = setUp();
    expect(files(aircraftPhotos(store, aircraft))).toEqual([newer, older]);
    expect(setPicture(store, "airframes", aircraft, older)).toBe(true);
    expect(files(aircraftPhotos(store, aircraft))).toEqual([newer, older]);
    expect(aircraftPicture(store, aircraft)?.file).toBe(older);
    // A photo of another aircraft is not one it can show.
    expect(setPicture(store, "airframes", aircraft, other)).toBe(false);
    expect(store.get("airframes", aircraft)!.picture).toBe(older);
    setPicture(store, "airframes", aircraft, null);
    expect(aircraftPicture(store, aircraft)?.file).toBe(newer);
  });

  it("shows a flight its aircraft's photo, or the one chosen for it, and its own first photo before its aircraft's", () => {
    const { store, flight, aircraft } = setUp();
    expect(pictureFor(store, "flights", flight.id, aircraft)?.file).toBe(newer);
    // The livery it flew in, kept for the flight when the aircraft's photo shows another.
    expect(setPicture(store, "flights", flight.id, older)).toBe(true);
    expect(pictureFor(store, "flights", flight.id, aircraft)?.file).toBe(older);
    expect(aircraftPicture(store, aircraft)?.file).toBe(newer);
    setPicture(store, "flights", flight.id, null);
    addPhotos(store, [{ ownerTable: "flights", ownerId: flight.id, file: "d".repeat(32), source: "GATE.jpg", takenAt: "2025-03-20T08:00-04:00" }]);
    expect(pictureFor(store, "flights", flight.id, aircraft)?.file).toBe("d".repeat(32));
  });

  it("shows only an exterior photo as a picture, and passes over a choice that became a cockpit", () => {
    const { store, flight, seen, aircraft } = setUp();
    // The newest is of the cockpit: the aircraft shows its newest exterior one, and a flight's own cabin photo is not its picture.
    addPhotos(store, [{ ownerTable: "flights", ownerId: flight.id, file: "d".repeat(32), takenAt: "2025-03-20T08:00-04:00", kind: "cabin" }]);
    expect(setPhotoKind(store, newer, "cockpit")).toBe(true);
    expect(setPhotoKind(store, newer, "cockpit")).toBe(false);
    expect(aircraftPicture(store, aircraft)?.file).toBe(older);
    expect(pictureFor(store, "flights", flight.id, aircraft)?.file).toBe(older);
    expect(files(pictureChoices(store, "airframes", aircraft))).toEqual([older]);
    expect(setPicture(store, "airframes", aircraft, newer)).toBe(false);
    // Chosen while exterior, then said to be a detail: passed over, and kept for when it is exterior again.
    addPhotos(store, [{ ownerTable: "sightings", ownerId: seen.id, file: "e".repeat(32), takenAt: "2025-03-14T10:05-04:00" }]);
    setPicture(store, "airframes", aircraft, "e".repeat(32));
    setPhotoKind(store, "e".repeat(32), "detail");
    expect(aircraftPicture(store, aircraft)?.file).toBe(older);
    expect(store.get("airframes", aircraft)!.picture).toBe("e".repeat(32));
    setPhotoKind(store, "e".repeat(32), "exterior");
    expect(aircraftPicture(store, aircraft)?.file).toBe("e".repeat(32));
  });

  it("goes back to the newest when the photo chosen is taken off the aircraft's records", () => {
    const { store, seen, aircraft } = setUp();
    setPicture(store, "airframes", aircraft, older);
    removePhotoFrom(store, older, { table: "sightings", id: seen.id });
    expect(aircraftPicture(store, aircraft)?.file).toBe(newer);
  });

  it("keeps the photo chosen when its aircraft is merged into another without one", () => {
    const { store, aircraft } = setUp();
    const into = saveSighting(store, ref, { seenOn: "2026-07-01", registrationRaw: "N999ZZ", airportRaw: "BOS" }).row.airframeId!;
    setPicture(store, "airframes", aircraft, older);
    mergeAirframes(store, ref, into, aircraft);
    expect(store.get("airframes", into)!.picture).toBe(older);
    expect(aircraftPicture(store, into)?.file).toBe(older);
  });

  it("makes the photo a review chose its aircraft's picture with the import, a new one or one in the log, and undo puts back the one before", () => {
    const { store, again, aircraft } = setUp();
    const fresh = "e".repeat(32);
    const one = importPhotos(store, ref, [{ ownerTable: "sightings", ownerId: again.id, file: fresh, source: "FRESH.jpg", takenAt: "2026-06-01T10:05-04:00" }], { fileName: "photos-1.json", read: 1, pictures: [{ registration: "n123ab", file: fresh }] });
    expect([one.pictures, aircraftPicture(store, aircraft)?.file]).toEqual([1, fresh]);
    undoImport(store, ref, one.batchId);
    expect(store.get("airframes", aircraft)!.picture ?? null).toBe(null);
    // Kept as it is: the photo in the log the aircraft shows now, though a newer one comes.
    const two = importPhotos(store, ref, [{ ownerTable: "sightings", ownerId: again.id, file: fresh, source: "FRESH.jpg", takenAt: "2026-06-01T10:05-04:00" }], { fileName: "photos-2.json", read: 1, pictures: [{ registration: "N123AB", file: newer }] });
    expect([two.pictures, aircraftPicture(store, aircraft)?.file]).toEqual([1, newer]);
    // A sighting the import makes, of an aircraft new to the log: its aircraft gets the picture too.
    const three = importPhotos(store, ref, [{ newSighting: "n1", file: "f".repeat(32) }], { fileName: "photos-3.json", read: 1, newSightings: { n1: { registration: "N777QQ", date: "2026-06-02", airport: "BOS", operator: null, typeCode: null, model: null } }, pictures: [{ registration: "N777QQ", file: "f".repeat(32) }] });
    const made = store.all("sightings").find((x) => x.registration === "N777QQ")!;
    expect([three.pictures, store.get("airframes", made.airframeId!)!.picture]).toEqual([1, "f".repeat(32)]);
    expect(pickAirframe(store, "new:N123AB|2026-06-09", new Map([["new:N123AB|2026-06-09", { registration: "N123AB", date: "2026-06-09", airport: null, operator: null, typeCode: null, model: null }]]))).toBe(aircraft);
  });

  it("reads, shows, applies and undoes a change of the photo shown, and says when the photo is not the aircraft's", () => {
    const { store, flight, aircraft } = setUp();
    expect("changes" in readChanges([{ op: "picture", table: "airframes", id: aircraft, file: older }, { op: "picture", table: "flights", id: flight.id, file: null }])).toBe(true);
    expect(readChanges([{ op: "picture", table: "sightings", id: aircraft, file: older }])).toMatchObject({ error: expect.stringContaining("table") });
    expect(readChanges([{ op: "picture", table: "airframes", id: aircraft, file: "../x" }])).toMatchObject({ error: expect.any(String) });
    const choose = { op: "picture" as const, table: "airframes" as const, id: aircraft, file: older };
    const plan = planChanges(store, ref, [choose]).changes[0]!;
    expect([plan.status, plan.action, plan.title]).toEqual(["pending", "Photo shown", expect.stringContaining("N123AB")]);
    expect(plan.lines.map((l) => [l.label, l.before, l.after])).toEqual([["Photo", "NEWER.jpg, 1 Jun 2026", "OLDER.jpg, 14 Mar 2025"]]);
    const { batchId } = applyChanges(store, ref, [choose], () => true, { fileName: "picture-1.json", now: Date.UTC(2026, 6, 1) });
    expect(aircraftPicture(store, aircraft)?.file).toBe(older);
    expect(planChanges(store, ref, [choose]).changes[0]!.status).toBe("done");
    undoImport(store, ref, batchId);
    expect(store.get("airframes", aircraft)!.picture ?? null).toBe(null);

    const forFlight = { op: "picture" as const, table: "flights" as const, id: flight.id, file: older };
    applyChanges(store, ref, [forFlight], () => true, { fileName: "picture-2.json" });
    const back = planChanges(store, ref, [{ ...forFlight, file: null }]).changes[0]!;
    expect(back.lines.map((l) => [l.before, l.after])).toEqual([["OLDER.jpg, 14 Mar 2025", "NEWER.jpg, 1 Jun 2026, the aircraft's photo"]]);
    expect(planChanges(store, ref, [{ ...choose, file: other }]).changes[0]!.status).toBe("missing");
  });
});

describe("photos' files nothing uses", () => {
  const DAY = 86_400_000;
  const now = Date.parse("2026-06-30T12:00:00Z");
  const name = (c: string) => c.repeat(32);
  /** A photo's three files, written `days` ago, 1,000 bytes each. */
  const filesOf = (photo: string, days: number | undefined) => photoFileNames(photo).map((n) => ({ name: n, size: 1000, ...(days !== undefined && { modified: now - days * DAY }) }));

  it("finds a photo no record, picture or waiting file names, once its files are a week old", () => {
    let at = now - 40 * DAY;
    const store = new Store({ deviceId: "dev_a", now: () => at });
    const s = store.insert("sightings", { registration: "G-ABCD", seenOn: "2026-05-01" });
    const photo = (file: string) => store.insert("photos", { ownerTable: "sightings", ownerId: s.id, file });
    photo(name("1"));
    // Taken off its record 40 days ago, and 5 days ago.
    store.remove("photos", photo(name("2")).id);
    const recent = photo(name("3"));
    at = now - 5 * DAY;
    store.remove("photos", recent.id);
    store.insert("airframes", { identityKey: "reg:G-ABCD", picture: name("4") });

    const files = [
      ...filesOf(name("1"), 30),
      ...filesOf(name("2"), 30),
      ...filesOf(name("3"), 30),
      ...filesOf(name("4"), 30),
      ...filesOf(name("5"), 30),
      ...filesOf(name("6"), 30),
      ...filesOf(name("7"), 2),
      ...filesOf(name("8"), undefined),
      { name: ".DS_Store", modified: now - 30 * DAY, size: 10 },
    ];
    // A photos file waiting in the inbox names the sixth.
    const waiting = photosNamedIn([JSON.stringify({ photos: [{ file: name("6") }] })]);
    expect(unusedPhotos(store, files, waiting, now)).toEqual([
      { photo: name("2"), files: photoFileNames(name("2")).sort(), bytes: 3000 },
      { photo: name("5"), files: photoFileNames(name("5")).sort(), bytes: 3000 },
    ]);
  });
});
