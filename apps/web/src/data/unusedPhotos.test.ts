import { describe, expect, it } from "vitest";
import { photoFileNames, Store } from "@touchdown/core";
import type { AppData } from "./app.ts";
import type { StorageInbox, StoragePhotos, SyncInfo } from "./sync.ts";
import { findUnusedPhotos, removeUnusedPhotos } from "./unusedPhotos.ts";

// Every name and date here is made up.
const DAY = 86_400_000;
const encoder = new TextEncoder();
const [kept, imported, unused] = ["a", "b", "c"].map((c) => c.repeat(32)) as [string, string, string];

/** A storage whose photos/ holds three photos' files, a month old, an inbox, and the app around it. */
function setUp() {
  const inboxFiles = new Map<string, Uint8Array>();
  const photoFiles = new Map<string, number>();
  for (const p of [kept, imported, unused]) for (const n of photoFileNames(p)) photoFiles.set(n, Date.now() - 30 * DAY);
  /** What the next sync brings, as another device's edits. */
  const synced: (() => void)[] = [];
  let state: SyncInfo["state"] = "synced";
  const store = new Store({ deviceId: "web" });
  const s = store.insert("sightings", { registration: "G-ABCD", seenOn: "2026-05-01" });
  store.insert("photos", { ownerTable: "sightings", ownerId: s.id, file: kept });
  const inbox: StorageInbox = {
    list: async () => [...inboxFiles.keys()],
    read: async (name) => inboxFiles.get(name) ?? null,
    imported: async () => {},
    remove: async (name) => void inboxFiles.delete(name),
    write: async (name, data) => void inboxFiles.set(name, data),
  };
  const photos: StoragePhotos = {
    list: async () => [...photoFiles.keys()],
    files: async () => [...photoFiles].map(([name, modified]) => ({ name, version: "1", modified, size: 100 })),
    read: async () => null,
    write: async (name) => void photoFiles.set(name, Date.now()),
    remove: async (name) => void photoFiles.delete(name),
  };
  const sync = {
    inbox: () => inbox,
    photos: () => photos,
    run: async () => synced.splice(0).forEach((f) => f()),
    get info() {
      return { state, problems: [] } as unknown as SyncInfo;
    },
  };
  const app = { sync, store } as unknown as AppData;
  return { app, store, sightingId: s.id, inboxFiles, photoFiles, synced, setState: (s: SyncInfo["state"]) => (state = s) };
}

describe("photos' files nothing uses", () => {
  it("keeps a photo another device imports while it looks, named first by the inbox and then by the log", async () => {
    const { app, store, sightingId, inboxFiles, synced } = setUp();
    inboxFiles.set("photos-2026-06-01-090000.json", encoder.encode(JSON.stringify({ photos: [{ file: imported }] })));
    // Read the inbox, then the phone imports the photo: the file leaves the inbox and the photo's row comes with the sync.
    synced.push(() => {
      inboxFiles.clear();
      store.insert("photos", { ownerTable: "sightings", ownerId: sightingId, file: imported });
    });
    const found = await findUnusedPhotos(app);
    expect(found).toEqual({ unused: [{ photo: unused, files: photoFileNames(unused).sort(), bytes: 300 }] });
  });

  it("looks at nothing when the log could not be synced", async () => {
    const { app, setState } = setUp();
    setState("offline");
    expect(await findUnusedPhotos(app)).toEqual({ problem: "notSynced" });
  });

  it("removes only the photos still unused when the user says yes", async () => {
    const { app, inboxFiles, photoFiles } = setUp();
    const found = await findUnusedPhotos(app);
    expect("unused" in found && found.unused.map((u) => u.photo)).toEqual([imported, unused]);
    // Meanwhile `touchdown photos` puts one of them in a photos file again.
    inboxFiles.set("photos-2026-06-01-100000.json", encoder.encode(JSON.stringify({ photos: [{ file: imported }] })));
    const removed = await removeUnusedPhotos(app, "unused" in found ? found.unused : []);
    expect("unused" in removed && removed.unused.map((u) => u.photo)).toEqual([unused]);
    expect([...photoFiles.keys()].sort()).toEqual([...photoFileNames(kept), ...photoFileNames(imported)].sort());
  });
});
