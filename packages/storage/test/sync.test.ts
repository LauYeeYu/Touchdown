import { describe, expect, it } from "vitest";
import { commitImport, matchCandidates, parseSource, reconcile, RefIndex, rowVersion, saveFlight, SCHEMA_VERSION, Store, TABLES, updateSettings, type TableName } from "@touchdown/core";
import { loadRefTables } from "@touchdown/refdata";
import { JsonTablesBackend, MemoryFolder, MemorySyncState, mergeText, SchemaTooNewError, StorageFull, SyncEngine, UpgradeHeld } from "../src/index.ts";
import { conflicts, device, FLIGHTS, race, reopen, settle, snapshot, testClock, versions, type Device } from "./helpers.ts";

describe("sync between devices", () => {
  it("sends a log to empty storage and brings it to another device", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    const tr = a.store.insert("tracks", { flightId: f.id, provider: "adsblol" });
    a.store.putRaw("track_points", [
      { trackId: tr.id, seq: 0, t: 0, lat: 51.47, lon: -0.45, altitudeFt: null, groundSpeedKt: null, headingDeg: null },
      { trackId: tr.id, seq: 1, t: 60, lat: 51.5, lon: -0.3, altitudeFt: 3000, groundSpeedKt: 180, headingDeg: 90 },
    ] as never);

    await settle([a, b]);

    expect(snapshot(b.store)).toEqual(snapshot(a.store));
    expect(b.store.get("flights", f.id)?.flightNumber).toBe("XY100");
    expect(b.store.all("track_points")).toHaveLength(2);
    expect(folder.files.has(FLIGHTS)).toBe(true);
    expect(folder.files.has(`tracks/${tr.id}.json`)).toBe(true);
    expect(a.engine.waiting).toBe(0);
    expect(b.engine.waiting).toBe(0);
  });

  it("keeps every edit while the storage is full, and sends them all once there is space", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a, b]);

    folder.full = true;
    clock.tick();
    a.store.update("flights", f.id, { seat: "1A" });
    const g = a.store.insert("flights", { flightNumber: "XY200" });
    const tr = a.store.insert("tracks", { flightId: g.id, provider: "adsblol" });
    a.store.putRaw("track_points", [{ trackId: tr.id, seq: 0, t: 0, lat: 51.47, lon: -0.45, altitudeFt: null, groundSpeedKt: null, headingDeg: null }] as never);
    await expect(a.engine.sync()).rejects.toBeInstanceOf(StorageFull);
    const waiting = a.engine.waiting;
    expect(waiting).toBeGreaterThanOrEqual(3);

    // Opened again before there is space, as after a reload: nothing is lost, and nothing is sent.
    const again = await reopen(folder, a, clock.now);
    expect(again.engine.waiting).toBe(waiting);
    await expect(again.engine.sync()).rejects.toBeInstanceOf(StorageFull);

    folder.full = false;
    await settle([again, b]);
    expect(again.engine.waiting).toBe(0);
    expect(b.store.get("flights", f.id)?.seat).toBe("1A");
    expect(b.store.get("flights", g.id)?.flightNumber).toBe("XY200");
    expect(b.store.all("track_points")).toHaveLength(1);
    expect(snapshot(b.store)).toEqual(snapshot(again.store));
  });

  it("brings edits and deletions to the other device", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    const g = a.store.insert("flights", { flightNumber: "XY200" });
    await settle([a, b]);

    clock.tick();
    b.store.update("flights", f.id, { seat: "12A" });
    b.store.remove("flights", g.id);
    await settle([b, a]);

    expect(a.store.get("flights", f.id)?.seat).toBe("12A");
    expect(a.store.get("flights", g.id)).toBeNull();
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
    expect(conflicts(a.store)).toHaveLength(0);
  });

  it("keeps both edits when two devices change different fields of one row", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a, b]);

    clock.tick();
    a.store.update("flights", f.id, { seat: "1A" });
    clock.tick();
    b.store.update("flights", f.id, { departureGate: "B7", cabinClass: "business" });
    await settle([a, b]);

    expect(a.store.get("flights", f.id)).toMatchObject({ seat: "1A", departureGate: "B7", cabinClass: "business" });
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
    expect(conflicts(a.store)).toHaveLength(0);
  });

  it("keeps the later of two edits to one field everywhere and lists the other once for review", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a, b]);

    clock.tick();
    a.store.update("flights", f.id, { seat: "1A", departureGate: "C1" });
    clock.tick();
    b.store.update("flights", f.id, { seat: "2B" });
    await settle([a, b]);

    expect(a.store.get("flights", f.id)).toMatchObject({ seat: "2B", departureGate: "C1" });
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
    const listed = conflicts(a.store);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ tableName: "flights", recordId: f.id, field: "seat", keptValue: '"2B"', otherValue: '"1A"', keptBy: "dev_b", otherBy: "dev_a", resolvedAt: null });
  });

  it("merges notes changed in different places, and lists notes changed in the same place", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const s = a.store.insert("sightings", { registration: "G-XYZA", notes: "Taxiing to runway 27L in the rain" });
    await settle([a, b]);

    clock.tick();
    a.store.update("sightings", s.id, { notes: "Taxiing to runway 27R in the rain" });
    b.store.update("sightings", s.id, { notes: "Taxiing to runway 27L in heavy rain" });
    await settle([a, b]);
    expect(a.store.get("sightings", s.id)?.notes).toBe("Taxiing to runway 27R in heavy rain");
    expect(conflicts(a.store)).toHaveLength(0);

    clock.tick();
    a.store.update("sightings", s.id, { notes: "Lined up on runway 27R" });
    b.store.update("sightings", s.id, { notes: "Took off from runway 27R" });
    await settle([a, b]);
    expect(conflicts(b.store).map((c) => c.field)).toEqual(["notes"]);
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
  });

  it("keeps an entry deleted on one device and edited on the other, and lists the deletion", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a, b]);

    clock.tick();
    a.store.remove("flights", f.id);
    clock.tick();
    b.store.update("flights", f.id, { seat: "5E" });
    await settle([a, b]);

    expect(a.store.get("flights", f.id)?.seat).toBe("5E");
    expect(conflicts(a.store)).toMatchObject([{ field: "deleted", keptValue: "false", otherValue: "true", otherBy: "dev_a" }]);
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
  });

  it("takes edits made in turn on other devices without listing a conflict, however long a device was away", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const c = await device(folder, "dev_c", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a, b, c]);

    // A is away while B edits, then C edits B's version.
    clock.tick();
    b.store.update("flights", f.id, { seat: "7A" });
    await settle([b, c]);
    clock.tick();
    c.store.update("flights", f.id, { seat: "8B" });
    await settle([c]);
    await settle([a, b, c]);

    expect(a.store.get("flights", f.id)?.seat).toBe("8B");
    expect(conflicts(a.store)).toHaveLength(0);
  });

  it("merges edits to a row written before version vectors, as an existing log has", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    // As an older version of the app wrote it.
    a.store.load("flights", [{ ...a.store.peek("flights", f.id)!, versionVector: null }]);
    await settle([a, b]);
    expect(b.store.get("flights", f.id)?.versionVector).toBeNull();

    clock.tick();
    a.store.update("flights", f.id, { seat: "1A" });
    b.store.update("flights", f.id, { departureGate: "B7" });
    await settle([a, b]);
    expect(a.store.get("flights", f.id)).toMatchObject({ seat: "1A", departureGate: "B7" });
    expect(conflicts(a.store)).toHaveLength(0);

    clock.tick();
    a.store.update("flights", f.id, { seat: "2B" });
    await settle([a, b]);
    expect(b.store.get("flights", f.id)?.seat).toBe("2B");
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
  });

  it("takes the stored version over an old copy of another device's row written before version vectors, listing nothing", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const c = await device(folder, "dev_c", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100", seat: "1A" });
    // As an older version of the app wrote it, and every device took it.
    a.store.load("flights", [{ ...a.store.peek("flights", f.id)!, versionVector: null }]);
    await settle([a, b, c]);
    // b is closed for a while; a and then c edit the entry.
    clock.tick();
    a.store.update("flights", f.id, { seat: "2B" });
    await settle([a, c]);
    clock.tick();
    c.store.update("flights", f.id, { departureGate: "B7" });
    await settle([a, c]);
    const stored = versions(folder);
    // b opens again on its copy: the stored version replaced it, and nothing is listed or sent.
    const report = await b.engine.sync();
    expect(b.store.get("flights", f.id)).toMatchObject({ seat: "2B", departureGate: "B7" });
    expect(conflicts(b.store)).toEqual([]);
    expect(report.sent).toBe(0);
    expect(versions(folder)).toEqual(stored);
  });

  it("sends nothing when two devices make the same edit side by side", async () => {
    const folder = new MemoryFolder();
    const clock = testClock();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100", scheduledDate: "2026-02-01" });
    await settle([a, b]);
    clock.tick();
    a.store.update("flights", f.id, { seat: "3A" });
    b.store.update("flights", f.id, { seat: "3A" });
    await a.engine.sync();
    const stored = versions(folder);
    const report = await b.engine.sync();
    // b takes a's version as it is: it holds b's edit already.
    expect(report.sent).toBe(0);
    expect(versions(folder)).toEqual(stored);
    expect(rowVersion(b.store.get("flights", f.id)!)).toBe(rowVersion(a.store.get("flights", f.id)!));
    await settle([a, b]);
    expect(versions(folder)).toEqual(stored);
    expect(conflicts(a.store)).toEqual([]);
    expect(a.engine.waiting + b.engine.waiting).toBe(0);
  });

  it("lists a setting changed on two devices", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    updateSettings(a.store, { theme: "light" });
    await settle([a, b]);

    clock.tick();
    updateSettings(a.store, { theme: "dark", distanceUnit: "mi" });
    clock.tick();
    updateSettings(b.store, { theme: "system" });
    await settle([a, b]);

    expect(a.store.get("settings", "settings")).toMatchObject({ theme: "system", distanceUnit: "mi" });
    expect(conflicts(b.store)).toMatchObject([{ tableName: "settings", recordId: "settings", field: "theme", keptValue: '"system"', otherValue: '"dark"' }]);
  });

  it("keeps a conflict resolved on one device resolved everywhere", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a, b]);
    clock.tick();
    a.store.update("flights", f.id, { seat: "1A" });
    b.store.update("flights", f.id, { seat: "2B" });
    await settle([a, b]);
    const id = conflicts(a.store)[0]!.id;

    clock.tick();
    a.store.update("sync_conflicts", id, { resolvedAt: "2026-01-01T00:00:03Z", resolution: "kept" });
    // B touches its copy later without having seen the resolution.
    clock.tick(5);
    b.store.update("sync_conflicts", id, { detectedAt: "2026-01-01T00:00:08Z" });
    await settle([b, a]);

    expect(a.store.get("sync_conflicts", id)?.resolution).toBe("kept");
    expect(b.store.get("sync_conflicts", id)?.resolution).toBe("kept");
  });

  it("sends a write again when another device's stale write overwrote it", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a, b]);
    const before = folder.files.get(FLIGHTS)!.data;

    clock.tick();
    a.store.update("flights", f.id, { seat: "3C" });
    await a.engine.sync();
    // A device that read the file before A's write now writes its copy back.
    await folder.write(FLIGHTS, before);
    await settle([a, b]);

    expect(b.store.get("flights", f.id)?.seat).toBe("3C");
    expect(conflicts(a.store)).toHaveLength(0);
  });

  it("finds a local edit whose queue entry was lost when it reads every table again", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a]);
    a.engine.stop();

    // The browser closed before the queue was saved: the edit is in the local copy only.
    clock.tick();
    const reopened = new Store({ deviceId: "dev_a", now: clock.now });
    for (const t of Object.keys(TABLES) as TableName[]) reopened.load(t, a.store.allWithDeleted(t) as never);
    reopened.load("flights", [{ ...a.store.peek("flights", f.id)!, seat: "4D", rev: 2, updatedAt: "2026-01-01T00:00:01Z", versionVector: "dev_a=2" }] as never);
    const engine = new SyncEngine(reopened, new JsonTablesBackend(folder, "dev_a"), new MemorySyncState(), clock.now);
    await engine.start();
    await engine.sync({ full: true });
    await engine.sync();

    const b = await device(folder, "dev_b", clock.now);
    await settle([b]);
    expect(b.store.get("flights", f.id)?.seat).toBe("4D");
  });

  it("reads the private tables again too, for a copy that keeps only where it read up to, as the command line's does", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    a.store.insert("flight_private", { flightId: f.id, bookingRef: "ABC123" }, f.id);
    a.store.insert("record_history", { tableName: "flights", recordId: f.id, recordRev: null, row: null, changedAt: "2026-01-01T00:00:00Z", batchId: null, reason: "edit" });
    await settle([a]);
    a.engine.stop();

    // Each run of the command line starts from an empty copy and the position it saved.
    const run = await device(folder, "cli_a", clock.now, a.state);
    await run.engine.sync({ full: true });
    expect(run.store.get("flights", f.id)).toBeTruthy();
    expect(run.store.get("flight_private", f.id)?.bookingRef).toBe("ABC123");
    expect(run.store.all("record_history")).toHaveLength(1);
  });
});

