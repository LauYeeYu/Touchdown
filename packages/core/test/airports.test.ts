import { describe, expect, it } from "vitest";
import { airportName, applyFix, checkAll, cityName, flightAirport, greatCircleKm, logNeedsMoreAirports, nearestAirport, normaliseFlight, parsePosition, refOverridesOf, RefIndex, saveFlight, saveOwnAirport, saveSighting, showRefNames, fitTrack, type Airport, type Flight } from "../src/index.ts";
import { earlierSiteLines, shortAirport } from "../src/view/index.ts";
import { newStore, refTables } from "./fixtures.ts";

// Airfields as the small-airfield table has them (real public facts); every flight and sighting here is made up.
const airfields: Airport[] = [
  { id: "ap_eglm", icao: "EGLM", iata: null, name: "White Waltham Airfield", city: "Maidenhead", country: "GB", lat: 51.5008, lon: -0.77444, elevationFt: 131, tz: "Europe/London" },
  { id: "ap_egtf", icao: "EGTF", iata: null, name: "Fairoaks Airport", city: "Chobham", country: "GB", lat: 51.3481, lon: -0.5589, elevationFt: 80, tz: "Europe/London" },
];
const farm = { code: "XFRM", name: "Example Farm Strip", city: "Exampleton", country: "GB", lat: 51.6, lon: -1.2, tz: "Europe/London" };

describe("positions", () => {
  it("read decimal degrees, with or without hemisphere letters", () => {
    expect(parsePosition("51.5008, -0.77444")).toEqual({ lat: 51.5008, lon: -0.77444 });
    expect(parsePosition("51.5008 -0.77444")).toEqual({ lat: 51.5008, lon: -0.77444 });
    expect(parsePosition("51.5008° N, 0.77444° W")).toEqual({ lat: 51.5008, lon: -0.77444 });
    expect(parsePosition("N51.5008 W0.77444")).toEqual({ lat: 51.5008, lon: -0.77444 });
    expect(parsePosition("33.9° S, 151.2° E")).toEqual({ lat: -33.9, lon: 151.2 });
  });

  it("read degrees, minutes and seconds, in the order the letters give", () => {
    expect(parsePosition(`51°30'03"N 0°46'28"W`)).toEqual({ lat: 51.50083, lon: -0.77444 });
    expect(parsePosition("51°30′03″N 0°46′28″W")).toEqual({ lat: 51.50083, lon: -0.77444 });
    expect(parsePosition(`0°46'28"W 51°30'03"N`)).toEqual({ lat: 51.50083, lon: -0.77444 });
  });

  it("refuse what is not a position", () => {
    for (const text of ["", "51.5", "51.5 0.7 3", "White Waltham", "91, 0", "10, 181", "51 N 52 S", "-51 N, 0 W", `51°75'N 0°W`]) expect(parsePosition(text), text).toBeNull();
  });
});

describe("airports beyond the tables shipped", () => {
  it("are added to the index later, under the user's own", () => {
    const store = newStore();
    const own = saveOwnAirport(store, new RefIndex(refTables), { ...farm, code: "EGLM", name: "My strip" }).row;
    const ref = new RefIndex(refTables, refOverridesOf(store));
    expect(ref.airportByCode("EGTF")).toBeNull();
    ref.addReferenceAirports(airfields);
    expect(ref.airportByCode("EGTF")?.name).toBe("Fairoaks Airport");
    // The user's own keeps the code: a reference airfield with the same code stays under it.
    expect(ref.airportByCode("EGLM")?.name).toBe("My strip");
    expect(ref.isOwnAirport(own.id)).toBe(true);
    // Without it, the reference airfield is back.
    ref.setUserOverrides({});
    expect(ref.airportByCode("EGLM")?.name).toBe("White Waltham Airfield");
    expect(ref.isOwnAirport(own.id)).toBe(false);
  });

  it("are needed by a log with a code or an id the index lacks", () => {
    const ref = new RefIndex(refTables);
    const store = newStore();
    saveFlight(store, ref, { scheduledDate: "2025-05-01", fromRaw: "LHR", toRaw: "JFK" });
    expect(logNeedsMoreAirports(store, ref)).toBe(false);
    saveSighting(store, ref, { seenOn: "2025-05-02", airportRaw: "EGTF", registrationRaw: "G-ABCD" });
    expect(logNeedsMoreAirports(store, ref)).toBe(true);
    ref.addReferenceAirports(airfields);
    // Saved before the airfields were loaded: the code is known now, the sighting not linked yet.
    expect(logNeedsMoreAirports(store, ref)).toBe(false);

    // Linked to an airfield, read by an index without the airfields.
    const linked = saveFlight(store, ref, { scheduledDate: "2025-05-03", fromRaw: "EGLM", toRaw: "LHR" }).row;
    expect(linked.fromAirportId).toBe("ap_eglm");
    const fresh = new RefIndex(refTables);
    expect(logNeedsMoreAirports(store, fresh)).toBe(true);
  });

  it("give the nearest airport for a position", () => {
    const ref = new RefIndex(refTables);
    ref.addReferenceAirports(airfields);
    expect(nearestAirport(ref, 51.49, -0.7)?.id).toBe("ap_eglm");
    expect(nearestAirport(ref, 40.7, -74)?.id).toBe("ap_kjfk");
  });
});

