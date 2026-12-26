import { describe, expect, it } from "vitest";
import type { RefTableFile, RegistrationPrefix } from "../../core/src/ref/types.ts";
import { RefIndex } from "../../core/src/ref/index.ts";
import { loadRefTables, refSources } from "../src/index.ts";
import { loadAirfields } from "../src/airfields.ts";
import { loadRunways } from "../src/runways.ts";
import { airportMapCell, airportMapParts, decodeShape } from "../src/airportMaps.ts";
import { buildingKind, terminalLabel } from "../src/terminals.ts";
import fs from "node:fs";
import path from "node:path";
import { familyOrder } from "../src/curated/type-order.ts";
import { familyShapes, genericShape, ownBodies, shapeOf, typeShapes, undrawable } from "../src/curated/silhouettes.ts";
import { typeRoles } from "../src/curated/type-roles.ts";
import { comparisonWidths, widthArticles } from "../src/curated/fuselage-widths.ts";
import { loadTypeSpecs, loadTypeWikidata, loadTypeWikipedia, typeWikidataSource, typeWikipediaSource } from "../src/typeinfo.ts";
import airportsFile from "../data/airports.json" with { type: "json" };
import airfieldsFile from "../data/airfields.json" with { type: "json" };
import runwaysFile from "../data/runways.json" with { type: "json" };
import airportHistoryFile from "../data/airport_history.json" with { type: "json" };
import operatorsFile from "../data/operators.json" with { type: "json" };
import aircraftTypesFile from "../data/aircraft_types.json" with { type: "json" };
import familiesFile from "../data/families.json" with { type: "json" };
import modelPatternsFile from "../data/model_patterns.json" with { type: "json" };
import registrationPrefixesFile from "../data/registration_prefixes.json" with { type: "json" };
import typeWikidataFile from "../data/type_wikidata.json" with { type: "json" };
import typeWikipediaFile from "../data/type_wikipedia.json" with { type: "json" };

const ref = loadRefTables();

const expectedColumns: [RefTableFile, string, string[]][] = [
  [airportsFile, "airports", ["id", "icao", "iata", "name", "city", "country", "lat", "lon", "elevationFt", "tz"]],
  [airfieldsFile, "airfields", ["id", "icao", "iata", "name", "city", "country", "lat", "lon", "elevationFt", "tz"]],
  [operatorsFile, "operators", ["id", "icao", "iata", "name", "callsign", "country", "kind", "validFrom", "validTo"]],
  [aircraftTypesFile, "aircraft_types", ["designator", "manufacturer", "name", "familyId", "engineType", "engineCount", "wtc", "kind"]],
  [familiesFile, "families", ["id", "name", "manufacturer"]],
  [modelPatternsFile, "model_patterns", ["designator", "pattern", "example"]],
  [registrationPrefixesFile, "registration_prefixes", ["prefix", "country", "pattern"]],
  [runwaysFile as RefTableFile, "runways", ["airportId", "leIdent", "leLat", "leLon", "heIdent", "heLat", "heLon", "widthFt"]],
  [airportHistoryFile as RefTableFile, "airport_history", ["airportId", "until", "icao", "iata", "name", "city", "country", "lat", "lon", "elevationFt", "tz", "wikidata", "ourairports", "closed"]],
];

