import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { photoName, readPhotosFile, RefIndex, saveFlight, saveSighting, Store } from "@touchdown/core";
import { JsonTablesBackend, MemorySyncState, SyncEngine } from "@touchdown/storage";
import { loadRefTables } from "@touchdown/refdata";
import { NodeFolder } from "../src/folder.ts";

// The command line keeps its files in data/private/; here, in a folder of the test's own, with the log in another
// folder chosen as the storage, as `./touchdown storage folder PATH` does.
const dir = mkdtempSync(join(tmpdir(), "touchdown-phototime-"));
const LOG = join(dir, "Touchdown");
process.env.TOUCHDOWN_PRIVATE_DIR = join(dir, "private");
const { saveSendPhotos, saveStorage } = await import("../src/settings.ts");
const { photosCommand } = await import("../src/photos.ts");
const { reviewCommand } = await import("../src/review.ts");

// The agent, as the run sees it: it reads N123AB on every photo, sure, and says which day's records it was shown.
const asked = vi.hoisted(() => [] as string[]);
vi.mock("../src/agents.ts", async (actual) => ({
  ...(await actual<typeof import("../src/agents.ts")>()),
  findAgent: () => ({ checker: "claude", name: "Claude Code", command: "claude", version: "0", restricted: true, disableSlashCommands: true, disable: [], images: true }),
  runAgentOnPhotos: async (_agent: unknown, _prompt: string, payload: string) => {
    const p = JSON.parse(payload) as { day: string; photos: { n: number }[] };
    asked.push(`${p.day}: ${p.photos.length}`);
    return { answer: { photos: p.photos.map(({ n }) => ({ n, aircraft: true, kind: "outside", registration: "N123AB", how: "read", sure: true, airline: null, type: null, note: "Read on the tail.", box: null, others: [] })) } };
  },
}));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Every registration and date here is made up.
let backend: JsonTablesBackend;
let sightingId = "";
let otherId = "";
let flightId = "";

beforeAll(async () => {
  mkdirSync(LOG, { recursive: true });
  const store = new Store({ deviceId: "dev_web" });
  backend = new JsonTablesBackend(new NodeFolder(LOG), "dev_web");
  await backend.open();
  const engine = new SyncEngine(store, backend, new MemorySyncState());
  await engine.start();
  await engine.sync();
  sightingId = saveSighting(store, new RefIndex(loadRefTables()), { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row.id;
  otherId = saveSighting(store, new RefIndex(loadRefTables()), { seenOn: "2026-03-14", registrationRaw: "N456CD", airportRaw: "BOS" }).row.id;
  flightId = saveFlight(store, new RefIndex(loadRefTables()), { scheduledDate: "2026-03-20", flightNumber: "XY101", fromRaw: "SEA", toRaw: "BOS", registrationRaw: "N777XY", typeCodeRaw: "B752", takeoffAt: "2026-03-20T09:00-07:00", landingAt: "2026-03-20T17:20-04:00" }).row.id;
  await engine.sync();
  saveStorage({ kind: "folder", path: LOG });
});

/** A small JPEG whose Exif says when it was taken, by the camera's clock and zone. */
async function photo(name: string, original: string, offset: string, colour: string): Promise<string> {
  // The TIFF block, little-endian: IFD0 pointing to the Exif IFD, which holds the time and its offset.
  const tiff = new Uint8Array(83);
  const v = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49, 0x2a, 0x00]);
  v.setUint32(4, 8, true);
  v.setUint16(8, 1, true);
  v.setUint16(10, 0x8769, true), v.setUint16(12, 4, true), v.setUint32(14, 1, true), v.setUint32(18, 26, true);
  v.setUint16(26, 2, true);
  v.setUint16(28, 0x9003, true), v.setUint16(30, 2, true), v.setUint32(32, 20, true), v.setUint32(36, 56, true);
  v.setUint16(40, 0x9011, true), v.setUint16(42, 2, true), v.setUint32(44, 7, true), v.setUint32(48, 76, true);
  tiff.set(new TextEncoder().encode(`${original}\0`), 56);
  tiff.set(new TextEncoder().encode(`${offset}\0`), 76);
  const app1 = new Uint8Array(4 + 6 + tiff.length);
  app1.set([0xff, 0xe1, (app1.length - 2) >> 8, (app1.length - 2) & 255]);
  app1.set(new TextEncoder().encode("Exif\0\0"), 4);
  app1.set(tiff, 10);
  const jpeg = new Uint8Array(await sharp({ create: { width: 64, height: 48, channels: 3, background: colour } }).jpeg().toBuffer());
  const out = new Uint8Array(jpeg.length + app1.length);
  out.set(jpeg.subarray(0, 2));
  out.set(app1, 2);
  out.set(jpeg.subarray(2), 2 + app1.length);
  const path = join(dir, name);
  writeFileSync(path, out);
  return path;
}

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