describe("the user's own airports", () => {
  it("link the records with their code, and get times a zone", () => {
    const ref = new RefIndex(refTables);
    const store = newStore();
    const a = saveFlight(store, ref, { scheduledDate: "2025-06-01", fromRaw: "xfrm", toRaw: "LHR" }).row;
    const b = saveSighting(store, ref, { seenOn: "2025-06-02", airportRaw: "XFRM", registrationRaw: "G-ABCD" }).row;
    const other = saveFlight(store, ref, { scheduledDate: "2025-06-03", fromRaw: "Farm", toRaw: "LHR" }).row;
    expect(checkAll(store, ref).filter((f) => f.ruleId === "V-AIRPORT-KNOWN")).toHaveLength(3);

    const r = saveOwnAirport(store, ref, farm, { raw: "Farm" });
    expect(r.row).toMatchObject({ icao: "XFRM", iata: null, name: "Example Farm Strip", tz: "Europe/London" });
    const id = r.row.id;
    expect(r.linked).toBe(3);
    expect(r.message).toBe("Saved XFRM and linked 3 entries to it.");
    expect(store.get("flights", a.id)?.fromAirportId).toBe(id);
    expect(store.get("sightings", b.id)?.airportId).toBe(id);
    expect(store.get("flights", other.id)?.fromAirportId).toBe(id);
    expect(store.all("record_history").map((h) => h.recordId).sort()).toEqual([a.id, b.id, other.id].sort());
    expect(checkAll(store, ref).filter((f) => f.ruleId === "V-AIRPORT-KNOWN")).toEqual([]);

    // A time at it is stored with its UTC offset now.
    const timed = saveFlight(store, ref, { scheduledDate: "2025-07-01", fromRaw: "XFRM", toRaw: "LHR", takeoffAt: "2025-07-01T10:00+01:00" }).row;
    expect(timed.fromAirportId).toBe(id);
  });

  it("change in place, by id or by code", () => {
    const ref = new RefIndex(refTables);
    const store = newStore();
    const first = saveOwnAirport(store, ref, farm).row;
    const again = saveOwnAirport(store, ref, { ...farm, name: "Example Farm" }, { id: first.id });
    expect(again.row.id).toBe(first.id);
    expect(again.message).toBe("Saved XFRM.");
    expect(ref.airportByCode("XFRM")?.name).toBe("Example Farm");
    expect(saveOwnAirport(store, ref, { ...farm, code: "xfrm", name: "Farm" }).row.id).toBe(first.id);
    expect(store.all("airport_overrides")).toHaveLength(1);

    // A new code for it: the old one no longer finds it.
    saveOwnAirport(store, ref, { ...farm, code: "XFRN" }, { id: first.id });
    expect(ref.airportByCode("XFRN")?.id).toBe(first.id);
    expect(ref.airportByCode("XFRM")).toBeNull();
    // A three-letter code is an IATA code.
    expect(saveOwnAirport(store, ref, { ...farm, code: "XFM" }).row).toMatchObject({ icao: null, iata: "XFM" });
  });

  it("are left out while they lack a position or a time zone", () => {
    const store = newStore();
    store.insert("airport_overrides", { icao: "XNOP", name: "No position", tz: "Europe/London" });
    store.insert("airport_overrides", { icao: "XNOZ", name: "No zone", lat: 51, lon: 0 });
    expect(refOverridesOf(store).airports).toEqual([]);
  });
});

