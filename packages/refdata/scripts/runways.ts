// The runways of the airports and airfields in the reference tables (docs/13, "Runways"): OurAirports' runways.csv
// (public domain), both ends' positions and designators and the width, for each open runway whose ends both have a
// position near its airport. A flight's globe draws them once it is zoomed in on an airport, under the taxiing of its recorded track.
// An airport's earlier site (data/airport_history.json, docs/13, "Airport history") that OurAirports keeps as a closed
// airport has its runways too, closed now, where they were, so a flight from before the move lands on one.
// Written to data/runways.json, which the app loads only then. Run with `npm run build-runways -w @touchdown/refdata`
// after `build-data`, since it reads the tables that writes and the airports file it downloaded.
//
//   npx tsx packages/refdata/scripts/runways.ts            reuse files in packages/refdata/.cache
//   npx tsx packages/refdata/scripts/runways.ts --refresh  download runways.csv again

import fs from "node:fs";
import path from "node:path";
import type { RefTableFile, Runway } from "../../core/src/ref/types.ts";
import { cached, compare, dataDir, distanceKm, parseCsvRecords, writeTable } from "./lib.ts";

const URL = "https://davidmegginson.github.io/ourairports-data/runways.csv";
const ATTRIBUTION = "OurAirports (ourairports.com), public domain";
const COLUMNS = ["airportId", "leIdent", "leLat", "leLon", "heIdent", "heLat", "heLon", "widthFt"] as const satisfies readonly (keyof Runway)[];

/** A code, when it has the given form. As scripts/airports.ts reads them. */
const code = (v: string | undefined, form: RegExp): string | null => {
  const s = (v ?? "").trim().toUpperCase();
  return form.test(s) ? s : null;
};

const round5 = (x: number) => Math.round(x * 1e5) / 1e5;

/** No runway's middle lies further than this from its airport's position: the longest runways are about 5.5 km. */
const MAX_FROM_AIRPORT_KM = 10;

async function main() {
  const refresh = process.argv.includes("--refresh");
  const version = new Date().toISOString().slice(0, 10);
  const runwaysCsv = (await cached("ourairports-runways.csv", URL, refresh)).toString("utf8");
  // The airports file build-data read, for the id each airport has in the tables.
  const airportsCsv = (await cached("ourairports-airports.csv", "https://davidmegginson.github.io/ourairports-data/airports.csv", false)).toString("utf8");

  // The tables' airports, by id, with the position each was given: an OurAirports airport is the one in the tables
  // only when both match, since several of its rows can share a code.
  const placed = new Map<string, { lat: number; lon: number }>();
  for (const name of ["airports", "airfields"]) {
    const file = JSON.parse(fs.readFileSync(path.join(dataDir, `${name}.json`), "utf8")) as RefTableFile;
    const at = (c: string) => file.columns.indexOf(c);
    for (const r of file.rows) placed.set(r[at("id")] as string, { lat: r[at("lat")] as number, lon: r[at("lon")] as number });
  }
  // The earlier sites OurAirports keeps as closed airports, by their ident there.
  const history = JSON.parse(fs.readFileSync(path.join(dataDir, "airport_history.json"), "utf8")) as RefTableFile;
  const hAt = (c: string) => history.columns.indexOf(c);
  const sites = new Map(history.rows.filter((r) => r[hAt("ourairports")]).map((r) => [r[hAt("ourairports")] as string, { airportId: r[hAt("airportId")] as string, lat: r[hAt("lat")] as number, lon: r[hAt("lon")] as number }]));
  const siteOf = new Map<string, { airportId: string; lat: number; lon: number }>();
  const idOf = new Map<string, string>();
  for (const r of parseCsvRecords(airportsCsv)) {
    const site = sites.get((r.ident ?? "").trim());
    if (site && r.type === "closed") siteOf.set(r.id ?? "", site);
    const icao = code(r.icao_code, /^[A-Z0-9]{4}$/) ?? code(r.gps_code, /^[A-Z]{4}$/);
    const id = `ap_${(icao ?? (r.ident ?? "").trim().toUpperCase()).toLowerCase()}`;
    const p = placed.get(id);
    if (p && p.lat === round5(Number(r.latitude_deg)) && p.lon === round5(Number(r.longitude_deg))) idOf.set(r.id ?? "", id);
  }

  const rows: Runway[] = [];
  let unplaced = 0;
  const misplaced: string[] = [];
  for (const r of parseCsvRecords(runwaysCsv)) {
    const site = siteOf.get(r.airport_ref ?? "");
    const airportId = idOf.get(r.airport_ref ?? "") ?? site?.airportId;
    if (!airportId || (r.closed === "1" && !site)) continue;
    const [leLat, leLon, heLat, heLon] = [r.le_latitude_deg, r.le_longitude_deg, r.he_latitude_deg, r.he_longitude_deg].map((v) => (v ? Number(v) : NaN));
    if (![leLat, leLon, heLat, heLon].every((v) => Number.isFinite(v))) {
      unplaced++;
      continue;
    }
    const at = site ?? placed.get(airportId)!;
    if (distanceKm(at.lat, at.lon, (leLat! + heLat!) / 2, (leLon! + heLon!) / 2) > MAX_FROM_AIRPORT_KM) {
      misplaced.push(`${airportId} ${r.le_ident}/${r.he_ident}`);
      continue;
    }
    const width = Number(r.width_ft);
    rows.push({
      airportId,
      leIdent: (r.le_ident ?? "").trim() || null,
      leLat: round5(leLat!),
      leLon: round5(leLon!),
      heIdent: (r.he_ident ?? "").trim() || null,
      heLat: round5(heLat!),
      heLon: round5(heLon!),
      widthFt: Number.isFinite(width) && width > 0 ? Math.round(width) : null,
    });
  }
  rows.sort((a, b) => compare(a.airportId, b.airportId) || compare(a.leIdent ?? "", b.leIdent ?? ""));
  writeTable("runways", version, [ATTRIBUTION], COLUMNS, rows);
  const airports = new Set(rows.map((r) => r.airportId)).size;
  console.log(`runways: ${rows.length} rows at ${airports} airports; ${unplaced} open runways of theirs left out without both ends' positions`);
  if (misplaced.length) console.log(`left out, over ${MAX_FROM_AIRPORT_KM} km from their airport: ${misplaced.join(", ")}`);
}

await main();