async function run(args: string[], command: (args: string[]) => Promise<void> = photosCommand) {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Exit(code);
  }) as never);
  let code = 0;
  try {
    await command(args);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    code = e.code;
  }
  vi.restoreAllMocks();
  return { text: out.join("\n"), code };
}

/** The photos files waiting in the storage's inbox. */
async function inbox() {
  return (await inboxByName()).map(([, f]) => f);
}

async function inboxByName() {
  const names = (await backend.listFiles("inbox")).map((f) => f.name).filter((n) => n.startsWith("photos-")).sort();
  return Promise.all(names.map(async (n) => [n, readPhotosFile(JSON.parse(new TextDecoder().decode((await backend.readFile("inbox", n))!)))] as const));
}

/** The names of the photos files holding the photo of this export. */
async function filesWith(source: string) {
  return (await inboxByName()).filter(([, f]) => !("error" in f) && f.photos.some((p) => p.source === source)).map(([n]) => n);
}

describe("photos from a camera left on another time zone", () => {
  it("dates a photo given its record at the record's airport, on its day", async () => {
    // 08:30 on the 15th on China time is 20:30 on the 14th at Boston.
    const path = await photo("DSC0001.jpg", "2026:03:15 08:30:00", "+08:00", "#88aacc");
    const r = await run([path, "--to", sightingId]);
    expect(r.code).toBe(0);
    expect(r.text).toContain("1 photo was dated by a camera on another time zone");
    const mine = (await inbox()).flatMap((f) => ("error" in f ? [] : f.photos)).find((p) => p.source === "DSC0001.jpg");
    expect(mine).toMatchObject({ takenAt: "2026-03-14T20:30-04:00", match: { table: "sightings", id: sightingId } });
  });

  it("finds the records of the day at their airport when no record has the camera's day", async () => {
    const path = await photo("DSC0002.jpg", "2026:03:15 09:10:00", "+08:00", "#cc8844");
    const r = await run([path, "--agent", "none"]);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/2026-03-14: 1 photo, 2 records/);
    const mine = (await inbox()).flatMap((f) => ("error" in f ? [] : f.photos)).find((p) => p.source === "DSC0002.jpg");
    expect(mine?.takenAt).toBe("2026-03-14T21:10-04:00");
  });
});

describe("what the agent read", () => {
  it("reads a photo again when the agent was shown another day's records, and keeps a reading of its own day", async () => {
    const stale = await photo("DSC0003.jpg", "2026:03:15 09:40:00", "+08:00", "#44aa88");
    const kept = await photo("DSC0004.jpg", "2026:03:14 21:45:00", "-04:00", "#aa4488");
    const name = async (path: string) => photoName(new Uint8Array(readFileSync(path)));
    // Readings made before kinds, of the aircraft seen whole: they stand as of the outside.
    const reading = { aircraft: true, view: "whole", registration: "N123AB", how: "read", airline: null, type: null, others: [] };
    // DSC0003 was read before its time was given at its place, with the records of the camera's day (the 15th), which lack N123AB.
    mkdirSync(join(dir, "private", "cache"), { recursive: true });
    const cache = join(dir, "private", "cache", "photo-readings.json");
    writeFileSync(cache, JSON.stringify({
      [`3:claude:${await name(stale)}`]: { ...reading, sure: false, note: "It is not among the recorded aircraft." },
      [`3:claude:${await name(kept)}`]: { ...reading, sure: true, note: "Kept.", day: "2026-03-14" },
    }));
    saveSendPhotos(true);
    asked.length = 0;
    const r = await run([stale, kept, "--agent", "claude", "--yes"]);
    expect(r.code).toBe(0);
    expect(asked).toEqual(["2026-03-14: 1"]);
    expect(r.text).toContain("1 of them was read before with another day's records and is read again.");
    const photos = (await inbox()).flatMap((f) => ("error" in f ? [] : f.photos));
    expect(photos.find((p) => p.source === "DSC0003.jpg")).toMatchObject({ sure: true, match: { id: sightingId }, reading: { note: "Read on the tail." } });
    expect(photos.find((p) => p.source === "DSC0004.jpg")).toMatchObject({ sure: true, reading: { note: "Kept." } });
    expect(photos.find((p) => p.source === "DSC0004.jpg")?.reading).not.toHaveProperty("day");
    expect(JSON.parse(readFileSync(cache, "utf8"))[`4:claude:${await name(stale)}`]).toMatchObject({ day: "2026-03-14", note: "Read on the tail.", kind: "outside" });
  });
});