describe("unknown airport codes", () => {
  it("offer to link the records once the code is known", () => {
    const ref = new RefIndex(refTables);
    const store = newStore();
    const a = saveFlight(store, ref, { scheduledDate: "2025-05-01", flightNumber: "G-ABCD", fromRaw: "EGTF", toRaw: "LHR" }).row;
    const b = saveFlight(store, ref, { scheduledDate: "2025-05-02", fromRaw: "LHR", toRaw: "egtf" }).row;
    const unknown = checkAll(store, ref).filter((f) => f.ruleId === "V-AIRPORT-KNOWN");
    expect(unknown.map((f) => f.fixes.length)).toEqual([0, 0]);
    expect(unknown[0]!.message).toContain("airport code EGTF is not known");

    ref.addReferenceAirports(airfields);
    const known = checkAll(store, ref).filter((f) => f.ruleId === "V-AIRPORT-KNOWN");
    expect(known).toHaveLength(2);
    expect(known[0]!.message).toContain("was not known when the entry was saved");
    // The same finding as before, so an earlier choice about it still holds.
    expect(known[0]!.fingerprint).toBe(unknown[0]!.fingerprint);
    const fix = known[0]!.fixes[0]!;
    expect(fix).toMatchObject({ field: "fromAirportId", value: "ap_egtf", airportCode: "EGTF", label: "Use Fairoaks Airport (EGTF)" });

    // One fix links every record with the code.
    expect(applyFix(store, ref, fix).message).toBe("Linked 2 entries to EGTF.");
    expect(store.get("flights", a.id)?.fromAirportId).toBe("ap_egtf");
    expect(store.get("flights", b.id)?.toAirportId).toBe("ap_egtf");
    expect(checkAll(store, ref).filter((f) => f.ruleId === "V-AIRPORT-KNOWN")).toEqual([]);
  });
});

