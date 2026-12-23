import { describe, expect, it } from "vitest";
import { applyChanges, readChanges, RefIndex, saveFlight, Store, type AirframeFacts, type Flight } from "@touchdown/core";
import { planChanges } from "@touchdown/core/view";
import { loadRefTables } from "@touchdown/refdata";
import type { Provider } from "../src/airframes.ts";
import { fr24FlightChanges, type Fr24FlightSource } from "../src/fr24edit.ts";
import { divertedTo, flown, fr24FlightRows, fr24RowOf, landed, type Fr24FlightRow } from "../src/providers/fr24flights.ts";

// Made-up flight numbers, registrations, serial numbers and tracks throughout.
const ref = new RefIndex(loadRefTables());
const BOS = { lat: 42.3643, lon: -71.0052 };
const JFK = { lat: 40.6398, lon: -73.7789 };

/** Flightradar24's CSV of a flight from Boston to New York: on the ground, an hour in the air from `off`, on the ground again. */
function csv(off: string): string {
  const start = Date.parse(off) / 1000;
  const rows: [number, number, number, number, number][] = [
    [start - 600, BOS.lat, BOS.lon, 0, 0],
    [start - 7, BOS.lat, BOS.lon, 0, 150],
  ];
  for (let i = 0; i <= 60; i++) {
    const k = i / 60;
    rows.push([start + i * 60, BOS.lat + (JFK.lat - BOS.lat) * k, BOS.lon + (JFK.lon - BOS.lon) * k, Math.max(25, Math.round(30000 * Math.sin(Math.PI * k))), 300]);
  }
  rows.push([start + 3611, JFK.lat, JFK.lon, 0, 92], [start + 4200, JFK.lat, JFK.lon, 0, 5]);
  return ["Timestamp,UTC,Callsign,Position,Altitude,Speed,Direction", ...rows.map(([t, lat, lon, alt, gs]) => `${t},${new Date(t * 1000).toISOString()},DAL9001,"${lat},${lon}",${alt},${gs},225`)].join("\n");
}

/** Flightradar24's CSV of a flight from Boston that turned back: half an hour out to the south-west and half an hour back. */
function csvBack(off: string): string {
  const start = Date.parse(off) / 1000;
  const turn = { lat: 41.9, lon: -71.9 };
  const rows: [number, number, number, number, number][] = [
    [start - 600, BOS.lat, BOS.lon, 0, 0],
    [start - 7, BOS.lat, BOS.lon, 0, 150],
  ];
  for (let i = 0; i <= 60; i++) {
    const k = i <= 30 ? i / 30 : (60 - i) / 30;
    rows.push([start + i * 60, BOS.lat + (turn.lat - BOS.lat) * k, BOS.lon + (turn.lon - BOS.lon) * k, Math.max(25, Math.round(12000 * Math.sin((Math.PI * i) / 60))), 250]);
  }
  rows.push([start + 3611, BOS.lat, BOS.lon, 0, 92], [start + 4200, BOS.lat, BOS.lon, 0, 5]);
  return ["Timestamp,UTC,Callsign,Position,Altitude,Speed,Direction", ...rows.map(([t, lat, lon, alt, gs]) => `${t},${new Date(t * 1000).toISOString()},DAL9001,"${lat},${lon}",${alt},${gs},225`)].join("\n");
}

const row = (over: Partial<Fr24FlightRow> = {}): Fr24FlightRow => ({ id: "100", date: "2026-03-01", from: ["BOS", "KBOS"], to: ["JFK", "KJFK"], typeCode: "A21N", registration: "N1001X", status: "Landed 10:05 AM", track: true, ...over });

const facts: AirframeFacts = {
  provider: "testsite",
  url: null,
  fetchedAt: "2026-03-02T10:00Z",
  registration: "N1001X",
  manufacturer: "Airbus",
  msn: "99001",
  lineNumber: null,
  typeText: "Airbus A321-271NX",
  typeCode: "A21N",
  firstFlightDate: "2019-05-02",
  deliveryDate: null,
  status: null,
  icaoHex: "a00001",
  registrations: [],
};

