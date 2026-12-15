import { describe, expect, it } from "vitest";
import { commitImport, matchCandidates, photoFileNames, PHOTOS_SCHEMA, readInbox, RefIndex, Store, type InboxFile } from "@touchdown/core";
import { refTables } from "../../../../packages/core/test/fixtures.ts";
import type { AppData } from "./app.ts";
import { discardSession, markImported, refreshInbox, waitingNow } from "./inbox.ts";
import type { StorageInbox, StoragePhotos } from "./sync.ts";

// Every flight, registration and date here is made up.
const encoder = new TextEncoder();
const file = (sightings: string[], flights: string[] = []): InboxFile => ({
  schema: "touchdown-inbox",
  version: 2,
  createdAt: "2026-10-24T10:00Z",
  checker: null,
  sightings: sightings.map((registration) => ({ values: { registration, date: "2026-10-20", airport: "EGLL" }, sources: {}, open: [], missing: [], aircraft: null })),
  flights: flights.map((flightNumber) => ({ values: { flightNumber, date: "2026-10-18", from: "EGLL", to: "KJFK" }, open: [] })),
});

/** A photos file from `touchdown photos`, of photos with made-up names. */
const photosFile = (names: string[]) => ({
  schema: PHOTOS_SCHEMA,
  version: 2,
  createdAt: "2026-10-24T10:00:00Z",
  checker: null,
  photos: names.map((file, i) => ({ file, width: 6000, height: 4000, bytes: 5_000_000, takenAt: "2026-10-20T09:00:00+01:00", source: `DSC000${i}.jpg`, preview: null, match: null, sure: false, reading: null })),
});

/** The storage's inbox and photos, in memory, and the app around it. */
function setUp() {
  const files = new Map<string, Uint8Array>();
  const kept = new Map<string, Uint8Array>();
  const photoFiles = new Set<string>();
  /** What a sync brings: another device's edits. */
  const synced: (() => void)[] = [];
  /** Called after each read of a file, as another program may save it just then. */
  let afterRead: (name: string) => void = () => {};
  const inbox: StorageInbox = {
    list: async () => [...files.keys()],
    read: async (name) => {
      const data = files.get(name) ?? null;
      afterRead(name);
      return data;
    },
    imported: async (name, batchId, data) => {
      kept.set(`imports/${batchId}/${name}`, data);
      files.delete(name);
    },
    remove: async (name) => void files.delete(name),
    write: async (name, data) => void files.set(name, data),
  };
  const photos: StoragePhotos = {
    list: async () => [...photoFiles],
    files: async () => [...photoFiles].map((name) => ({ name, version: "1" })),
    read: async () => null,
    write: async (name) => void photoFiles.add(name),
    remove: async (name) => void photoFiles.delete(name),
  };
  const ref = new RefIndex(refTables);
  const store = new Store({ deviceId: "web" });
  const sync = { inbox: () => inbox, photos: () => photos, run: async () => synced.splice(0).forEach((f) => f()) };
  const app = { sync, ref, store } as unknown as AppData;
  const put = (name: string, f: InboxFile | object) => files.set(name, encoder.encode(JSON.stringify(f)));
  const importFile = (name: string) => {
    const r = readInbox(JSON.parse(new TextDecoder().decode(files.get(name)!)), name, ref);
    if ("error" in r) throw new Error(r.error);
    return commitImport(store, ref, r.source, matchCandidates(store, r.source.candidates)).batchId;
  };
  return { files, kept, photoFiles, synced, app, store, put, importFile, setAfterRead: (f: (name: string) => void) => (afterRead = f) };
}