// Made up: Boston's airport moved from an older field, under the same ICAO code, with another IATA code there.
describe("airport history", () => {
  const oldField = { airportId: "ap_kbos", until: "2001-06-30", icao: "KBOS", iata: "BOX", name: "Old Example Field", city: "Boston", country: "US", lat: 42.0, lon: -71.6, elevationFt: 50, tz: "America/New_York", wikidata: null, ourairports: null };
  const history = new RefIndex({ ...refTables, airportHistory: [oldField] });
  const flight = (day: string) => ({ fromAirportId: "ap_kjfk", toAirportId: "ap_kbos", divertedToAirportId: null, takeoffAt: null, scheduledDate: day });

  it("gives an airport as it was on a day, its last day at the earlier site included", () => {
    expect(history.airportOn("ap_kbos", "2001-06-30")).toMatchObject({ id: "ap_kbos", name: "Old Example Field", iata: "BOX", lat: 42.0, until: "2001-06-30" });
    expect(history.airportOn("ap_kbos", "2001-07-01")).toBe(history.airport("ap_kbos"));
    expect(history.airportOn("ap_kbos", null)).toBe(history.airport("ap_kbos"));
    expect(history.earlierSites("ap_kbos")).toEqual([oldField]);
  });

  it("finds an airport by a code on a day: the earlier site's own code, its code then, and a code no airport has now", () => {
    expect(history.airportByCode("BOX", "1999-05-01")).toMatchObject({ id: "ap_kbos", name: "Old Example Field" });
    expect(history.airportByCode("KBOS", "1999-05-01")).toMatchObject({ id: "ap_kbos", name: "Old Example Field" });
    expect(history.airportByCode("BOS", "2010-05-01")).toBe(history.airport("ap_kbos"));
    expect(history.airportByCode("BOX")).toMatchObject({ id: "ap_kbos", until: "2001-06-30" });
    expect(history.airportByCode("BOS")).toBe(history.airport("ap_kbos"));
  });

  it("places, names and measures a flight before the move at the earlier site", () => {
    const before = greatCircleKm(flight("2000-01-01"), history)!;
    const after = greatCircleKm(flight("2002-01-01"), history)!;
    expect(Math.round(before)).not.toBe(Math.round(after));
    expect(flightAirport(history, flight("2000-01-01"), "ap_kbos")?.name).toBe("Old Example Field");
    expect(shortAirport(flightAirport(history, flight("2000-01-01"), "ap_kbos"), history)).toBe("Boston Old Example Field");
  });

  it("counts a track that lands at the earlier site as reaching the airport", () => {
    const start = Date.UTC(2000, 0, 1, 15) / 1000;
    const [a, b] = [refTables.airports.find((x) => x.id === "ap_kjfk")!, oldField];
    const points = Array.from({ length: 30 }, (_, i) => ({ t: start + i * 300, lat: a.lat + ((b.lat - a.lat) * i) / 29, lon: a.lon + ((b.lon - a.lon) * i) / 29, altitudeFt: 20000, groundSpeedKt: 300, headingDeg: 45 }));
    const f = { ...flight("2000-01-01"), landingAt: null, departureScheduledAt: null, arrivalScheduledAt: null } as unknown as Flight;
    expect(fitTrack(points, f, history)).toMatchObject({ coverage: "complete" });
    expect(fitTrack(points, f, new RefIndex(refTables))).toMatchObject({ coverage: "partial" });
  });

  it("matches an imported code to the airport that had it on the flight's date", () => {
    expect(normaliseFlight({ scheduledDate: "2000-01-01", fromRaw: "JFK", toRaw: "BOX" }, history).toAirportId).toBe("ap_kbos");
  });

  it("shows an earlier site's own names in another language, and the airport's place", () => {
    showRefNames({ airports: { ap_kbos: ["波士顿洛根国际机场", "波士顿"], "ap_kbos@2001-06-30": ["旧示例机场", null] }, operators: {} });
    try {
      const site = history.airportOn("ap_kbos", "2000-01-01")!;
      expect(airportName(site)).toBe("旧示例机场");
      expect(cityName(site)).toBe("波士顿");
      expect(airportName(history.airport("ap_kbos")!)).toBe("波士顿洛根国际机场");
    } finally {
      showRefNames(null);
    }
  });

  it("says on the airport's page where it was", () => {
    expect(earlierSiteLines(history, "ap_kbos")).toEqual([expect.stringMatching(/^Until 30 Jun 2001, the airport was Old Example Field\s\(BOX\), \d+\s*km from here\.$/)]);
    expect(earlierSiteLines(history, "ap_kjfk")).toEqual([]);
  });

  it("leaves the user's own airport as they gave it", () => {
    const own = new RefIndex({ ...refTables, airportHistory: [oldField] }, { airports: [{ ...refTables.airports.find((a) => a.id === "ap_kbos")!, name: "My Boston" }] });
    expect(own.airportOn("ap_kbos", "2000-01-01")?.name).toBe("My Boston");
    expect(own.earlierSites("ap_kbos")).toEqual([]);
  });
});

