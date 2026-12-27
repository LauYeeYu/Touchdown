import { describe, expect, it } from "vitest";
import { normaliseFlight, normaliseSighting, RefIndex } from "../src/index.ts";
import { airportList, airportSearchText, searchAirports, searchMatcher, shownAirports, sortAirports } from "../src/view/index.ts";
import { newStore, ref, refTables } from "./fixtures.ts";

function log() {
  const store = newStore();
  const fl = (from: string, to: string, takeoff: string, landing: string) =>
    store.insert("flights", normaliseFlight({ scheduledDate: takeoff.slice(0, 10), fromRaw: from, toRaw: to, takeoffAt: takeoff, landingAt: landing }, ref));
  fl("BOS", "JFK", "2025-03-01T08:00-05:00", "2025-03-01T09:10-05:00");
  fl("JFK", "LHR", "2025-03-01T18:00-05:00", "2025-03-02T06:00+00:00"); // a transit at JFK
  fl("LHR", "BOS", "2025-03-20T10:00+00:00", "2025-03-20T13:00-04:00");
  // Planned, still to come: counted nowhere.
  store.insert("flights", { ...normaliseFlight({ scheduledDate: "2099-06-01", fromRaw: "BOS", toRaw: "SEA" }, ref), planned: true });
  store.insert("sightings", normaliseSighting({ registrationRaw: "N1X", seenOn: "2025-04-01", airportRaw: "KBOS" }, ref));
  store.insert("sightings", normaliseSighting({ registrationRaw: "G-ABCD", seenOn: "2024-11-05", airportRaw: "EGLL" }, ref));
  return store;
}

describe("the airports list", () => {
  it("counts each airport's flights, transits and sightings over the whole log", () => {
    const rows = new Map(airportList(log(), ref).map((r) => [r.id, r]));
    expect([...rows.keys()].sort()).toEqual(["ap_egll", "ap_kbos", "ap_kjfk"]);
    expect(rows.get("ap_kjfk")).toMatchObject({ flights: 2, departures: 0, landings: 0, transits: 1, sightings: 0, first: "2025-03-01", last: "2025-03-01" });
    expect(rows.get("ap_kbos")).toMatchObject({ flights: 2, departures: 1, landings: 1, transits: 0, sightings: 1, first: "2025-03-01", last: "2025-04-01" });
    // A sighting before the first flight there is the first day there.
    expect(rows.get("ap_egll")).toMatchObject({ flights: 2, sightings: 1, first: "2024-11-05", last: "2025-03-20" });
  });

  it("sorts by flights, by the days there, by name and by country", () => {
    const rows = airportList(log(), ref);
    const ids = (order: Parameters<typeof sortAirports>[1]) => sortAirports(rows, order, ref).map((r) => r.id);
    // Two flights each: the sightings decide, then the last day there.
    expect(ids("count")).toEqual(["ap_kbos", "ap_egll", "ap_kjfk"]);
    expect(ids("last")).toEqual(["ap_kbos", "ap_egll", "ap_kjfk"]);
    expect(ids("first")).toEqual(["ap_egll", "ap_kbos", "ap_kjfk"]);
    expect(ids("country")[0]).toBe("ap_egll");
  });

  it("finds an airport by its codes, city and country, and any airport by the airport fields' search", () => {
    const lhr = ref.airport("ap_egll")!;
    const finds = (q: string) => searchMatcher(q)!(airportSearchText(lhr));
    expect(finds("egll")).toBe(true);
    expect(finds("london")).toBe(true);
    expect(finds("united kingdom")).toBe(true);
    expect(finds("paris")).toBe(false);
    expect(searchAirports(ref, "LHR")[0]?.id).toBe("ap_egll");
  });

  it("lists every airport with an IATA code under All, and searches every airport", () => {
    // Made up: an airfield without an IATA code.
    const withField = new RefIndex({ ...refTables, airports: [...refTables.airports, { id: "ap_egxx", icao: "EGXX", iata: null, name: "Example Airfield", city: "Exampleton", country: "GB", lat: 51, lon: -1, elevationFt: null, tz: "Europe/London" }] });
    const rows = airportList(log(), withField);
    expect(shownAirports(withField, rows, { all: false })).toEqual(rows);
    const all = shownAirports(withField, rows, { all: true });
    expect(all.map((r) => r.id).sort()).toEqual(refTables.airports.map((a) => a.id).sort());
    expect(all.find((r) => r.id === "ap_ksea")).toMatchObject({ flights: 0, sightings: 0, first: null });
    // A search out of every airport finds the airfield too, and in the log only the log's.
    expect(shownAirports(withField, rows, { all: true, search: "example" }).map((r) => r.id)).toEqual(["ap_egxx"]);
    expect(shownAirports(withField, rows, { all: false, search: "example" })).toEqual([]);
    expect(shownAirports(withField, rows, { all: true, search: "united states" }).map((r) => r.id).sort()).toEqual(["ap_katl", "ap_kbos", "ap_kjfk", "ap_ksea"]);
  });

  it("puts the log's airports first, those with the same figures by name, and a code searched whole before them", () => {
    const all = shownAirports(ref, airportList(log(), ref), { all: true });
    const ids = sortAirports(all, "count", ref).map((r) => r.id);
    expect(ids.slice(0, 3)).toEqual(["ap_kbos", "ap_egll", "ap_kjfk"]);
    // The rest, none of them visited, by name: Frankfurt, Hartsfield-Jackson Atlanta, Seattle, Shanghai, Tokyo.
    expect(ids.slice(3)).toEqual(["ap_eddf", "ap_katl", "ap_ksea", "ap_zspd", "ap_rjtt"]);
    expect(sortAirports(all, "count", ref, "SEA")[0]!.id).toBe("ap_ksea");
  });
});