/** A flight with a two-point track, on one device. */
function addTrack(d: Device, n: number) {
  const f = d.store.insert("flights", { flightNumber: `XY${n}` });
  const tr = d.store.insert("tracks", { flightId: f.id, provider: "adsblol" });
  d.store.putRaw("track_points", [
    { trackId: tr.id, seq: 0, t: 0, lat: 51.47, lon: -0.45, altitudeFt: null, groundSpeedKt: null, headingDeg: null },
    { trackId: tr.id, seq: 1, t: 60, lat: 51.5 + n / 100, lon: -0.3, altitudeFt: 3000, groundSpeedKt: 180, headingDeg: 90 },
  ] as never);
  return tr.id;
}

/** A folder whose track reads can be counted, and made to fail. */
class TrackFolder extends MemoryFolder {
  trackReads = 0;
  /** After this many track reads, every other one waits for ever: the page was closed. */
  hangAfter = Infinity;
  failing = new Set<string>();
  override async read(path: string) {
    if (path.startsWith("tracks/")) {
      if (this.trackReads >= this.hangAfter) return new Promise<never>(() => {});
      if (this.failing.has(path)) throw new Error("connection lost");
      this.trackReads++;
    }
    return super.read(path);
  }
}

describe("a round cut short", () => {
  it("goes on from where it was, reading only the tracks it had not read", async () => {
    const clock = testClock();
    const folder = new TrackFolder();
    const a = await device(folder, "dev_a", clock.now);
    const ids = Array.from({ length: 40 }, (_, i) => addTrack(a, i));
    await settle([a]);

    // A new device reads the log; the page is closed after 20 tracks.
    const state = new MemorySyncState();
    const store = new Store({ deviceId: "dev_b", now: clock.now });
    const first = new SyncEngine(store, new JsonTablesBackend(folder, "dev_b"), state, clock.now);
    await first.start();
    folder.trackReads = 0;
    folder.hangAfter = 20;
    let tablesIn = false;
    void first.sync({ tablesIn: () => (tablesIn = true) });
    while (folder.trackReads < 20) await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    first.stop();
    expect(tablesIn).toBe(true);
    expect(store.count("flights")).toBe(40);
    const saved = Object.keys(state.state!.cursor).filter((p) => p.startsWith("tracks/")).length;
    expect(saved).toBeGreaterThanOrEqual(16);

    // Opened again with what was saved: the tracks after the last save are read, and no others.
    folder.trackReads = 0;
    folder.hangAfter = Infinity;
    const again = new SyncEngine(store, new JsonTablesBackend(folder, "dev_b"), state, clock.now);
    await again.start();
    await again.sync();
    expect(folder.trackReads).toBe(40 - saved);
    expect(new Set(store.all("track_points").map((p) => p.trackId))).toEqual(new Set(ids));
    expect(snapshot(store)).toEqual(snapshot(a.store));
    expect(again.waiting).toBe(0);
  });

  it("has the tables in before it reads a track, and says how far it has got", async () => {
    const clock = testClock();
    const folder = new TrackFolder();
    const a = await device(folder, "dev_a", clock.now);
    for (let i = 0; i < 3; i++) addTrack(a, i);
    await settle([a]);

    const b = await device(folder, "dev_b", clock.now);
    const seen: string[] = [];
    folder.trackReads = 0;
    await b.engine.sync({
      tablesIn: () => seen.push(`tables ${b.store.count("flights")} flights, ${folder.trackReads} tracks read`),
      progress: (p) => seen.push(`${p.tracksDone}/${p.tracksTotal}`),
    });
    // Tracks that arrive together are merged together.
    expect(seen).toEqual(["tables 3 flights, 0 tracks read", "0/3", "3/3"]);
  });

  it("reads a track again when it could not be read, and when this device has lost its points", async () => {
    const clock = testClock();
    const folder = new TrackFolder();
    const a = await device(folder, "dev_a", clock.now);
    const [one, two] = [addTrack(a, 1), addTrack(a, 2)];
    await settle([a]);

    const b = await device(folder, "dev_b", clock.now);
    folder.failing.add(`tracks/${one}.json`);
    const report = await b.engine.sync();
    expect(report.problems).toEqual([`tracks/${one}.json: connection lost`]);
    folder.failing.clear();
    await b.engine.sync();
    expect(b.store.all("track_points").filter((p) => p.trackId === one)).toHaveLength(2);

    // The points of a track were lost before they were saved here, though its position was.
    b.store.purge("track_points", b.store.all("track_points").filter((p) => p.trackId === two).map((p) => `${p.trackId}|${p.seq}`), "sync");
    folder.trackReads = 0;
    await b.engine.sync();
    expect(folder.trackReads).toBe(1);
    expect(snapshot(b.store)).toEqual(snapshot(a.store));
  });
});

