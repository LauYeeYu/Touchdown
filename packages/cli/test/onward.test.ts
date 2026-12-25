import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { backupZip, RefIndex, saveFlight, Store, type InboxFile } from "@touchdown/core";
import { loadRefTables } from "@touchdown/refdata";

// The onward flight after one that diverted or turned back (docs/10, "Diversions"), from the command line. The
// command line keeps its files in data/private/; here, in a folder of the test's own.
const dir = mkdtempSync(join(tmpdir(), "touchdown-onward-"));
process.env.TOUCHDOWN_PRIVATE_DIR = dir;
const { onwardCommand } = await import("../src/fr24edit.ts");
const { flightCommand } = await import("../src/records.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Every flight number, date and private value here is made up; the ticket number is a canary.
const TICKET = "0069990000001";
const LOG = join(dir, "log.zip");
const PAIRED = join(dir, "paired.zip");
const INBOX = join(dir, "inbox");
const ids = { diverted: "", onward: "" };

beforeAll(() => {
  const ref = new RefIndex(loadRefTables());
  const store = new Store({ deviceId: "test" });
  ids.diverted = saveFlight(store, ref, { scheduledDate: "2025-05-02", flightNumber: "DL9101", airlineRaw: "DL", fromRaw: "KBOS", toRaw: "KSEA", divertedToAirportId: "ap_kmsp", takeoffAt: "2025-05-02T08:00-04:00", seat: "12A", ticketNumber: TICKET }).row.id;
  saveFlight(store, ref, { scheduledDate: "2025-05-09", flightNumber: "DL9102", airlineRaw: "DL", fromRaw: "KSEA", toRaw: "KBOS", takeoffAt: "2025-05-09T08:00-07:00" });
  writeFileSync(LOG, backupZip(store));
  ids.onward = saveFlight(store, ref, { scheduledDate: "2025-05-02", flightNumber: "DL9101", airlineRaw: "DL", fromRaw: "KMSP", toRaw: "KSEA", takeoffAt: "2025-05-02T15:10-05:00", seat: "30C" }).row.id;
  writeFileSync(PAIRED, backupZip(store));
});

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

async function run(command: (args: string[]) => Promise<unknown>, log: string, ...args: string[]) {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Exit(code);
  }) as never);
  let code = 0;
  try {
    await command([...args, "--log", log]);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    code = e.code;
  }
  vi.restoreAllMocks();
  const text = out.join("\n");
  return { text, code, json: () => JSON.parse(text) };
}
afterEach(() => vi.restoreAllMocks());

describe("adding the onward flight from the command line", () => {
  it("writes the flight with the booking from where the first landed, and the values given, for review", async () => {
    const dry = await run(onwardCommand, LOG, "DL9101@2025-05-02", "--again", "takeoff=15:10", "--again", "seat=30C", "--dry-run", "--json");
    expect(dry.code).toBe(0);
    expect(dry.json()).toMatchObject({ ok: true, notWritten: "dry-run", changes: [{ action: "Onward flight", title: "DL9101 · 2 May 2025 · MSP → SEA", status: "pending" }] });
    const lines = dry.json().changes[0].lines.map((l: { label: string; after: string }) => [l.label, l.after]);
    expect(lines).toContainEqual(["Seat", "30C"]);
    expect(lines).toContainEqual(["Ticket number", "added"]);
    expect(dry.text).not.toContain(TICKET);

    const written = await run(onwardCommand, LOG, "DL9101@2025-05-02", "--again", "takeoff=15:10", "--json");
    expect(written.code).toBe(0);
    const name = readdirSync(INBOX).find((n) => n.endsWith(".json"))!;
    const file = JSON.parse(readFileSync(join(INBOX, name), "utf8")) as InboxFile;
    expect(file.changes).toMatchObject([{ op: "again", set: { takeoffAt: "2025-05-02T15:10-05:00" } }]);
    expect(JSON.stringify(file)).not.toContain(TICKET);
  });

  it("refuses a flight that landed where it was going, one that has its onward flight, and private values", async () => {
    expect(await run(onwardCommand, LOG, "DL9102@2025-05-09", "--again", "seat=1A")).toMatchObject({ code: 2, text: expect.stringContaining("landed where it was going") });
    expect(await run(onwardCommand, PAIRED, ids.diverted, "--again", "seat=1A")).toMatchObject({ code: 2, text: expect.stringContaining(`after ${ids.diverted} already`) });
    expect(await run(onwardCommand, LOG, "DL9101@2025-05-02", "--again", "ticketNumber=1")).toMatchObject({ code: 2, text: expect.stringContaining("no ticket number") });
    expect(await run(onwardCommand, LOG, "DL9101@2025-05-02", "--again", "seat=1A", "--set", "seat=2B")).toMatchObject({ code: 2, text: expect.stringContaining("takes no --set") });
  });

  it("shows each flight of a pair with the other", async () => {
    expect((await run(flightCommand, PAIRED, ids.diverted, "--json")).json().flight).toMatchObject({ onward: ids.onward, completes: null });
    expect((await run(flightCommand, PAIRED, ids.onward, "--json")).json().flight).toMatchObject({ onward: null, completes: ids.diverted });
    expect((await run(flightCommand, PAIRED, "DL9102@2025-05-09", "--json")).json().flight).toMatchObject({ onward: null, completes: null });
    const text = (await run(flightCommand, PAIRED, ids.onward)).text;
    expect(text).toMatch(new RegExp(`Flew on after +DL9101 on 2025-05-02 · ${ids.diverted}`));
  });
});
