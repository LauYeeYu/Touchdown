// Planned flights from the command line (docs/34, "Reading"): listed and marked, never counted while still to come.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { backupZip, RefIndex, saveFlight, Store } from "@touchdown/core";
import { loadRefTables } from "@touchdown/refdata";

// The command line keeps its files in data/private/; here, in a folder of the test's own.
const dir = mkdtempSync(join(tmpdir(), "touchdown-planned-"));
process.env.TOUCHDOWN_PRIVATE_DIR = dir;
const { flightCommand, flightsCommand } = await import("../src/records.ts");
const { statsCommand } = await import("../src/stats.ts");
const { airportCommand } = await import("../src/airport.ts");
const { aircraftCommand } = await import("../src/aircraft.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const LOG = join(dir, "log.zip");

// Made-up flights: one flown, two planned years ahead (one to an airport and on an aircraft no other flight has, the
// other on the flown flight's aircraft), one planned and due long ago.
beforeAll(() => {
  const ref = new RefIndex(loadRefTables());
  const store = new Store({ deviceId: "test" });
  saveFlight(store, ref, { scheduledDate: "2025-03-14", flightNumber: "BA9001", airlineRaw: "BA", fromRaw: "EGLL", toRaw: "KJFK", registrationRaw: "G-ZZZA" });
  const ahead = saveFlight(store, ref, { scheduledDate: "2099-06-01", flightNumber: "BA9002", airlineRaw: "BA", fromRaw: "EGLL", toRaw: "LFPG", registrationRaw: "G-ZZZA", departureScheduledAt: "2099-06-01T09:00+01:00" }).row;
  store.update("flights", ahead.id, { planned: true });
  const later = saveFlight(store, ref, { scheduledDate: "2099-07-01", flightNumber: "BA9004", airlineRaw: "BA", fromRaw: "EGLL", toRaw: "EDDF", registrationRaw: "G-ZZZP", departureScheduledAt: "2099-07-01T09:00+01:00" }).row;
  store.update("flights", later.id, { planned: true });
  const due = saveFlight(store, ref, { scheduledDate: "2025-05-02", flightNumber: "BA9003", airlineRaw: "BA", fromRaw: "LFPG", toRaw: "EGLL" }).row;
  store.update("flights", due.id, { planned: true });
  writeFileSync(LOG, backupZip(store));
});

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

async function run(command: (args: string[]) => Promise<void>, ...args: string[]) {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Exit(code);
  }) as never);
  let code = 0;
  try {
    await command([...args, "--log", LOG]);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    code = e.code;
  }
  vi.restoreAllMocks();
  const text = out.join("\n");
  return { text, code, json: () => JSON.parse(text) };
}
afterEach(() => vi.restoreAllMocks());

describe("planned flights from the command line", () => {
  it("lists them marked, and counts only those whose time has passed", async () => {
    const all = (await run(flightsCommand, "--json")).json();
    expect(all.count).toBe(2);
    expect(all.flights.map((f: { flightNumber: string; status: string }) => `${f.flightNumber} ${f.status}`)).toEqual(["BA9004 upcoming", "BA9002 upcoming", "BA9003 due", "BA9001 flown"]);
    const text = (await run(flightsCommand)).text;
    expect(text).toMatch(/LHR → CDG \(planned\)/);
    expect(text).toMatch(/CDG → LHR \(to confirm\)/);
  });

  it("lists only the planned ones, soonest first, with --planned", async () => {
    const planned = (await run(flightsCommand, "--planned", "--json")).json();
    expect(planned.flights.map((f: { flightNumber: string }) => f.flightNumber)).toEqual(["BA9003", "BA9002", "BA9004"]);
  });

  it("says which a flight is, and how to confirm one whose time has passed", async () => {
    expect((await run(flightCommand, "BA9002@2099-06-01")).text).toMatch(/Planned, still to come/);
    expect((await run(flightCommand, "BA9003@2025-05-02")).text).toMatch(/--clear planned/);
  });

  it("lists an airport's planned flights, marked, and counts only those whose time has passed", async () => {
    // Only a planned flight goes there: the airport is in the log, with nothing counted yet.
    const fra = (await run(airportCommand, "FRA", "--year", "all", "--json")).json();
    expect(fra).toMatchObject({ departures: 0, landings: 0, transits: 0, mostFlownWith: null, firstDay: null });
    expect(fra.flights.map((f: { flightNumber: string; status: string }) => `${f.flightNumber} ${f.status}`)).toEqual(["BA9004 upcoming"]);
    const text = (await run(airportCommand, "FRA", "--year", "all")).text;
    expect(text).toMatch(/You have one flight to or from Frankfurt Main planned\./);
    expect(text).toMatch(/LHR → FRA \(planned\)/);
    expect(text).toMatch(/Flights: 0, and 1 planned/);
    // At an airport with flights of both kinds, the planned ones are listed and the others counted.
    const lhr = (await run(airportCommand, "LHR", "--year", "all", "--json")).json();
    expect(lhr).toMatchObject({ departures: 1, landings: 1, transits: 0 });
    expect(lhr.flights).toHaveLength(4);
    expect(lhr.mostFlownWith.flights).toBe(1);
  });

  it("lists an aircraft's planned flights after its records, and counts only its records", async () => {
    // Only a planned flight is on it: its page lists it, and the aircraft list, which counts, leaves it out.
    const only = (await run(aircraftCommand, "G-ZZZP", "--json")).json();
    expect(only.timeline.map((e: { flightNumber: string; status: string }) => `${e.flightNumber} ${e.status}`)).toEqual(["BA9004 upcoming"]);
    const text = (await run(aircraftCommand, "G-ZZZP")).text;
    expect(text).toMatch(/Timeline: 0 records, and 1 planned flight/);
    expect(text).toMatch(/2099-07-01 {2}Planned: BA9004 LHR → FRA/);
    const both = (await run(aircraftCommand, "G-ZZZA", "--json")).json();
    expect(both.timeline.map((e: { flightNumber: string; status: string }) => `${e.flightNumber} ${e.status}`)).toEqual(["BA9001 flown", "BA9002 upcoming"]);
    expect((await run(aircraftCommand, "G-ZZZA")).text).toMatch(/Timeline: 1 record, and 1 planned flight/);
    const list = (await run(aircraftCommand, "--json")).json();
    expect(list.aircraft.map((a: { registration: string; flights: number }) => `${a.registration} ${a.flights}`)).toEqual(["G-ZZZA 1"]);
  });

  it("leaves a planned flight still to come out of the figures", async () => {
    const stats = (await run(statsCommand, "--year", "all", "--json")).json();
    expect(stats.flights.flights).toBe(2);
  });
});