// Made up: Seattle's code was an older field's until it moved to the airport that has it now, and a closed field with a
// code of its own is in no other table.
describe("codes that moved, and closed airports", () => {
  const field: Airport = { id: "ap_kxof", icao: "KXOF", iata: "XOF", name: "Example Old Field", city: "Seattle", country: "US", lat: 47.53, lon: -122.3, elevationFt: 21, tz: "America/Los_Angeles" };
  const tables = { ...refTables, airports: [...refTables.airports, field] };
  const hadSea = { airportId: "ap_kxof", until: "1999-12-31", icao: "KXOF", iata: "SEA", name: field.name, city: field.city, country: "US", lat: field.lat, lon: field.lon, elevationFt: 21, tz: field.tz, wikidata: null, ourairports: null };
  const closed = { airportId: "ap_kzcf", until: "2010-05-31", icao: "KZCF", iata: "ZCF", name: "Example Closed Field", city: "Boston", country: "US", lat: 42.2, lon: -71.2, elevationFt: 90, tz: "America/New_York", wikidata: null, ourairports: null, closed: true };
  const ref = new RefIndex({ ...tables, airportHistory: [hadSea, closed] });

  it("finds the airport that had a code on a day, and the one that has it now", () => {
    expect(ref.airportByCode("SEA", "1999-06-01")).toMatchObject({ id: "ap_kxof", iata: "SEA", until: "1999-12-31" });
    expect(ref.airportByCode("SEA", "2000-01-01")?.id).toBe("ap_ksea");
    expect(ref.airportByCode("SEA")?.id).toBe("ap_ksea");
    // A source that writes an old flight with the code the airport has now, as myFR24's export does, still finds it.
    expect(ref.airportByCode("XOF", "1999-06-01")?.id).toBe("ap_kxof");
    expect(normaliseFlight({ scheduledDate: "1999-06-01", fromRaw: "SEA", toRaw: "JFK" }, ref).fromAirportId).toBe("ap_kxof");
  });

  it("knows a closed airport by its id and its code, and says on its page when it closed", () => {
    expect(ref.airport("ap_kzcf")).toMatchObject({ name: "Example Closed Field", iata: "ZCF", until: "2010-05-31" });
    expect(ref.airportByCode("ZCF", "2005-01-01")?.id).toBe("ap_kzcf");
    expect(ref.airportByCode("ZCF")?.id).toBe("ap_kzcf");
    expect(ref.earlierSites("ap_kzcf")).toEqual([]);
    expect(earlierSiteLines(ref, "ap_kzcf")).toEqual(["The airport was open until 31 May 2010."]);
    expect(earlierSiteLines(ref, "ap_kxof")).toEqual(["Until 31 Dec 1999, the airport's code was SEA."]);
    const store = newStore();
    saveFlight(store, ref, { scheduledDate: "2005-01-01", fromRaw: "ZCF", toRaw: "JFK" });
    expect(store.all("flights")[0]!.fromAirportId).toBe("ap_kzcf");
    expect(logNeedsMoreAirports(store, ref)).toBe(false);
  });

  it("lets the user's own airport with the code come first", () => {
    const own = new RefIndex({ ...tables, airportHistory: [hadSea, closed] }, { airports: [{ ...field, id: "01OWNFIELD", icao: null, iata: "ZCF", name: "My Field" }] });
    expect(own.airportByCode("ZCF", "2005-01-01")?.name).toBe("My Field");
  });

  it("offers to link the airport that had the code on the record's day, on that record only", () => {
    // Saved before the table knew the move: SEA linked to the airport that has it now.
    const store = newStore();
    const before = new RefIndex(tables);
    const old = saveFlight(store, before, { scheduledDate: "1999-06-01", fromRaw: "SEA", toRaw: "JFK" }).row;
    const later = saveFlight(store, before, { scheduledDate: "2005-06-01", fromRaw: "SEA", toRaw: "JFK" }).row;
    saveFlight(store, before, { scheduledDate: "1999-07-01", fromRaw: "XOF", toRaw: "JFK" });
    expect(old.fromAirportId).toBe("ap_ksea");

    const found = checkAll(store, ref).filter((f) => f.ruleId === "V-AIRPORT-DAY");
    expect(found).toHaveLength(1);
    expect(found[0]!.records).toEqual([{ table: "flights", id: old.id }]);
    expect(found[0]!.message).toContain("is linked to Seattle-Tacoma International, but SEA was the code of Example Old Field that day");
    const fix = found[0]!.fixes[0]!;
    expect(fix).toMatchObject({ field: "fromAirportId", value: "ap_kxof", label: "Use Example Old Field (KXOF)" });
    expect(fix.airportCode).toBeUndefined();

    applyFix(store, ref, fix);
    expect(store.get("flights", old.id)?.fromAirportId).toBe("ap_kxof");
    expect(store.get("flights", later.id)?.fromAirportId).toBe("ap_ksea");
    expect(checkAll(store, ref).filter((f) => f.ruleId === "V-AIRPORT-DAY")).toEqual([]);
  });

  it("leaves a record linked to another airport, or to the user's own", () => {
    const store = newStore();
    const f = saveFlight(store, new RefIndex(tables), { scheduledDate: "1999-06-01", fromRaw: "SEA", toRaw: "JFK" }).row;
    store.update("flights", f.id, { fromAirportId: "ap_kbos" });
    expect(checkAll(store, ref).filter((x) => x.ruleId === "V-AIRPORT-DAY")).toEqual([]);
  });
});