describe("settling what two devices made side by side", () => {
  const ref = new RefIndex(loadRefTables());
  /** As the web app does: sync, then settle what arrived (core reconcile.ts). */
  async function settleAndReconcile(devices: Device[], rounds = 4) {
    for (let i = 0; i < rounds; i++) {
      for (const d of devices) {
        const report = await d.engine.sync();
        if (report.received) reconcile(d.store, ref);
      }
    }
  }

  it("ends with one aircraft when both devices log a new registration, and it stays", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    saveFlight(a.store, ref, { scheduledDate: "2026-03-14", flightNumber: "BA9001", airlineRaw: "BA", fromRaw: "EGLL", toRaw: "KJFK", registrationRaw: "G-ZZZQ", typeCodeRaw: "B77W" });
    clock.tick();
    saveFlight(b.store, ref, { scheduledDate: "2026-03-20", flightNumber: "BA9002", airlineRaw: "BA", fromRaw: "KJFK", toRaw: "EGLL", registrationRaw: "G-ZZZQ", typeCodeRaw: "B77W" });
    await settleAndReconcile([a, b]);

    for (const d of [a, b]) {
      expect(d.store.all("airframes")).toHaveLength(1);
      const id = d.store.all("airframes")[0]!.id;
      expect(d.store.all("flights").map((f) => f.airframeId)).toEqual([id, id]);
    }
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
    expect(conflicts(a.store)).toHaveLength(0);

    // Later edits on either device leave the one aircraft alone.
    clock.tick();
    saveFlight(a.store, ref, { scheduledDate: "2026-04-01", flightNumber: "BA9003", airlineRaw: "BA", fromRaw: "EGLL", toRaw: "KJFK" });
    saveFlight(b.store, ref, { scheduledDate: "2026-04-02", flightNumber: "BA9004", airlineRaw: "BA", fromRaw: "KJFK", toRaw: "EGLL" });
    await settleAndReconcile([a, b]);
    expect(a.store.all("airframes")).toHaveLength(1);
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
  });

  it("keeps one copy of a file both devices imported, and lists no aircraft link edited on both", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const b = await device(folder, "dev_b", clock.now);
    const sheet = { name: "Sheet1", header: ["Date", "Registration", "Airport"], rows: [["2026-04-02", "N905ZZ", "KBOS"], ["2026-04-02", "N906ZZ", "KBOS"]], firstRow: 2 };
    for (const d of [a, b]) {
      const source = parseSource(sheet as never, "spotting.csv", ref)!;
      commitImport(d.store, ref, source, matchCandidates(d.store, source.candidates));
      clock.tick();
    }
    await settleAndReconcile([a, b]);

    for (const d of [a, b]) {
      expect(d.store.all("sightings")).toHaveLength(2);
      expect(d.store.all("airframes")).toHaveLength(2);
    }
    expect(snapshot(a.store)).toEqual(snapshot(b.store));
    expect(conflicts(a.store)).toHaveLength(0);
  });
});