const lookup: Provider = { id: "testsite", name: "Test site", prefer: [], gives: ["msn", "firstFlightDate"], lookup: async (reg) => (reg === "N1001X" ? { kind: "found", candidates: [facts] } : { kind: "none" }) };

function source(rows: Fr24FlightRow[], tracks: Record<string, string>): Fr24FlightSource & { read: string[] } {
  const read: string[] = [];
  return {
    read,
    async rows(flightNumber) {
      read.push(flightNumber);
      return rows;
    },
    async track(r) {
      return tracks[r.id] ? { name: `DL9001_${r.id}.csv`, text: tracks[r.id]! } : { problem: "no file came within 30 seconds" };
    },
    async aircraft() {
      return { title: "N1001X", fetchedAt: "2026-03-02T10:00Z", rows: [["AIRCRAFT", "Airbus A321-271NX"], ["TYPE CODE", "A21N"]] as [string, string][] };
    },
  };
}

function aLog() {
  const store = new Store({ deviceId: "test" });
  const flight = (date: string) => saveFlight(store, ref, { scheduledDate: date, flightNumber: "DL9001", airlineRaw: "DL", fromRaw: "BOS", toRaw: "JFK", typeCodeRaw: "A321", departureScheduledAt: `${date}T09:00-05:00` }).row;
  return { store, flight };
}

describe("a flight number's page on Flightradar24", () => {
  it("reads each row's day, airports, aircraft and status, and finds a flight's by its day and airports", () => {
    const rows = fr24FlightRows({
      title: "DL9001 | Flightradar24",
      header: ["Date", "From", "To", "Aircraft", "Flight time", "STD", "ATD", "STA", "Status", "", ""],
      rows: [
        { id: "100", date: "2026-03-01", airports: [["BOS", "KBOS"], ["JFK", "KJFK"]], aircraft: [{ text: "A21N", label: "Aircraft type code" }, { text: "N1001X", label: "Aircraft registration" }], cells: ["1 Mar 2026", "Boston", "New York", "A21N\nN1001X", "1h 0min", "9:00 AM", "9:01 AM", "10:20 AM", "Landed  10:05 AM", "", "Play"] },
        { id: "101", date: "2026-03-02", airports: [["BOS", "KBOS"], ["JFK", "KJFK"]], aircraft: [{ text: "A21N", label: "Aircraft type code" }], cells: ["2 Mar 2026", "Boston", "New York", "A21N", "–", "9:00 AM", "–", "10:20 AM", "Scheduled", "", ""] },
        // A row the page script could not read whole is left out.
        { id: "x", date: "2026-03-03", airports: [["BOS"], ["JFK"]], aircraft: [], cells: [] },
      ],
    });
    expect(rows).toEqual([row(), row({ id: "101", date: "2026-03-02", registration: null, status: "Scheduled", track: false })]);
    expect(rows.map(landed)).toEqual([true, false]);
    const { flight } = aLog();
    expect(fr24RowOf(rows, flight("2026-03-01"), ref)?.id).toBe("100");
    expect(fr24RowOf(rows, flight("2026-03-04"), ref)).toBeNull();
  });

  it("reads a diversion, and takes the row that flew with a track over the timetable's row Flightradar24 keeps beside it", () => {
    const kept = row({ id: "200", status: "Diverted to BOS", track: false });
    const back = row({ id: "201", status: "Diverted to BOS" });
    expect([kept, back, row()].map(divertedTo)).toEqual(["BOS", "BOS", null]);
    expect([kept, row({ status: "Scheduled" })].map(flown)).toEqual([true, false]);
    const { flight } = aLog();
    expect(fr24RowOf([kept, back], flight("2026-03-01"), ref)?.id).toBe("201");
  });
});

