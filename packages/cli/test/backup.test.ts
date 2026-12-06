import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addPhotos, bytesReader, readBackupFrom, RefIndex, saveSighting, Store, zipEntryData } from "@touchdown/core";
import { JsonTablesBackend, MemorySyncState, SyncEngine } from "@touchdown/storage";
import { loadRefTables } from "@touchdown/refdata";
import { NodeFolder } from "../src/folder.ts";

// The command line keeps its files in data/private/; here, in a folder of the test's own, with the log in another
// folder chosen as the storage, as `./touchdown storage folder PATH` does.
const dir = mkdtempSync(join(tmpdir(), "touchdown-backup-"));
const LOG = join(dir, "Touchdown");
process.env.TOUCHDOWN_PRIVATE_DIR = join(dir, "private");
const { saveStorage } = await import("../src/settings.ts");
const { backupCommand } = await import("../src/backup.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Every registration and date here is made up.
const KEPT = "a".repeat(32);
const LOST = "b".repeat(32);
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9);

beforeAll(async () => {
  mkdirSync(LOG, { recursive: true });
  const store = new Store({ deviceId: "dev_web" });
  const backend = new JsonTablesBackend(new NodeFolder(LOG), "dev_web");
  await backend.open();
  const engine = new SyncEngine(store, backend, new MemorySyncState());
  await engine.start();
  await engine.sync();
  const s = saveSighting(store, new RefIndex(loadRefTables()), { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
  addPhotos(store, [
    { ownerTable: "sightings", ownerId: s.id, file: KEPT },
    { ownerTable: "sightings", ownerId: s.id, file: LOST },
  ]);
  await engine.sync();
  await backend.writeFile("photos", `${KEPT}.jpg`, JPEG);
  saveStorage({ kind: "folder", path: LOG });
});

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

async function run(args: string[]) {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Exit(code);
  }) as never);
  let code = 0;
  try {
    await backupCommand(args);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    code = e.code;
  }
  vi.restoreAllMocks();
  const text = out.join("\n");
  return { text, code, json: () => JSON.parse(text.slice(text.indexOf("{"))) };
}

describe("touchdown backup --photos", () => {
  it("adds each photo's file the storage has, names the ones it lacks, and writes the file readable only by you", async () => {
    const out = join(dir, "with-photos.zip");
    const r = await run(["--photos", "--out", out, "--json"]);
    expect(r.code).toBe(0);
    expect(r.json().photos).toEqual({ count: 1, missing: [`${LOST}.jpg`] });
    expect(statSync(out).mode & 0o777).toBe(0o600);
    const zip = new Uint8Array(readFileSync(out));
    const back = await readBackupFrom(bytesReader(zip), zip.length);
    expect(back.tables.get("photos")).toHaveLength(2);
    expect(back.photos.map((e) => e.name)).toEqual([`Touchdown/photos/${KEPT}.jpg`]);
    expect(await zipEntryData(bytesReader(zip), back.photos[0]!)).toEqual(JPEG);
  });

  it("replaces no file without --force, and a backup without --photos holds the rows alone", async () => {
    const out = join(dir, "taken.zip");
    writeFileSync(out, "mine");
    const refused = await run(["--photos", "--out", out]);
    expect(refused.code).not.toBe(0);
    expect(readFileSync(out, "utf8")).toBe("mine");
    const plain = join(dir, "plain.zip");
    expect((await run(["--out", plain])).code).toBe(0);
    const zip = new Uint8Array(readFileSync(plain));
    expect((await readBackupFrom(bytesReader(zip), zip.length)).photos).toEqual([]);
    expect(existsSync(plain)).toBe(true);
  });
});