describe("merging text", () => {
  it("applies both edits when they change different words, and gives up when they overlap", () => {
    expect(mergeText("a quiet morning at the fence", "a quiet sunny morning at the fence", "a quiet morning at the north fence")).toBe("a quiet sunny morning at the north fence");
    expect(mergeText("seen on short final", "seen on long final", "seen on very short final")).toBeNull();
    expect(mergeText("", "first", "second")).toBeNull();
    expect(mergeText("same change", "same edit", "same edit")).toBe("same edit");
  });
});

describe("storage files", () => {
  it("leaves an invalid table file alone and reports it", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    a.store.insert("flights", { flightNumber: "XY100" });
    await folder.write(FLIGHTS, new TextEncoder().encode("{ not json"));

    const report = await a.engine.sync();

    expect(report.problems.join(" ")).toMatch(/flights\.json/);
    expect(new TextDecoder().decode(folder.files.get(FLIGHTS)!.data)).toBe("{ not json");
    expect(a.store.all("flights")).toHaveLength(1);
    expect(a.engine.waiting).toBeGreaterThan(0);
  });

  it("stops syncing at a table file written by a newer version of the app, keeping local edits and the file", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    a.store.insert("flights", { flightNumber: "XY100" });
    await settle([a]);
    const newer = JSON.parse(new TextDecoder().decode(folder.files.get(FLIGHTS)!.data));
    const written = new TextEncoder().encode(JSON.stringify({ ...newer, schemaVersion: SCHEMA_VERSION + 1 }));
    await folder.write(FLIGHTS, written);

    clock.tick();
    a.store.insert("flights", { flightNumber: "XY200" });
    await expect(a.engine.sync({ full: true })).rejects.toBeInstanceOf(SchemaTooNewError);
    expect(folder.files.get(FLIGHTS)!.data).toEqual(written);
    expect(a.engine.waiting).toBeGreaterThan(0);
  });

  it("stops syncing at a track written by a newer version of the app, and leaves it as it is", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const id = addTrack(a, 1);
    await settle([a]);
    const path = `tracks/${id}.json`;
    const newer = JSON.parse(new TextDecoder().decode(folder.files.get(path)!.data));
    const written = new TextEncoder().encode(JSON.stringify({ ...newer, schemaVersion: SCHEMA_VERSION + 1 }));
    await folder.write(path, written);

    const b = await device(folder, "dev_b", clock.now);
    await expect(b.engine.sync()).rejects.toBeInstanceOf(SchemaTooNewError);
    expect(folder.files.get(path)!.data).toEqual(written);
  });

  it("refuses a log written by a newer version of the app", async () => {
    const folder = new MemoryFolder();
    await folder.write("manifest.json", new TextEncoder().encode(JSON.stringify({ schema: "touchdown", schemaVersion: SCHEMA_VERSION + 1, backend: "json_tables", tables: {}, lastWriter: "dev_x" })));
    await expect(new JsonTablesBackend(folder, "dev_a").open()).rejects.toBeInstanceOf(SchemaTooNewError);
  });

  it("brings an older log up to date only when the upgrade question says so", async () => {
    const older = JSON.stringify({ schema: "touchdown", schemaVersion: SCHEMA_VERSION - 1, backend: "json_tables", tables: {}, lastWriter: "dev_x" });
    const folder = new MemoryFolder();
    await folder.write("manifest.json", new TextEncoder().encode(older));
    const asked: number[] = [];
    const no = (stored: number) => (asked.push(stored), false);
    await expect(new JsonTablesBackend(folder, "dev_a").open({ upgrade: no })).rejects.toBeInstanceOf(UpgradeHeld);
    expect(asked).toEqual([SCHEMA_VERSION - 1]);
    expect(new TextDecoder().decode(folder.files.get("manifest.json")!.data)).toBe(older);

    expect(await new JsonTablesBackend(folder, "dev_a").open({ upgrade: async () => true })).toEqual({ schemaVersion: SCHEMA_VERSION - 1, created: false });
    expect(JSON.parse(new TextDecoder().decode(folder.files.get("manifest.json")!.data)).schemaVersion).toBe(SCHEMA_VERSION);
    // At this version there is nothing to ask, and without the question an older log is brought up to date as before.
    await new JsonTablesBackend(folder, "dev_a").open({ upgrade: no });
    expect(asked).toHaveLength(1);
    const plain = new MemoryFolder();
    await plain.write("manifest.json", new TextEncoder().encode(older));
    await new JsonTablesBackend(plain, "dev_a").open();
    expect(JSON.parse(new TextDecoder().decode(plain.files.get("manifest.json")!.data)).schemaVersion).toBe(SCHEMA_VERSION);
  });

  it("keeps files in their area", async () => {
    const backend = new JsonTablesBackend(new MemoryFolder(), "dev_a");
    await backend.writeFile("inbox", "spot-2026-01-01-0900.json", new Uint8Array([1, 2]));
    expect((await backend.listFiles("inbox")).map((f) => f.name)).toEqual(["spot-2026-01-01-0900.json"]);
    await expect(backend.writeFile("inbox", "../manifest.json", new Uint8Array())).rejects.toThrow();
  });
});