describe("edit --fr24", () => {
  it("writes each flight's edit, track and aircraft facts in one file that imports them as one batch", async () => {
    const { store, flight } = aLog();
    const f = flight("2026-03-01");
    const src = source([row()], { "100": csv("2026-03-01T14:02:30Z") });
    const lines: string[] = [];
    const { changes, notes } = await fr24FlightChanges(store, ref, [f], src, [lookup], (l) => lines.push(l));
    expect(notes).toEqual([]);
    expect(changes.map((c) => c.op)).toEqual(["edit", "track", "facts"]);
    // The takeoff is the first point off the ground and the landing the first back on it, at each airport's time.
    expect(changes[0]).toMatchObject({ op: "edit", id: f.id, set: { registration: "N1001X", typeCode: "A21N", model: "A321-271NX", takeoffAt: "2026-03-01T09:02-05:00", landingAt: "2026-03-01T10:02-05:00" } });
    expect(changes[2]).toEqual({ op: "facts", flightId: f.id, facts });
    expect(readChanges(JSON.parse(JSON.stringify(changes)))).toEqual({ changes: JSON.parse(JSON.stringify(changes)) });
    expect(lines[0]).toBe("DL9001@2026-03-01: N1001X (A21N), Landed 10:05 AM.");
    // The log is not changed until the review.
    expect(store.get("flights", f.id)!.registration).toBeNull();

    expect(planChanges(store, ref, changes).changes.map((c) => c.status)).toEqual(["pending", "pending", "pending"]);
    expect(applyChanges(store, ref, changes, () => true, { fileName: "edit-made-up.json" })).toMatchObject({ applied: 3, skipped: 0 });
    const after = store.get("flights", f.id)!;
    expect(after).toMatchObject({ registration: "N1001X", takeoffAt: "2026-03-01T09:02-05:00" });
    expect(store.get("airframes", after.airframeId!)).toMatchObject({ msn: "99001", provisional: false });
    expect(store.all("tracks").map((t) => t.flightId)).toEqual([f.id]);
  });

  it("writes a flight that turned back as diverted to where it left, with its track and times there", async () => {
    const { store, flight } = aLog();
    const f = flight("2026-03-01");
    const src = source([row({ id: "200", status: "Diverted to BOS", track: false }), row({ id: "201", status: "Diverted to BOS" })], { "201": csvBack("2026-03-01T14:02:30Z") });
    const { changes, notes } = await fr24FlightChanges(store, ref, [f], src, [lookup], () => {});
    expect(notes).toEqual([]);
    expect(changes.map((c) => c.op)).toEqual(["edit", "track", "facts"]);
    expect(changes[0]).toMatchObject({ op: "edit", id: f.id, set: { divertedToAirportId: "ap_kbos", takeoffAt: "2026-03-01T09:02-05:00", landingAt: "2026-03-01T10:02-05:00" } });
  });

  it("adds the flight that flew again after a return, with the booking, its own aircraft, times, track and the seat given", async () => {
    const { store, flight } = aLog();
    const f = flight("2026-03-01");
    const AGAIN = "01JAGA1NAGA1NAGA1NAGA1NAGA";
    // The page lists the flight that flew again first: the booked flight is still the one that turned back.
    const rows = [row({ id: "202", registration: "N1002X", status: "Landed 6:05 PM" }), row({ id: "201", status: "Diverted to BOS" }), row({ id: "200", status: "Scheduled", track: false })];
    const tracks = { "201": csvBack("2026-03-01T14:02:30Z"), "202": csv("2026-03-01T22:02:30Z") };
    const lines: string[] = [];
    const { changes, notes } = await fr24FlightChanges(store, ref, [f], source(rows, tracks), [lookup], (l) => lines.push(l), { again: { seat: "14C" }, newId: () => AGAIN });
    expect(notes).toEqual([]);
    expect(changes.map((c) => c.op)).toEqual(["edit", "track", "facts", "again", "track"]);
    expect(changes[0]).toMatchObject({ op: "edit", id: f.id, set: { divertedToAirportId: "ap_kbos", registration: "N1001X" } });
    // Eight hours late, its track still fits: by its day, not the timetable it was late on.
    expect(changes[3]).toEqual({ op: "again", from: f.id, id: AGAIN, set: expect.objectContaining({ registration: "N1002X", typeCode: "A21N", model: "A321-271NX", seat: "14C", takeoffAt: "2026-03-01T17:02-05:00", landingAt: "2026-03-01T18:02-05:00" }) });
    expect(changes[4]).toMatchObject({ op: "track", flightId: AGAIN });
    expect(lines).toContain("DL9001@2026-03-01, flown again: N1002X (A21N), Landed 6:05 PM.");
    expect(readChanges(JSON.parse(JSON.stringify(changes)))).toEqual({ changes: JSON.parse(JSON.stringify(changes)) });

    expect(applyChanges(store, ref, changes, () => true, { fileName: "edit-made-up.json" })).toMatchObject({ applied: 5, skipped: 0 });
    const added = store.get("flights", AGAIN)!;
    expect(added).toMatchObject({ flightNumber: "DL9001", toAirportId: "ap_kjfk", divertedToAirportId: null, seat: "14C", departureScheduledAt: "2026-03-01T09:00-05:00", registration: "N1002X" });
    expect(store.all("tracks").map((t) => t.flightId).sort()).toEqual([AGAIN, f.id].sort());

    // Run again on either, each takes its own row, and neither adds the flight again.
    for (const [g, id] of [[store.get("flights", f.id)!, "201"], [added, "202"]] as const) {
      expect(fr24RowOf(rows, g, ref, { onward: g.id === AGAIN })?.id).toBe(id);
      const next = await fr24FlightChanges(store, ref, [g], source(rows, tracks), [lookup], () => {}, { newId: () => "01JNOTUSEDNOTUSEDNOTUSED00" });
      expect(next.changes.map((c) => c.op)).not.toContain("again");
    }
  });

  it("says so when --again finds no flight that flew again", async () => {
    const { store, flight } = aLog();
    const { changes, notes } = await fr24FlightChanges(store, ref, [flight("2026-03-01")], source([row()], { "100": csv("2026-03-01T14:02:30Z") }), [lookup], () => {}, { again: { seat: "14C" } });
    expect(changes.map((c) => c.op)).toEqual(["edit", "track", "facts"]);
    expect(notes).toEqual(["--again was not used: Flightradar24 shows no flight that turned back and flew again that day."]);
  });

  it("takes nothing of a flight whose row is missing, not landed, or whose track is another flight's, and the aircraft alone without a track", async () => {
    const { store, flight } = aLog();
    const [missing, scheduled, otherDay, noTrack] = [flight("2026-02-27"), flight("2026-03-02"), flight("2026-03-01"), flight("2026-03-03")];
    const rows = [row(), row({ id: "101", date: "2026-03-02", status: "Scheduled" }), row({ id: "103", date: "2026-03-03", registration: "N1002X" })];
    // The row of 1 March gives a track flown a week later: not this flight's.
    const src = source(rows, { "100": csv("2026-03-08T14:02:30Z") });
    const { changes, notes } = await fr24FlightChanges(store, ref, [missing, scheduled, otherDay, noTrack], src, [lookup], () => {});
    expect(src.read).toEqual(["DL9001"]);
    expect(notes).toEqual([
      "DL9001@2026-02-27: Flightradar24's page of DL9001 has no flight from BOS to JFK on 2026-02-27. Its history may not go back that far.",
      "DL9001@2026-03-02: Flightradar24 says “Scheduled”, so nothing was taken.",
      expect.stringMatching(/^DL9001@2026-03-01: the track Flightradar24 gave does not fit the flight \(.+\), so nothing was taken\.$/),
      "DL9001@2026-03-03: no track from Flightradar24 (no file came within 30 seconds). The takeoff and landing come from it, so they are left as they are.",
    ]);
    expect(changes).toEqual([expect.objectContaining({ op: "edit", id: noTrack.id, set: expect.objectContaining({ registration: "N1002X", typeCode: "A21N", model: "A321-271NX" }) })]);
    expect(Object.keys((changes[0] as { set: object }).set)).not.toContain("takeoffAt");
  });

  it("stops at a bot check and says how many flights were not looked up", async () => {
    const { store, flight } = aLog();
    const src: Fr24FlightSource = { ...source([], {}), rows: async () => ({ blocked: true }) };
    const flights: Flight[] = [flight("2026-03-01"), flight("2026-03-02")];
    const { changes, notes } = await fr24FlightChanges(store, ref, flights, src, [lookup], () => {});
    expect(changes).toEqual([]);
    expect(notes).toEqual(["Flightradar24 showed a bot check. Pass it in that Chrome window, then run again: 2 flights were not looked up."]);
  });
});