describe("table files", () => {
  it.each(expectedColumns)("%# has the expected header", (file, table, columns) => {
    expect(file.table).toBe(table);
    expect(file.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(file.sources.length).toBeGreaterThan(0);
    expect(file.columns).toEqual(columns);
    for (const row of file.rows) expect(row).toHaveLength(columns.length);
  });

  it("lists the ODC-By attribution", () => {
    expect(refSources().some((s) => s.includes("Mictronics") && s.includes("ODC-By"))).toBe(true);
  });
});

describe("model patterns", () => {
  const compiled = ref.modelPatterns.map((p) => ({ ...p, re: new RegExp(p.pattern) }));

  it("compile and match their own example", () => {
    for (const p of compiled) expect(p.re.test(p.example), `${p.designator} ${p.pattern} vs ${p.example}`).toBe(true);
  });

  it("match each example to one designator only", () => {
    for (const p of compiled) {
      const designators = [...new Set(compiled.filter((q) => q.re.test(p.example)).map((q) => q.designator))];
      expect(designators, `example ${p.example}`).toEqual([p.designator]);
    }
  });

  it("refer to known aircraft types", () => {
    const types = new Set(ref.aircraftTypes.map((t) => t.designator));
    for (const p of ref.modelPatterns) expect(types.has(p.designator), p.designator).toBe(true);
  });

  it("cover the common airliner types", () => {
    const covered = new Set(ref.modelPatterns.map((p) => p.designator));
    const airliners = [
      "A318", "A319", "A320", "A321", "A19N", "A20N", "A21N", "BCS1", "BCS3", "A306", "A310", "A332", "A333", "A338", "A339",
      "A343", "A346", "A359", "A35K", "A388", "B712", "B733", "B738", "B739", "B38M", "B39M", "B744", "B748", "B752", "B763",
      "B772", "B77W", "B779", "B788", "B789", "B78X", "E170", "E75L", "E75S", "E190", "E195", "E290", "E295", "CRJ2", "CRJ7",
      "CRJ9", "CRJX", "AT45", "AT76", "DH8D", "MD82", "MD90", "MD11",
    ];
    for (const d of airliners) expect(covered.has(d), d).toBe(true);
  });

  it("match model designations in the forms people write them", () => {
    const cases: [string, string][] = [
      ["A321-271NX", "A21N"],
      ["A321-273NY(XLR)", "A21N"],
      ["A330-343", "A333"],
      ["A350-941", "A359"],
      ["737-86N", "B738"],
      ["737-800", "B738"],
      ["737-8AS", "B738"],
      ["737-8K5", "B738"],
      ["737-900(ER)", "B739"],
      ["737-8", "B38M"],
      ["737-8200", "B38M"],
      ["777-36N(ER)", "B77W"],
      ["777-300(ER)", "B77W"],
      ["777-3FX(ER)", "B77W"],
      ["777F", "B77L"],
      ["767-300(ER)-BDSF", "B763"],
      ["787-9", "B789"],
      ["E175LR", "E75L"],
      ["E175LR", "E75S"],
      ["ERJ170-200LR", "E75L"],
      ["CRJ-900NG", "CRJ9"],
      ["DHC-8-402", "DH8D"],
    ];
    for (const [model, designator] of cases) {
      const res = ref.modelPatterns.filter((p) => p.designator === designator).map((p) => new RegExp(p.pattern));
      expect(res.some((re) => re.test(model)), `${model} -> ${designator}`).toBe(true);
    }
  });
});

describe("families and aircraft types", () => {
  it("every familyId exists in families", () => {
    const ids = new Set(ref.families.map((f) => f.id));
    for (const t of ref.aircraftTypes) if (t.familyId) expect(ids.has(t.familyId), `${t.designator} -> ${t.familyId}`).toBe(true);
  });

  it("every family has at least one type", () => {
    const used = new Set(ref.aircraftTypes.map((t) => t.familyId));
    for (const f of ref.families) expect(used.has(f.id), f.id).toBe(true);
  });

  it("uses the default grouping", () => {
    const family = (d: string) => ref.aircraftTypes.find((t) => t.designator === d)?.familyId;
    expect(family("A21N")).toBe("A320");
    expect(family("BCS3")).toBe("A220");
    expect(family("B38M")).toBe("B737");
    expect(family("E170")).toBe("E170");
    expect(family("E75L")).toBe("E175");
    expect(family("E295")).toBe("E195");
  });

  it("has unique designators and readable airliner names", () => {
    const designators = ref.aircraftTypes.map((t) => t.designator);
    expect(new Set(designators).size).toBe(designators.length);
    const a21n = ref.aircraftTypes.find((t) => t.designator === "A21N");
    expect(a21n).toMatchObject({ manufacturer: "Airbus", name: "A321neo", engineType: "jet", engineCount: 2, wtc: "M" });
    expect(ref.aircraftTypes.find((t) => t.designator === "A388")?.wtc).toBe("J");
  });
});

describe("type figures from Wikidata", () => {
  const rows = loadTypeWikidata();
  const roles = ["airliner", "business", "light", "helicopter", "military", "other"];
  const date = /^\d{4}(-\d{2}(-\d{2})?)?$/;

  it("has the expected header", () => {
    const file = typeWikidataFile as RefTableFile;
    expect(file.table).toBe("type_wikidata");
    expect(file.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(file.sources).toEqual(["Wikidata (wikidata.org), CC0"]);
    expect(file.columns).toEqual([
      "designator", "item", "revision", "label", "role", "lengthM", "spanM", "heightM", "mtowKg", "rangeKm", "cruiseKmh",
      "seatsMax", "engines", "firstFlight", "introduced", "built",
    ]);
    for (const row of file.rows) expect(row).toHaveLength(file.columns.length);
    expect(typeWikidataSource.sources).toEqual(file.sources);
  });

  it("has rows only for known designators, once each, in their order", () => {
    const order = new Map(ref.aircraftTypes.map((t, i) => [t.designator, i]));
    expect(rows.length).toBeGreaterThan(500);
    for (const r of rows) expect(order.has(r.designator), r.designator).toBe(true);
    const at = rows.map((r) => order.get(r.designator)!);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(new Set(at).size).toBe(at.length);
  });

  it("names an item and its revision, and a role from the set", () => {
    for (const r of rows) {
      expect(r.item, r.designator).toMatch(/^Q[1-9]\d*$/);
      expect(Number.isInteger(r.revision) && r.revision > 0, r.designator).toBe(true);
      if (r.role !== null) expect(roles, r.designator).toContain(r.role);
    }
  });

  it("has figures within plausible ranges", () => {
    const within = (v: number | null, lo: number, hi: number, what: string) => {
      if (v !== null) expect(v >= lo && v <= hi, `${what} ${v}`).toBe(true);
    };
    for (const r of rows) {
      within(r.lengthM, 1, 120, `${r.designator} length`);
      within(r.spanM, 1, 120, `${r.designator} span`);
      within(r.heightM, 0.5, 40, `${r.designator} height`);
      within(r.mtowKg, 50, 700_000, `${r.designator} MTOW`);
      within(r.rangeKm, 10, 45_000, `${r.designator} range`);
      within(r.cruiseKmh, 30, 3_700, `${r.designator} cruise`);
      within(r.seatsMax, 1, 1_000, `${r.designator} seats`);
      within(r.built, 1, 200_000, `${r.designator} built`);
      if (r.seatsMax !== null) expect(Number.isInteger(r.seatsMax), r.designator).toBe(true);
      if (r.built !== null) expect(Number.isInteger(r.built), r.designator).toBe(true);
    }
  });

  it("has dates as precise as known, from 1900", () => {
    for (const r of rows) {
      for (const d of [r.firstFlight, r.introduced]) {
        if (d === null) continue;
        expect(d, r.designator).toMatch(date);
        expect(d >= "1900", `${r.designator} ${d}`).toBe(true);
      }
    }
  });
});

describe("type figures from Wikipedia's specifications", () => {
  const rows = loadTypeWikipedia();
  const types = new Map(ref.aircraftTypes.map((t, i) => [t.designator, { type: t, at: i }]));

  it("has the expected header", () => {
    const file = typeWikipediaFile as RefTableFile;
    expect(file.table).toBe("type_wikipedia");
    expect(file.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(file.sources).toEqual(["English Wikipedia (en.wikipedia.org), figures from articles' specifications, CC BY-SA"]);
    expect(file.columns).toEqual(["designator", "article", "revision", "lengthM", "spanM", "heightM", "mtowKg"]);
    for (const row of file.rows) expect(row).toHaveLength(file.columns.length);
    expect(typeWikipediaSource.sources).toEqual(file.sources);
  });

  it("has rows only for type codes with a manufacturer, once each, in their order", () => {
    expect(rows.length).toBeGreaterThan(500);
    for (const r of rows) {
      expect(types.has(r.designator), r.designator).toBe(true);
      expect(types.get(r.designator)!.type.manufacturer, r.designator).not.toBe("");
    }
    const at = rows.map((r) => types.get(r.designator)!.at);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(new Set(at).size).toBe(at.length);
  });

  it("is only for the codes that the other figures leave without a length or a span", () => {
    const specs = new Map(loadTypeSpecs().map((r) => [r.designator, r]));
    const wikidata = new Map(loadTypeWikidata().map((r) => [r.designator, r]));
    for (const r of rows) {
      const length = specs.get(r.designator)?.lengthM ?? wikidata.get(r.designator)?.lengthM ?? null;
      const span = specs.get(r.designator)?.spanM ?? wikidata.get(r.designator)?.spanM ?? null;
      expect(length === null || span === null, r.designator).toBe(true);
    }
  });

  it("names an article and its revision, and gives a length or a span", () => {
    for (const r of rows) {
      expect(r.article.length, r.designator).toBeGreaterThan(0);
      expect(Number.isInteger(r.revision) && r.revision > 0, r.designator).toBe(true);
      expect(r.lengthM !== null || r.spanM !== null, r.designator).toBe(true);
    }
  });

  it("has figures within plausible ranges", () => {
    const within = (v: number | null, lo: number, hi: number, what: string) => {
      if (v !== null) expect(v >= lo && v <= hi, `${what} ${v}`).toBe(true);
    };
    for (const r of rows) {
      within(r.lengthM, 1, 120, `${r.designator} length`);
      within(r.spanM, 1, 120, `${r.designator} span`);
      within(r.heightM, 0.5, 40, `${r.designator} height`);
      within(r.mtowKg, 50, 700_000, `${r.designator} MTOW`);
      if (r.lengthM !== null && r.spanM !== null) within(r.lengthM / r.spanM, 0.2, 3.5, `${r.designator} length/span`);
    }
  });
});

describe("type codes by generation, then model", () => {
  const index = new RefIndex(ref);
  const codesOf = (familyId: string) => [...index.types.values()].filter((x) => x.familyId === familyId).map((x) => x.designator);

  it("lists every family with more than one code, each code once", () => {
    for (const fam of index.families.values()) {
      const codes = codesOf(fam.id);
      if (codes.length < 2) continue;
      expect(familyOrder[fam.id], fam.id).toBeDefined();
      expect([...familyOrder[fam.id]!].sort(), fam.id).toEqual([...codes].sort());
    }
  });

  it("names only families the reference data has", () => {
    for (const id of Object.keys(familyOrder)) expect(index.families.has(id), id).toBe(true);
  });
});

describe("fuselage widths from the comparison tables", () => {
  const index = new RefIndex(ref);
  const own = new Set(loadTypeSpecs().filter((s) => s.fuselageWidthM !== null).map((s) => s.designator));

  it("name a family, or a type without one, whose own figures give none", () => {
    for (const [key, w] of Object.entries(comparisonWidths)) {
      const codes = index.families.has(key) ? [...index.types.values()].filter((x) => x.familyId === key).map((x) => x.designator) : [key];
      expect(codes.length, key).toBeGreaterThan(0);
      if (!index.families.has(key)) expect(index.type(key)?.familyId ?? null, key).toBeNull();
      for (const c of codes) expect(own.has(c), `${key}: ${c} has its own`).toBe(false);
      expect(widthArticles[w.from], key).toBeGreaterThan(0);
      expect(w.widthM, key).toBeGreaterThan(1);
      expect(w.widthM, key).toBeLessThan(8);
    }
  });

  it("are not shared in a family of separate models, each one the reference data has", () => {
    for (const id of ownBodies) {
      expect(index.families.has(id), id).toBe(true);
      expect(comparisonWidths[id], id).toBeUndefined();
    }
  });
});

describe("a type's kind and role", () => {
  it("are read from the sources: helicopters, gyroplanes and tiltrotors among the landplanes", () => {
    const index = new RefIndex(ref);
    expect(index.type("H47")?.kind).toBe("helicopter");
    expect(index.type("V22")?.kind).toBe("tiltrotor");
    expect(index.type("A320")?.kind).toBe("landplane");
    expect(ref.aircraftTypes.filter((t) => t.kind === "helicopter").length).toBeGreaterThan(100);
  });

  it("are curated only for type codes the reference tables have, and not drawn where the generator cannot", () => {
    const index = new RefIndex(ref);
    for (const code of [...Object.keys(typeRoles), ...undrawable]) expect(index.type(code), code).toBeTruthy();
    expect(typeRoles.FC1).toBe("military");
  });
});

describe("a type without a family's shape", () => {
  const kind = (engineType: string, engineCount: number, wtc: string, role: string | null = null) => ({ engineType, engineCount, wtc, role });

  it("is drawn as its kind: engines, their count, its size and its role", () => {
    expect(genericShape(kind("turboshaft", 2, "M", "helicopter"))?.kind).toBe("helicopter");
    expect(genericShape(kind("jet", 2, "M", "military"))?.engines).toBeUndefined();
    // A military jet with an airliner's span is a transport (a Kawasaki C-1), drawn with its engines under the wing.
    expect(genericShape({ ...kind("jet", 2, "M", "military"), span: 30.6 })?.engines?.wing).toHaveLength(1);
    expect(genericShape(kind("jet", 4, "H"))?.engines?.wing).toHaveLength(2);
    expect(genericShape(kind("jet", 2, "L", "business"))?.engines?.rear).toBe(2);
    expect(genericShape(kind("piston", 4, "M", "military"))?.engines?.wing).toHaveLength(2);
    expect(genericShape(kind("piston", 1, "L"))?.engines).toBeUndefined();
    expect(genericShape(kind("piston", 1, "L", "other"))).toBeNull();
    expect(genericShape(kind("jet", 1, "L", "other"))?.engines).toBeUndefined();
    // A helicopter, a gyroplane and a tiltrotor by their kind in the types table, whatever their role.
    expect(genericShape({ ...kind("turboprop", 2, "M", "airliner"), kind: "helicopter" })?.kind).toBe("helicopter");
    expect(genericShape({ ...kind("piston", 1, "L", "light"), kind: "gyroplane" })?.gyro).toBe(true);
    expect(genericShape({ ...kind("turboprop", 2, "M", "helicopter"), kind: "tiltrotor" })?.engines?.wing).toEqual([1]);
    // One jet engine: on a business jet's back, else inside a trainer's or a fighter's fuselage.
    expect(genericShape(kind("jet", 1, "L", "business"))?.engines?.top).toBe(true);
    expect(genericShape(kind("jet", 1, "L", "light"))?.engines).toBeUndefined();
    // Eight jet engines: pods of two.
    expect(genericShape(kind("jet", 8, "H", "military"))?.engines?.paired).toBe(true);
    // A span of more than twice the length: a long, straight wing.
    expect(genericShape({ ...kind("jet", 1, "L", "light"), span: 18, length: 7 })?.sweep).toBe(0);
    expect(genericShape({ ...kind("jet", 1, "L", "light"), span: 18, length: 7 })?.stab.span).toBeLessThan(0.2);
  });

  it("leaves the curated families' checks as they are", () => {
    // A family checked is one compared with the real aircraft (G11). The H145's one code is drawn as the H145, with its
    // fenestron, as its figures are the H145's.
    for (const [id, f] of Object.entries(familyShapes)) expect(f.checked, id).toBe(true);
    expect(familyShapes.H145!.shape.fenestron).toBe(true);
  });

  it("gives a type without a family its own shape where it has one", () => {
    // Each is a type code of the reference tables in no family, so its own shape is the one it is drawn with.
    const index = new RefIndex(ref);
    for (const code of Object.keys(typeShapes)) {
      const type = index.type(code);
      expect(type, code).toBeTruthy();
      expect(type!.familyId, code).toBeNull();
      expect(shapeOf(null, code), code).toBeTruthy();
    }
    expect(shapeOf(null, "IL62")?.engines?.rear).toBe(4);
    expect(shapeOf(null, "H47")?.rotors).toBe("tandem");
    expect(shapeOf(null, "B52")?.engines?.paired).toBe(true);
    expect(shapeOf(null, "YK42")?.sweep).toBe(23);
    expect(shapeOf(null, "T144")?.wing.crank).toBeDefined();
    expect(shapeOf(null, "B738")).toBeNull();
  });
});

describe("airports", () => {
  it("have valid IANA time zones", () => {
    const zones = new Set(ref.airports.map((a) => a.tz));
    for (const tz of zones) expect(() => new Intl.DateTimeFormat(undefined, { timeZone: tz }), tz).not.toThrow();
  });

  it("have unique ids, ICAO codes and IATA codes", () => {
    const unique = (values: (string | null)[]) => {
      const present = values.filter((v): v is string => !!v);
      return new Set(present).size === present.length;
    };
    expect(unique(ref.airports.map((a) => a.id))).toBe(true);
    expect(unique(ref.airports.map((a) => a.icao))).toBe(true);
    expect(unique(ref.airports.map((a) => a.iata))).toBe(true);
  });

  it("include major airports with coordinates", () => {
    const lhr = ref.airports.find((a) => a.iata === "LHR");
    expect(lhr).toMatchObject({ id: "ap_egll", icao: "EGLL", country: "GB", tz: "Europe/London" });
    expect(lhr!.lat).toBeCloseTo(51.47, 1);
    for (const a of ref.airports) expect(Number.isFinite(a.lat) && Number.isFinite(a.lon), a.id).toBe(true);
  });
});

describe("airfields", () => {
  it("have an ICAO code, no IATA code and a valid time zone", async () => {
    const fields = await loadAirfields();
    expect(fields.length).toBeGreaterThan(5000);
    const zones = new Set(fields.map((a) => a.tz));
    for (const tz of zones) expect(() => new Intl.DateTimeFormat(undefined, { timeZone: tz }), tz).not.toThrow();
    for (const a of fields) {
      expect(a.icao, a.id).toMatch(/^[A-Z0-9]{4}$/);
      expect(a.id).toBe(`ap_${a.icao!.toLowerCase()}`);
      expect(a.iata).toBeNull();
      expect(Number.isFinite(a.lat) && Number.isFinite(a.lon), a.id).toBe(true);
    }
  });

  it("share no id or ICAO code with the airports", async () => {
    const fields = await loadAirfields();
    const taken = new Set(ref.airports.flatMap((a) => [a.id, a.icao]));
    expect(fields.filter((a) => taken.has(a.id) || taken.has(a.icao)).map((a) => a.id)).toEqual([]);
    expect(new Set(fields.map((a) => a.icao)).size).toBe(fields.length);
  });

  it("include small airfields that private flights use", async () => {
    const index = new RefIndex(ref);
    expect(index.airportByCode("EGLM")).toBeNull();
    index.addReferenceAirports(await loadAirfields());
    expect(index.airportByCode("EGLM")).toMatchObject({ id: "ap_eglm", country: "GB", tz: "Europe/London" });
  });
});

describe("runways", () => {
  it("belong to an airport, an airfield or a closed airport, near its position", async () => {
    const runways = await loadRunways();
    expect(runways.length).toBeGreaterThan(10000);
    const closed = (ref.airportHistory ?? []).filter((h) => h.closed).map((h) => ({ ...h, id: h.airportId }));
    const places = new Map([...ref.airports, ...(await loadAirfields()), ...closed].map((a) => [a.id, a]));
    const km = (lat1: number, lon1: number, lat2: number, lon2: number) => {
      const r = Math.PI / 180;
      const h = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
      return 6371 * 2 * Math.asin(Math.sqrt(h));
    };
    const far: string[] = [];
    for (const r of runways) {
      const a = places.get(r.airportId);
      expect(a, r.airportId).toBeDefined();
      // A runway's middle lies within the airport's grounds, or an earlier site's: the longest runways are about 5.5 km.
      const near = (p: { lat: number; lon: number }) => km(p.lat, p.lon, (r.leLat + r.heLat) / 2, (r.leLon + r.heLon) / 2) <= 10;
      if (!near(a!) && !(ref.airportHistory ?? []).some((h) => h.airportId === r.airportId && near(h))) far.push(`${r.airportId} ${r.leIdent}/${r.heIdent}`);
    }
    expect(far).toEqual([]);
  });

  it("give each end its designator", async () => {
    const jfk = (await loadRunways()).filter((r) => r.airportId === "ap_kjfk");
    expect(jfk.map((r) => `${r.leIdent}/${r.heIdent}`).sort()).toEqual(["04L/22R", "04R/22L", "13L/31R", "13R/31L"]);
    for (const r of jfk) expect(r.widthFt).toBeGreaterThanOrEqual(150);
  });
});

describe("airport history", () => {
  const history = ref.airportHistory ?? [];

  it("gives rows of airports in the tables, or of closed airports in no other table, each with a last day, a name and a position", async () => {
    const places = new Map([...ref.airports, ...(await loadAirfields())].map((a) => [a.id, a]));
    expect(history.length).toBeGreaterThan(20);
    for (const h of history) {
      const a = places.get(h.airportId);
      // A closed airport's last row stands for it, so it is in no other table, and has one row for each id.
      if (h.closed) expect(a, h.airportId).toBeUndefined();
      else expect(a, h.airportId).toBeDefined();
      expect(h.until, h.airportId).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(h.name.length).toBeGreaterThan(0);
      expect(Math.abs(h.lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(h.lon)).toBeLessThanOrEqual(180);
      if (a) expect(h.tz).toBe(a.tz);
      else expect(h.tz).toMatch(/^[A-Z][A-Za-z_]+\/[A-Za-z_/-]+$/);
    }
    const closedIds = history.filter((h) => h.closed).map((h) => h.airportId);
    expect(new Set(closedIds).size).toBe(closedIds.length);
  });

  it("knows the codes that moved to another airport, and closed airports with codes of their own", () => {
    const row = (id: string) => history.filter((h) => h.airportId === id).map((h) => `${h.until} ${h.iata} ${h.name}`);
    expect(row("ap_ltba")).toEqual(["2019-04-05 IST İstanbul Atatürk Airport"]);
    expect(row("ap_vtbd")).toEqual(["2006-09-27 BKK Don Mueang International Airport"]);
    expect(row("ap_otbd")).toEqual(["2014-05-26 DOH Doha International Airport"]);
    expect(row("ap_lgav")).toEqual(["2001-03-27 ATH Ellinikon International Airport"]);
    expect(row("ap_rjna")).toEqual(["2005-02-16 NGO Nagoya Airport / JASDF Komaki Air Base"]);
    // A code the new airport had only for a while (Istanbul Airport's ISL) is left out.
    expect(row("ap_ltfm")).toEqual([]);
    expect(history.filter((h) => h.closed).map((h) => `${h.airportId} ${h.until} ${h.iata}`)).toContain("ap_eddt 2020-11-08 TXL");
  });

  it("knows the airports that moved under their codes", () => {
    const site = (id: string) => history.filter((h) => h.airportId === id).map((h) => `${h.until} ${h.name}`);
    expect(site("ap_vhhh")).toEqual(["1998-07-05 Kai Tak Airport"]);
    expect(site("ap_kden")).toEqual(["1995-02-27 Stapleton International Airport"]);
    expect(site("ap_zbhh")).toEqual(["2026-11-25 Hohhot Baita International Airport"]);
    // Nanjing Lukou opened in 1997, but Wikidata knows it only to the year, and Dajiaochang closed for good years
    // later: no day to move on, so none.
    expect(site("ap_zsnj")).toEqual([]);
  });

  it("places a flight before the move at the earlier site, by the reference index", () => {
    const index = new RefIndex(ref);
    expect(index.airportOn("ap_vhhh", "1998-07-05")?.name).toBe("Kai Tak Airport");
    expect(index.airportOn("ap_vhhh", "1998-07-06")?.name).toBe(index.airport("ap_vhhh")?.name);
  });

  it("reads a code as it was on the day, by the reference index", () => {
    const index = new RefIndex(ref);
    expect(index.airportByCode("BKK", "2006-09-27")?.id).toBe("ap_vtbd");
    expect(index.airportByCode("BKK", "2006-09-28")?.id).toBe("ap_vtbs");
    expect(index.airportByCode("IST", "2015-05-01")?.id).toBe("ap_ltba");
    expect(index.airportByCode("IST", "2020-05-01")?.id).toBe("ap_ltfm");
    // The code Atatürk has now, as a source written later gives it for an old flight.
    expect(index.airportByCode("ISL", "2015-05-01")?.id).toBe("ap_ltba");
    expect(index.airportByCode("ATH", "1999-05-01")).toMatchObject({ id: "ap_lgav", name: "Ellinikon International Airport" });
    expect(index.airportByCode("TXL", "2015-05-01")).toMatchObject({ id: "ap_eddt", name: "Berlin Tegel Airport" });
    expect(index.airportByCode("TXL")?.id).toBe("ap_eddt");
    expect(index.airport("ap_eddt")?.country).toBe("DE");
  });
});

describe("airport maps", () => {
  const dir = path.join(import.meta.dirname, "../data/airport-maps");
  const read = (cell: string) => airportMapParts(JSON.parse(fs.readFileSync(path.join(dir, `${cell}.json`), "utf8")) as RefTableFile);

  it("names a cell by its south-west corner", () => {
    expect(airportMapCell(40.64, -73.78)).toBe("n40w076");
    expect(airportMapCell(-33.95, 151.18)).toBe("s36e148");
    expect(airportMapCell(0.5, 0.5)).toBe("n00e000");
  });

  it("reads Google's encoded polylines", () => {
    // The example in Google's description of the format.
    expect(decodeShape("_p~iF~ps|U_ulLnnqC_mqNvxq`@")).toEqual([
      [
        [-120.2, 38.5],
        [-120.95, 40.7],
        [-126.453, 43.252],
      ],
    ]);
  });

  it("keeps each airport's parts in the file of the cell its position lies in", async () => {
    const places = new Map([...ref.airports, ...(await loadAirfields())].map((a) => [a.id, a]));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(1000);
    for (const f of files.slice(0, 200)) {
      const cell = f.slice(0, -5);
      for (const p of read(cell)) {
        const a = places.get(p.airportId);
        expect(a, p.airportId).toBeDefined();
        expect(airportMapCell(a!.lat, a!.lon)).toBe(cell);
      }
    }
  });

  it("gives an airport its grounds, terminals, taxiways and gates", () => {
    const jfk = read(airportMapCell(40.64, -73.78)).filter((p) => p.airportId === "ap_kjfk");
    const kinds = new Set(jfk.map((p) => p.kind));
    for (const k of ["area", "apron", "terminal", "taxiway", "gate"]) expect(kinds.has(k as never), k).toBe(true);
    expect(jfk.filter((p) => p.kind === "area")).toHaveLength(1);
    // The grounds hold the airport's position.
    const ring = decodeShape(jfk.find((p) => p.kind === "area")!.shape)[0]!;
    const [lons, lats] = [ring.map((q) => q[0]), ring.map((q) => q[1])];
    expect(Math.min(...lons) < -73.78 && Math.max(...lons) > -73.78 && Math.min(...lats) < 40.64 && Math.max(...lats) > 40.64).toBe(true);
  });

  it("leaves unnamed a terminal known by no name a traveller would read", () => {
    const terminals = read(airportMapCell(47.45, -122.31)).filter((p) => p.airportId === "ap_ksea" && p.kind === "terminal");
    expect(terminals.length).toBeGreaterThan(3);
    expect(terminals.map((p) => p.ref)).not.toContain("IAF");
  });
});

describe("operators", () => {
  it("include the generic private owner", () => {
    expect(ref.operators.find((o) => o.id === "op_private")).toMatchObject({ kind: "private", icao: null, iata: null });
  });

  it("resolve common airlines by both codes", () => {
    const pairs = [
      "DL/DAL", "UA/UAL", "AA/AAL", "AS/ASA", "B6/JBU", "WN/SWA", "LH/DLH", "NH/ANA", "CA/CCA", "MU/CES", "CZ/CSN", "HU/CHH",
      "HO/DKH", "NS/HBH", "BA/BAW", "AF/AFR", "KL/KLM", "SQ/SIA", "CX/CPA", "EK/UAE", "QR/QTR", "AC/ACA", "EI/EIN", "HA/HAL",
      "OO/SKW", "YX/RPA", "MQ/ENY", "9E/EDV", "PT/PDT",
    ];
    for (const pair of pairs) {
      const [iata, icao] = pair.split("/");
      const active = ref.operators.filter((o) => o.iata === iata && !o.validTo);
      expect(active.map((o) => o.icao), pair).toEqual([icao]);
      expect(ref.operators.filter((o) => o.icao === icao), pair).toHaveLength(1);
    }
    expect(ref.operators.find((o) => o.icao === "EJA")?.kind).toBe("business");
  });

  it("give a reused code to the airline that held it on the day", () => {
    const index = new RefIndex(ref);
    const on = (code: string, day?: string) => index.operatorByCode(code, day)?.icao;
    expect([on("KA", "2012-05-01"), on("KA", "2024-05-01"), on("KA")]).toEqual(["HDA", "ANK", "ANK"]);
    expect([on("4U", "2015-05-01"), on("MI", "2015-05-01")]).toEqual(["GWI", "SLK"]);
    // Shared with an airline dated in between: the curated start dates and codes keep these right.
    expect([on("9E", "2010-05-01"), on("JM", "2014-06-01"), on("PT", "2010-05-01")]).toEqual(["EDV", "JMA", "PDT"]);
    // One Blue Air for 0B, with a date or without.
    expect([on("0B", "2015-05-01"), on("0B")]).toEqual(["BLA", "BLA"]);
  });

  it("give a code two airlines hold at once to the one from the route's countries", () => {
    const index = new RefIndex(ref);
    const rv = (countries?: string[]) => index.operatorByCode("RV", "2024-06-10", countries)?.icao;
    // Montréal to Toronto is Air Canada Rouge, Tehran to Mashhad Caspian Airlines. Without a route, as before.
    expect([rv(["CA"]), rv(["IR"]), rv(["CA", "US"]), rv()]).toEqual(["ROU", "CPN", "ROU", "CPN"]);
    // A date before Rouge began still gives Caspian, wherever.
    expect(index.operatorByCode("RV", "2010-05-01", ["CA"])?.icao).toBe("CPN");
  });

  it("have unique ids and valid codes", () => {
    const ids = ref.operators.map((o) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const o of ref.operators) {
      if (o.icao) expect(o.icao).toMatch(/^[A-Z]{3}$/);
      if (o.iata) expect(o.iata).toMatch(/^[A-Z0-9]{2}$/);
      if (o.country) expect(o.country).toMatch(/^[A-Z]{2}$/);
      if (o.validFrom && o.validTo) expect(o.validFrom <= o.validTo, o.id).toBe(true);
    }
  });
});

describe("registration prefixes", () => {
  const prefixes = ref.registrationPrefixes.map((p) => ({ ...p, re: new RegExp(p.pattern), bare: p.prefix.replace(/-/g, "") }));

  // Same rule as the core: try prefixes from the longest to the shortest, take the first whose
  // pattern matches the registration with the prefix's dash.
  function classify(input: string): RegistrationPrefix | null {
    const bare = input.toUpperCase().replace(/-/g, "");
    for (const p of [...prefixes].sort((a, b) => b.bare.length - a.bare.length)) {
      if (!bare.startsWith(p.bare)) continue;
      const dashAt = p.prefix.indexOf("-");
      const display = dashAt >= 0 ? bare.slice(0, dashAt) + "-" + bare.slice(dashAt) : bare;
      if (p.re.test(input.toUpperCase()) || p.re.test(display)) return p;
    }
    return null;
  }

  it("have patterns that compile and unique prefixes", () => {
    expect(prefixes.length).toBeGreaterThanOrEqual(120);
    expect(new Set(prefixes.map((p) => p.prefix)).size).toBe(prefixes.length);
    for (const p of prefixes) {
      expect(p.pattern.startsWith("^") && p.pattern.endsWith("$"), p.prefix).toBe(true);
      expect(p.country).toMatch(/^[A-Z]{2}$/);
    }
  });

  it("classify sample registrations, with or without the dash", () => {
    const samples: [string, string][] = [
      ["N123AB", "US"], ["B-1234", "CN"], ["B-18901", "TW"], ["B-HNR", "HK"], ["B-MAB", "MO"], ["D-ABCD", "DE"],
      ["G-EUPT", "GB"], ["JA801A", "JP"], ["HL7782", "KR"], ["C-FIVQ", "CA"], ["VH-OQA", "AU"], ["9V-SMA", "SG"],
      ["EI-DEI", "IE"], ["F-GSPA", "FR"], ["PH-BVA", "NL"], ["HB-JNA", "CH"], ["A6-EDA", "AE"], ["VT-ANA", "IN"],
      ["9M-MNA", "MY"], ["HS-TGA", "TH"], ["RP-C7772", "PH"], ["PK-GIA", "ID"], ["OE-LBA", "AT"], ["EC-MXV", "ES"],
      ["I-ADJM", "IT"], ["TC-JJA", "TR"], ["LN-RKF", "NO"], ["SE-RES", "SE"], ["OY-KBA", "DK"], ["OH-LWA", "FI"],
      ["SP-LRA", "PL"], ["CS-TUA", "PT"], ["XA-AMX", "MX"], ["PR-AXA", "BR"], ["LV-FNI", "AR"], ["CC-BGA", "CL"],
      ["ZS-SNA", "ZA"], ["ET-AOA", "ET"], ["4X-EKA", "IL"], ["SU-GCA", "EG"], ["RA-89001", "RU"], ["UR-PSA", "UA"],
      ["B-21QZ", "CN"], ["B-605K", "CN"], ["B-58201", "TW"], ["B-KPA", "HK"], ["VP-BJA", "BM"],
    ];
    for (const [reg, country] of samples) {
      expect(classify(reg)?.country, reg).toBe(country);
      expect(classify(reg.replace("-", ""))?.country, reg.replace("-", "")).toBe(country);
    }
  });

  it("reject malformed registrations", () => {
    for (const reg of ["N0123", "NI23AB", "N123456", "B-12345678", "C-ABCD", "D-ABC"]) expect(classify(reg), reg).toBeNull();
  });
});

describe("a terminal's name on the airport maps", () => {
  it("is its ref, short name or local name as tagged", () => {
    expect(terminalLabel({ ref: "5", name: "Terminal 5" })).toBe("5");
    expect(terminalLabel({ short_name: "T2", name: "Terminal 2" })).toBe("T2");
  });

  it("is not a building's number, which some airports tag as its ref", () => {
    expect(terminalLabel({ ref: "600", name: "Terminal 3" })).toBe("3");
    expect(terminalLabel({ ref: "222;223", name: "Pier A-Plus" })).toBe("Pier A-Plus");
    expect(terminalLabel({ ref: "192" })).toBeNull();
  });

  it("is the code a name in another script holds, else the number its English name ends in", () => {
    expect(terminalLabel({ name: "示例机场T3航站楼" })).toBe("T3");
    expect(terminalLabel({ name: "S1卫星厅", "name:en": "Satellite 1" })).toBe("S1");
    expect(terminalLabel({ name: "2号航站楼", "name:en": "Terminal 2" })).toBe("2");
    expect(terminalLabel({ name: "Example Airport terminal 4" })).toBe("4");
  });

  it("belongs to a terminal, a satellite or a pier, by the words of its names", () => {
    expect(buildingKind({ name: "2号航站楼", "name:en": "Terminal 2" })).toBe("terminal");
    expect(buildingKind({ name: "S1卫星厅", "name:en": "Satellite 1" })).toBe("satellite");
    expect(buildingKind({ name: "S2卫星厅" })).toBe("satellite");
    expect(buildingKind({ name: "Concourse E - Satellite" })).toBe("satellite");
    expect(buildingKind({ name: "Terminal 1 Flugsteig A", ref: "208" })).toBe("pier");
    expect(buildingKind({ name: "B-pier" })).toBe("pier");
    expect(buildingKind({ name: "Concourse A" })).toBe("pier");
    expect(buildingKind({ name: "Remote Boarding Hall" })).toBe("terminal");
    expect(buildingKind({})).toBe("terminal");
  });

  it("is the name itself without either, and none for a name left out", () => {
    expect(terminalLabel({ name: "航站楼", "name:en": "Terminal Building" })).toBe("航站楼");
    expect(terminalLabel({ name: "Arrivals Hall" })).toBe("Arrivals Hall");
    expect(terminalLabel({ short_name: "IAF", name: "International Arrivals Facility" }, ["IAF"])).toBeNull();
    expect(terminalLabel({})).toBeNull();
  });
});