describe("edits made while a round runs", () => {
  /** Run `edit` once, after the storage has written the file at `path`. */
  function afterWrite(folder: MemoryFolder, path: string, edit: () => void) {
    const write = folder.write.bind(folder);
    let done = false;
    folder.write = async (p: string, data: Uint8Array) => {
      const r = await write(p, data);
      if (p === path && !done) {
        done = true;
        edit();
      }
      return r;
    };
  }
  const pointsOf = (d: Device, trackId: string) => d.store.all("track_points").filter((p) => p.trackId === trackId);
  const keysOf = (d: Device, trackId: string) => pointsOf(d, trackId).map((p) => `${p.trackId}|${p.seq}`);
  const storedPoints = (folder: MemoryFolder, trackId: string) => {
    const f = folder.files.get(`tracks/${trackId}.json`);
    return f ? (JSON.parse(new TextDecoder().decode(f.data)) as { rows: unknown[] }).rows.length : 0;
  };

  it("writes a track again when its points change while it is written, and keeps the change", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const id = addTrack(a, 1);
    afterWrite(folder, `tracks/${id}.json`, () => {
      a.store.putRaw("track_points", [{ trackId: id, seq: 2, t: 120, lat: 51.6, lon: -0.2, altitudeFt: 5000, groundSpeedKt: 220, headingDeg: 90 }] as never);
    });
    await a.engine.sync();
    expect(a.engine.waiting).toBeGreaterThan(0);
    const b = await device(folder, "dev_b", clock.now);
    await settle([a, b]);
    expect(pointsOf(a, id)).toHaveLength(3);
    expect(storedPoints(folder, id)).toBe(3);
    expect(pointsOf(b, id)).toHaveLength(3);
  });

  it("removes a track removed while another is written, and does not bring it back", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    const a = await device(folder, "dev_a", clock.now);
    const first = addTrack(a, 1);
    const second = addTrack(a, 2);
    // Whichever track is written first, the other goes meanwhile.
    const write = folder.write.bind(folder);
    let gone: string | null = null;
    folder.write = async (p: string, data: Uint8Array) => {
      const r = await write(p, data);
      if (!gone && p.startsWith("tracks/")) {
        gone = p === `tracks/${first}.json` ? second : first;
        a.store.purge("track_points", keysOf(a, gone));
      }
      return r;
    };
    await settle([a]);
    expect(gone).not.toBeNull();
    expect(pointsOf(a, gone!)).toHaveLength(0);
    expect(folder.files.has(`tracks/${gone}.json`)).toBe(false);
  });

  it("keeps a row edited while it is sent waiting until the storage has the edit", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    let a = await device(folder, "dev_a", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    await a.engine.sync();
    // The row is in the storage, still waiting here: a round that does not read the file again finds it there as sent.
    a.state.state!.cursor[FLIGHTS] = folder.files.get(FLIGHTS)!.version;
    a = await reopen(folder, a, clock.now);
    const edited = a;
    const read = folder.read.bind(folder);
    let once = false;
    folder.read = async (path: string) => {
      const r = await read(path);
      if (path === FLIGHTS && !once) {
        once = true;
        clock.tick();
        edited.store.update("flights", f.id, { seat: "7A" });
      }
      return r;
    };
    await a.engine.sync();
    expect(a.engine.waiting).toBe(1);
    const b = await device(folder, "dev_b", clock.now);
    await settle([a, b]);
    expect(b.store.get("flights", f.id)?.seat).toBe("7A");
  });

  it("confirms a flight's private row by itself, not by the flight that has its id", async () => {
    const clock = testClock();
    const folder = new MemoryFolder();
    let a = await device(folder, "dev_a", clock.now);
    const f = a.store.insert("flights", { flightNumber: "XY100" });
    a.store.insert("flight_private", { flightId: f.id, bookingRef: "ABC123" }, f.id);
    await a.engine.sync();
    for (const path of Object.keys(a.state.state!.cursor)) if (folder.files.has(path)) a.state.state!.cursor[path] = folder.files.get(path)!.version;
    a = await reopen(folder, a, clock.now);
    clock.tick();
    a.store.update("flight_private", f.id, { bookingRef: "XYZ789" });
    // The flight is found as sent, the private row is written: only the flight is confirmed.
    await a.engine.sync();
    expect(a.engine.waiting).toBe(1);
  });
});

describe("sync under races", () => {
  for (let seed = 1; seed <= 40; seed++) {
    it(`converges with no lost edit (seed ${seed})`, async () => {
      const folder = new MemoryFolder();
      await race(seed, {
        adapter: () => folder,
        setPause: (pause) => (folder.pause = pause),
        current: (path) => folder.files.get(path)?.data,
        overwrite: async (path, data) => void (await folder.write(path, data)),
      });
    });
  }
});