describe("the photos files that wait", () => {
  it("takes a run's photos out of an earlier photos file, and removes one left with none", async () => {
    const a = await photo("DSC0005.jpg", "2026:03:14 10:00:00", "-04:00", "#2266aa");
    const b = await photo("DSC0006.jpg", "2026:03:14 10:05:00", "-04:00", "#aa6622");
    expect((await run([a, b, "--to", sightingId])).code).toBe(0);
    const [first] = await filesWith("DSC0005.jpg");
    expect(await filesWith("DSC0006.jpg")).toEqual([first]);
    const again = await run([a, "--to", sightingId]);
    expect(again.text).toContain(`1 photo also waiting in ${first} is taken out of it, so each photo waits in one file.`);
    const [second] = await filesWith("DSC0005.jpg");
    expect(second).not.toBe(first);
    expect(await filesWith("DSC0006.jpg")).toEqual([first]);
    const last = await run([b, "--to", sightingId]);
    expect(last.text).toContain(`${first} held no other photos and is removed from the inbox.`);
    expect((await backend.listFiles("inbox")).map((f) => f.name)).not.toContain(first);
    expect(await filesWith("DSC0005.jpg")).toEqual([second]);
    expect(await filesWith("DSC0006.jpg")).toHaveLength(1);
  });
});

describe("photos taken on board", () => {
  it("puts cockpit photos with the flight the user was on then, by their time, with the kind given", async () => {
    // At the gate after landing, the camera still on the departure's time.
    const path = await photo("DSC0008.jpg", "2026:03:20 14:45:00", "-07:00", "#226644");
    const r = await run([path, "--kind", "cockpit", "--agent", "none"]);
    expect(r.code).toBe(0);
    const mine = (await inbox()).flatMap((f) => ("error" in f ? [] : f.photos)).find((p) => p.source === "DSC0008.jpg");
    expect(mine).toMatchObject({ kind: "cockpit", match: { table: "flights", id: flightId }, sure: false, takenAt: "2026-03-20T17:45-04:00" });
    expect((await run([path, "--kind", "hangar"])).text).toContain("--kind takes what the photos show: outside, cockpit, cabin, window, detail.");
  });

  it("imports a photo with the kind the review gives it", async () => {
    const [name] = await filesWith("DSC0008.jpg");
    expect((await run([name!, "--yes", "--json", "--kind", "DSC0008.jpg=hangar"], reviewCommand)).text).toContain("--kind takes a photo and what it shows");
    const r = await run([name!, "--yes", "--json", "--kind", "DSC0008.jpg=cabin"], reviewCommand);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.text)).toMatchObject({ ok: true, imported: { photos: 1 }, photos: [{ source: "DSC0008.jpg", kind: "cabin", state: "placed" }] });
  });
});

describe("photos given their records", () => {
  it("puts a photo with each record given, the first its subject's and the others the other aircraft on it", async () => {
    const path = await photo("DSC0007.jpg", "2026:03:14 11:00:00", "-04:00", "#66aa22");
    const r = await run([path, "--to", sightingId, "--to", otherId, "--to", sightingId]);
    expect(r.code).toBe(0);
    expect(r.text).toContain("1 photo for N123AB at BOS on 14 Mar 2026, N456CD at BOS on 14 Mar 2026, with no agent.");
    const mine = (await inbox()).flatMap((f) => ("error" in f ? [] : f.photos)).find((p) => p.source === "DSC0007.jpg");
    expect(mine).toMatchObject({ sure: true, match: { table: "sightings", id: sightingId }, also: [{ registration: "N456CD", match: { table: "sightings", id: otherId }, sure: true }] });
  });
});

describe("each aircraft's photo", () => {
  it("keeps the photo named with --picture in the photos file as its aircraft's, and refuses a photo not in the run", async () => {
    const a = await photo("DSC0010.jpg", "2026:03:14 12:00:00", "-04:00", "#123456");
    const b = await photo("DSC0011.jpg", "2026:03:14 12:01:00", "-04:00", "#654321");
    const bad = await run([a, "--to", sightingId, "--picture", "NOPE.jpg"]);
    expect(bad.code).toBe(2);
    expect(bad.text).toContain("NOPE.jpg is not among these photos");
    const r = await run([a, b, "--to", sightingId, "--picture", "DSC0011.jpg"]);
    expect(r.code).toBe(0);
    expect(r.text).toContain("The photo chosen for 1 aircraft goes with the file, made with its import.");
    const [name] = await filesWith("DSC0011.jpg");
    const f = (await inboxByName()).find(([n]) => n === name)![1];
    expect(f).toMatchObject({ pictures: [{ registration: "N123AB", file: await photoName(new Uint8Array(readFileSync(b))) }] });
  });
});