describe("the inbox in the user's storage", () => {
  it("lists what is waiting, flights and sightings, and keeps an imported file with its import", async () => {
    const { files, kept, app, put, importFile } = setUp();
    put("add-2026-10-24-100000.json", file(["G-ABCD"], ["BA117"]));
    await refreshInbox(app);
    expect(waitingNow().map((w) => [w.name, w.where, w.flights, w.sightings])).toEqual([["add-2026-10-24-100000.json", "storage", 1, 1]]);

    const batchId = importFile("add-2026-10-24-100000.json");
    await markImported(app, "add-2026-10-24-100000.json", batchId);
    expect([...files.keys()]).toEqual([]);
    expect([...kept.keys()]).toEqual([`imports/${batchId}/add-2026-10-24-100000.json`]);
    expect(waitingNow()).toEqual([]);
  });

  it("leaves a file saved again after it was read, for the records added to it", async () => {
    const { files, kept, app, put, importFile } = setUp();
    put("spot-2026-10-24-1000.json", file(["G-ABCD"]));
    await refreshInbox(app);
    const batchId = importFile("spot-2026-10-24-1000.json");
    put("spot-2026-10-24-1000.json", file(["G-ABCD", "G-ABCE"]));
    await markImported(app, "spot-2026-10-24-1000.json", batchId);
    expect([...files.keys()]).toEqual(["spot-2026-10-24-1000.json"]);
    expect(kept.size).toBe(0);
    expect(waitingNow().map((w) => [w.name, w.sightings])).toEqual([["spot-2026-10-24-1000.json", 1]]);
  });

  it("removes a file whose records are all in the log already", async () => {
    const { files, app, put, importFile } = setUp();
    put("a.json", file(["G-ABCD"]));
    importFile("a.json");
    await refreshInbox(app);
    expect(waitingNow()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it("leaves a file with nothing new that was saved again just as it was looked at", async () => {
    const { files, app, put, importFile, setAfterRead } = setUp();
    put("spot-2026-10-24-1000.json", file(["G-ABCD"]));
    importFile("spot-2026-10-24-1000.json");
    // `touchdown spot` saves the session again, with one more sighting, right after the page read it.
    setAfterRead(() => {
      setAfterRead(() => {});
      put("spot-2026-10-24-1000.json", file(["G-ABCD", "G-ABCE"]));
    });
    await refreshInbox(app);
    expect([...files.keys()]).toEqual(["spot-2026-10-24-1000.json"]);
    await refreshInbox(app);
    expect(waitingNow().map((w) => [w.name, w.sightings])).toEqual([["spot-2026-10-24-1000.json", 1]]);
  });

  it("discards nothing from a file saved again since it was read", async () => {
    const { files, app, put } = setUp();
    put("spot-2026-10-24-1000.json", file(["G-ABCD"]));
    await refreshInbox(app);
    put("spot-2026-10-24-1000.json", file(["G-ABCD", "G-ABCE"]));
    expect(await discardSession(app, "spot-2026-10-24-1000.json")).toBe("changed");
    expect([...files.keys()]).toEqual(["spot-2026-10-24-1000.json"]);
    expect(await discardSession(app, "spot-2026-10-24-1000.json")).toBe("discarded");
    expect(files.size).toBe(0);
  });

  it("keeps the files of photos another device imported from a photos file discarded here", async () => {
    const { files, photoFiles, synced, app, store, put } = setUp();
    const [mine, theirs] = ["a".repeat(32), "b".repeat(32)];
    for (const name of [mine, theirs]) for (const f of photoFileNames(name)) photoFiles.add(f);
    put("photos-2026-10-24-100000.json", photosFile([mine, theirs]));
    await refreshInbox(app);
    // Meanwhile a phone imported one of them, and the sync before the discard brings it in.
    const s = store.insert("sightings", { registration: "G-ABCD", seenOn: "2026-10-20" });
    synced.push(() => store.insert("photos", { ownerTable: "sightings", ownerId: s.id, file: theirs }));
    expect(await discardSession(app, "photos-2026-10-24-100000.json")).toBe("discarded");
    expect(files.size).toBe(0);
    expect([...photoFiles].sort()).toEqual(photoFileNames(theirs).sort());
  });
});
