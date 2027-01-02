import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addPhotos, photoFileNames, readInbox, RefIndex, saveFlight, saveSighting, Store } from "@touchdown/core";
import { JsonTablesBackend, MemorySyncState, SyncEngine } from "@touchdown/storage";
import { loadRefTables } from "@touchdown/refdata";
import { NodeFolder } from "../src/folder.ts";

// The command line keeps its files in data/private/; here, in a folder of the test's own, with the log in another
// folder chosen as the storage, as `./touchdown storage folder PATH` does.
const dir = mkdtempSync(join(tmpdir(), "touchdown-photocmd-"));
const LOG = join(dir, "Touchdown");
process.env.TOUCHDOWN_PRIVATE_DIR = join(dir, "private");
const { saveStorage } = await import("../src/settings.ts");
const { photoCommand } = await import("../src/photoCommands.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Every registration, flight and date here is made up. The photos are rows only: these commands read no file.
const [older, newer, other] = ["a", "b", "c"].map((c) => c.repeat(32)) as [string, string, string];
let backend: JsonTablesBackend;
beforeAll(async () => {
  mkdirSync(LOG, { recursive: true });
  const ref = new RefIndex(loadRefTables());
  const store = new Store({ deviceId: "dev_web" });
  backend = new JsonTablesBackend(new NodeFolder(LOG), "dev_web");
  await backend.open();
  const engine = new SyncEngine(store, backend, new MemorySyncState());
  await engine.start();
  await engine.sync();
  const seen = saveSighting(store, ref, { seenOn: "2025-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
  const again = saveSighting(store, ref, { seenOn: "2026-06-01", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
  const elsewhere = saveSighting(store, ref, { seenOn: "2026-06-01", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
  saveFlight(store, ref, { scheduledDate: "2025-03-20", flightNumber: "XY101", fromRaw: "BOS", toRaw: "JFK", registrationRaw: "N123AB" });
  addPhotos(store, [
    { ownerTable: "sightings", ownerId: seen.id, file: older, source: "OLDER.jpg", takenAt: "2025-03-14T10:00-04:00" },
    { ownerTable: "sightings", ownerId: again.id, file: newer, source: "NEWER.jpg", takenAt: "2026-06-01T10:00-04:00" },
    { ownerTable: "sightings", ownerId: elsewhere.id, file: other, source: "OTHER.jpg", takenAt: "2026-06-01T11:00-04:00" },
  ]);
  await engine.sync();
  saveStorage({ kind: "folder", path: LOG });
});

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}
async function run(command: "list" | "picture" | "kind" | "unused", args: string[]) {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Exit(code);
  }) as never);
  let code = 0;
  try {
    await photoCommand(command, args);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    code = e.code;
  }
  vi.restoreAllMocks();
  const text = out.join("\n");
  return { text, code, json: () => JSON.parse(text.slice(text.indexOf("{"))) };
}
afterEach(() => vi.restoreAllMocks());

/** The changes of an inbox file the command wrote. */
async function changesIn(name: string) {
  const r = readInbox(JSON.parse(new TextDecoder().decode((await backend.readFile("inbox", name))!)), name, new RefIndex(loadRefTables()));
  if ("error" in r) throw new Error(r.error);
  return r.changes;
}

describe("the photo an aircraft or a flight shows, from the command line", () => {
  it("names the photo an aircraft shows, its newest until one is chosen, and the one a flight shows, its aircraft's", async () => {
    expect((await run("list", ["N123AB", "--json"])).json()).toMatchObject({ photos: [{ source: "NEWER.jpg" }, { source: "OLDER.jpg" }], picture: { file: newer, why: "newest" } });
    expect((await run("list", ["XY101@2025-03-20"])).text).toContain("Shown: NEWER.jpg (the aircraft's photo)");
  });

  it("writes the choice of an aircraft's photo, of a flight's, and going back, as changes for a review", async () => {
    const aircraft = await run("picture", ["OLDER.jpg", "--json"]);
    expect(aircraft.code).toBe(0);
    expect(await changesIn(aircraft.json().written.file)).toEqual([{ op: "picture", table: "airframes", id: expect.any(String), file: older }]);
    const flight = await run("picture", ["OLDER.jpg", "XY101@2025-03-20", "--json"]);
    expect(await changesIn(flight.json().written.file)).toEqual([{ op: "picture", table: "flights", id: expect.any(String), file: older }]);
    // Nothing to go back to: the flight shows its aircraft's photo already.
    expect((await run("picture", ["--clear", "XY101@2025-03-20", "--json"])).json()).toMatchObject({ ok: true });
  });

  it("writes what photos show as changes for a review, leaving out one of that kind already", async () => {
    const r = await run("kind", ["cockpit", "OLDER.jpg", "NEWER.jpg", "--json"]);
    expect(r.code).toBe(0);
    expect(await changesIn(r.json().written.file)).toEqual([{ op: "photoKind", file: older, kind: "cockpit" }, { op: "photoKind", file: newer, kind: "cockpit" }]);
    expect((await run("kind", ["exterior", "OLDER.jpg", "--json"])).json()).toMatchObject({ ok: true, changes: 0 });
    expect((await run("kind", ["hangar", "OLDER.jpg"])).text).toContain("hangar is not a kind of photo. The kinds are exterior, cockpit, cabin, window, detail.");
  });

  it("refuses a photo of another aircraft", async () => {
    const r = await run("picture", ["OTHER.jpg", "N123AB"]);
    expect([r.code, r.text]).toEqual([2, expect.stringContaining("OTHER.jpg is not one of that aircraft's photos")]);
  });
});

describe("every photo in the log, from the command line", () => {
  it("lists every photo newest first, narrowed by kind, year and search, as the Photos page does", async () => {
    const all = (await run("list", ["--json"])).json() as { photos: { source: string; kind: string }[]; count: number };
    expect(all.photos.map((p) => [p.source, p.kind])).toEqual([["OTHER.jpg", "exterior"], ["NEWER.jpg", "exterior"], ["OLDER.jpg", "exterior"]]);
    expect(((await run("list", ["--year", "2025", "--json"])).json() as { photos: { source: string }[] }).photos.map((p) => p.source)).toEqual(["OLDER.jpg"]);
    expect(((await run("list", ["--search", "n456", "--json"])).json() as { photos: { source: string }[] }).photos.map((p) => p.source)).toEqual(["OTHER.jpg"]);
    expect(((await run("list", ["--kind", "cockpit", "--json"])).json() as { count: number }).count).toBe(0);
    expect((await run("list", ["--kind", "hangar"])).text).toContain("--kind takes what the photos show");
    expect((await run("list", ["N123AB", "--year", "2025"])).text).toContain("--year and --search list every photo");
    expect((await run("list", ["--year", "26"])).text).toContain("--year takes a year");
    expect((await run("list", ["--year", "2025"])).text).toContain("Your photos: 1 photo of 3");
  });
});

describe("photos' files nothing uses", () => {
  it("lists the files no photo, picture or waiting file names once they are a week old, and removes them when asked", async () => {
    const [unused, recent, waiting] = ["d", "e", "f"].map((c) => c.repeat(32)) as [string, string, string];
    const photos = join(LOG, "photos");
    mkdirSync(photos, { recursive: true });
    const put = (photo: string, daysAgo: number) => {
      for (const name of photoFileNames(photo)) {
        writeFileSync(join(photos, name), "jpeg");
        const at = (Date.now() - daysAgo * 86_400_000) / 1000;
        utimesSync(join(photos, name), at, at);
      }
    };
    put(older, 30);
    put(unused, 30);
    put(recent, 1);
    put(waiting, 30);
    await backend.writeFile("inbox", "photos-2026-06-02-090000.json", new TextEncoder().encode(JSON.stringify({ photos: [{ file: waiting }] })));

    const listed = await run("unused", ["--json"]);
    expect(listed.json()).toEqual({ unused: [{ photo: unused, files: photoFileNames(unused).sort(), bytes: 12 }], bytes: 12, removed: false });
    expect(photoFileNames(unused).every((n) => existsSync(join(photos, n)))).toBe(true);

    expect((await run("unused", ["--remove", "--json"])).code).not.toBe(0);
    const removed = await run("unused", ["--remove", "--yes", "--json"]);
    expect(removed.json()).toMatchObject({ removed: true, bytes: 12 });
    expect(photoFileNames(unused).some((n) => existsSync(join(photos, n)))).toBe(false);
    for (const kept of [older, recent, waiting]) expect(photoFileNames(kept).every((n) => existsSync(join(photos, n)))).toBe(true);
    await backend.removeFile("inbox", "photos-2026-06-02-090000.json");
  });
});
