// The maps of the airports and airfields in the reference tables (docs/13, "Airport maps"): from OpenStreetMap (ODbL),
// each one's grounds (aeroway=aerodrome, matched by its ICAO code, else its IATA code), and the aprons, terminals,
// taxiways and gates inside them. A flight's globe draws them, with the runways, once it is zoomed in on an airport.
// Written to data/airport-maps/<cell>.json, one file for the airports whose position lies in each cell of 4 by 4
// degrees, so the app loads only those it shows. Run with `npm run build-airport-maps -w @touchdown/refdata` after
// `build-data`, since it reads the tables that writes.
//
//   npx tsx packages/refdata/scripts/airport-maps.ts            reuse the answers in packages/refdata/.cache
//   npx tsx packages/refdata/scripts/airport-maps.ts --refresh  ask the Overpass API again
//
// The world is asked for in bands of longitude, one at a time, with the usual limits a busy server can still make room
// for: a band too large for them is asked in halves. A busy server's request is made of the next public server.

import fs from "node:fs";
import path from "node:path";
import type { AirportMapPart, RefTableFile } from "../../core/src/ref/types.ts";
import { airportMapCell } from "../src/airportMaps.ts";
import { unnamedTerminals } from "../src/curated/terminal-names.ts";
import { buildingKind, terminalLabel } from "../src/terminals.ts";
import { cacheDir, compare, dataDir, writeTable } from "./lib.ts";

/** Public Overpass API servers (wiki.openstreetmap.org/wiki/Overpass_API), tried in turn when one is busy. */
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
const USER_AGENT = "TouchdownRefdata/0.1 (reference data build for a personal aircraft log)";
const ATTRIBUTION = "OpenStreetMap contributors (openstreetmap.org), ODbL";
const COLUMNS = ["airportId", "kind", "ref", "shape", "widthM"] as const satisfies readonly (keyof AirportMapPart)[];
const OUT_DIR = path.join(dataDir, "airport-maps");
/** Bands of longitude asked for one at a time: narrow enough for a busy server to take. */
const BAND_DEG = 5;
/** How many times a band is asked for before the build gives up: five rounds of the servers, the waits between rounds
 * growing by ten minutes, about two hours in all. */
const ATTEMPTS = 20;
/** How far a simplified line may stray from OpenStreetMap's, in metres: two pixels at the globe's nearest. */
const TOLERANCE_M = 2;
/** An area whose airport lies further than this outside it is another place's that shares the code. */
const MAX_OUTSIDE_KM = 2;
const PART_KINDS = new Set(["apron", "terminal", "taxiway", "taxilane", "gate"]);

type LatLon = { lat: number; lon: number };
type Tags = Record<string, string>;
interface OsmNode { type: "node"; id: number; lat: number; lon: number; tags?: Tags }
interface OsmWay { type: "way"; id: number; tags?: Tags; geometry?: LatLon[] }
interface OsmRelation { type: "relation"; id: number; tags?: Tags; members?: { type: string; role: string; geometry?: LatLon[] }[] }
type OsmElement = OsmNode | OsmWay | OsmRelation;

const round5 = (x: number) => Math.round(x * 1e5) / 1e5;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A box's aerodromes and their parts (south, west, north, east), as the Overpass API gives them, kept in the cache. */
async function box(south: number, west: number, north: number, east: number, refresh: boolean): Promise<OsmElement[]> {
  const name = `${south}_${west}_${north}_${east}`;
  const file = path.join(cacheDir, `osm-airport-maps-${name}.json`);
  if (!refresh && fs.existsSync(file)) return (JSON.parse(fs.readFileSync(file, "utf8")) as { elements: OsmElement[] }).elements;
  const bbox = `${south},${west},${north},${east}`;
  // The usual limits, which a busy server can still make room for. A box too large for them is asked in halves.
  const query =
    `[out:json][timeout:300][maxsize:536870912];(` +
    `way["aeroway"="aerodrome"]["icao"](${bbox});way["aeroway"="aerodrome"]["iata"](${bbox});` +
    `relation["aeroway"="aerodrome"]["icao"](${bbox});relation["aeroway"="aerodrome"]["iata"](${bbox});` +
    `way["aeroway"~"^(apron|terminal|taxiway|taxilane)$"](${bbox});relation["aeroway"~"^(apron|terminal)$"](${bbox});` +
    `node["aeroway"="gate"](${bbox}););out geom;`;
  // A gateway's 502 or 504 is a busy moment or a box too large: asked again once on the same server, then in halves.
  let gateways = 0;
  let switches = 0;
  for (let attempt = 1; ; attempt++) {
    const server = OVERPASS[switches % OVERPASS.length]!;
    console.log(`overpass ${bbox} from ${new URL(server).host}${attempt > 1 ? ` (attempt ${attempt})` : ""}`);
    const res = await fetch(server, { method: "POST", body: new URLSearchParams({ data: query }), headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT } }).catch(() => null);
    const text = res ? await res.text().catch(() => "") : "";
    // A query that runs out of time or memory still answers 200, with a remark and what it had so far, and a server
    // in trouble answers with a page that says why.
    let answer: { elements: OsmElement[]; remark?: string } | null = null;
    try {
      answer = res?.ok ? JSON.parse(text) : null;
    } catch {
      answer = null;
    }
    if (answer && !answer.remark) {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(file, text);
      return answer.elements;
    }
    const why = answer?.remark ?? /Error<\/strong>:([^<]*)/.exec(text)?.[1]?.trim() ?? (res ? `${res.status} ${res.statusText}` : "no answer");
    const gateway = res?.status === 502 || res?.status === 504;
    gateways = gateway ? gateways + 1 : 0;
    if ((/timed out in|run out of memory/i.test(why) || gateways >= 2) && north - south > 0.5) {
      console.log(`  too large (${why.slice(0, 80)}); asking in halves`);
      const mid = (south + north) / 2;
      return [...(await box(south, west, mid, east, refresh)), ...(await box(mid, west, north, east, refresh))];
    }
    if (attempt >= ATTEMPTS) throw new Error(`Overpass ${bbox}: ${why}`);
    if (gateways === 1) {
      console.log(`  ${why.slice(0, 80)}; asking again in 30 seconds`);
      await sleep(30_000);
      continue;
    }
    // Another server next, and after a round of them all, a wait ten minutes longer each time.
    switches++;
    const round = switches / OVERPASS.length;
    const wait = Number.isInteger(round) ? round * 10 * 60_000 : 15_000;
    console.log(`  ${why.slice(0, 160)}; trying again in ${Math.round(wait / 1000)} seconds`);
    await sleep(wait);
  }
}

/** Closed rings from ways of one role, joined end to end where they were split. */
function rings(parts: LatLon[][]): LatLon[][] {
  const same = (a: LatLon, b: LatLon) => a.lat === b.lat && a.lon === b.lon;
  const open = parts.filter((p) => p.length > 1).map((p) => [...p]);
  const out: LatLon[][] = [];
  while (open.length) {
    let ring = open.shift()!;
    for (let grew = true; grew && !same(ring[0]!, ring[ring.length - 1]!); ) {
      grew = false;
      for (let i = 0; i < open.length; i++) {
        const p = open[i]!;
        const end = ring[ring.length - 1]!;
        if (same(p[0]!, end)) ring = [...ring, ...p.slice(1)];
        else if (same(p[p.length - 1]!, end)) ring = [...ring, ...p.slice(0, -1).reverse()];
        else continue;
        open.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (ring.length > 3 && same(ring[0]!, ring[ring.length - 1]!)) out.push(ring);
  }
  return out;
}

/** Douglas–Peucker in metres about the line's first point. A closed ring is split at its furthest point first. */
function simplify(line: LatLon[]): LatLon[] {
  if (line.length < 3) return line;
  const k = Math.cos((line[0]!.lat * Math.PI) / 180);
  const xy = line.map((p) => [p.lon * k * 111_320, p.lat * 110_540] as const);
  const keep = new Uint8Array(line.length);
  const last = line.length - 1;
  keep[0] = keep[last] = 1;
  const stack: [number, number][] = [];
  if (xy[0]![0] === xy[last]![0] && xy[0]![1] === xy[last]![1]) {
    let far = 1;
    for (let i = 2; i < last; i++) if (Math.hypot(xy[i]![0] - xy[0]![0], xy[i]![1] - xy[0]![1]) > Math.hypot(xy[far]![0] - xy[0]![0], xy[far]![1] - xy[0]![1])) far = i;
    keep[far] = 1;
    stack.push([0, far], [far, last]);
  } else stack.push([0, last]);
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = xy[a]!;
    const [bx, by] = xy[b]!;
    const len = Math.hypot(bx - ax, by - ay);
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i]!;
      const d = len ? Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len : Math.hypot(px - ax, py - ay);
      if (d > worst) [worst, at] = [d, i];
    }
    if (worst > TOLERANCE_M) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

/** Google's encoded polyline (precision 1e5): about 5 characters a point instead of 20. Read by decodeShape. */
function encodePolyline(line: LatLon[]): string {
  let out = "";
  let lat = 0;
  let lon = 0;
  const put = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    while (n >= 0x20) {
      out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    out += String.fromCharCode(n + 63);
  };
  for (const p of line) {
    const a = Math.round(p.lat * 1e5);
    const b = Math.round(p.lon * 1e5);
    put(a - lat);
    put(b - lon);
    lat = a;
    lon = b;
  }
  return out;
}

/** Whether a point lies inside a ring (even–odd), on the plane of degrees: enough at an airport's size. */
function inRing(p: LatLon, ring: LatLon[]): boolean {
  let yes = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.lat > p.lat !== b.lat > p.lat && p.lon < ((b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lon) yes = !yes;
  }
  return yes;
}

interface Area {
  airportId: string;
  outer: LatLon[][];
  inner: LatLon[][];
  box: [number, number, number, number]; // south, west, north, east
  size: number; // the box's area in square degrees, to prefer the smallest of nested areas
}

const boxOf = (rs: LatLon[][]): Area["box"] => {
  const all = rs.flat();
  return [Math.min(...all.map((p) => p.lat)), Math.min(...all.map((p) => p.lon)), Math.max(...all.map((p) => p.lat)), Math.max(...all.map((p) => p.lon))];
};
const inArea = (p: LatLon, a: Area) => p.lat >= a.box[0] && p.lat <= a.box[2] && p.lon >= a.box[1] && p.lon <= a.box[3] && a.outer.some((r) => inRing(p, r)) && !a.inner.some((r) => inRing(p, r));

/** Kilometres from a point to a box, 0 inside it. */
function kmOutside(p: LatLon, box: Area["box"]): number {
  const dLat = Math.max(0, box[0] - p.lat, p.lat - box[2]);
  const dLon = Math.max(0, box[1] - p.lon, p.lon - box[3]);
  return Math.hypot(dLat * 110.54, dLon * 111.32 * Math.cos((p.lat * Math.PI) / 180));
}

/** The middle of a ring's extent. */
const middleOf = (ring: LatLon[]): LatLon => {
  const [s, w, n, e] = boxOf([ring]);
  return { lat: (s + n) / 2, lon: (w + e) / 2 };
};

/**
 * A part's shape as rings or a line or a point, and the point it is placed by: a line's middle point, and the middle
 * of an outline's extent, as a terminal whose landside face runs outside the grounds still has its middle in them.
 */
function shapeOf(e: OsmElement): { lines: LatLon[][]; at: LatLon } | null {
  if (e.type === "node") return { lines: [[{ lat: e.lat, lon: e.lon }]], at: { lat: e.lat, lon: e.lon } };
  if (e.type === "way") {
    const g = e.geometry ?? [];
    if (g.length < 2) return null;
    const closed = g.length > 3 && g[0]!.lat === g[g.length - 1]!.lat && g[0]!.lon === g[g.length - 1]!.lon;
    return { lines: [g], at: closed ? middleOf(g) : g[Math.floor(g.length / 2)]! };
  }
  const outer = rings((e.members ?? []).filter((m) => m.type === "way" && m.role !== "inner").map((m) => m.geometry ?? []));
  const inner = rings((e.members ?? []).filter((m) => m.type === "way" && m.role === "inner").map((m) => m.geometry ?? []));
  if (!outer.length) return null;
  return { lines: [...outer, ...inner], at: middleOf(outer[0]!) };
}

async function main() {
  const refresh = process.argv.includes("--refresh");
  const version = new Date().toISOString().slice(0, 10);

  // The tables' airports and airfields, by ICAO code and by IATA code.
  const byIcao = new Map<string, { id: string; at: LatLon }>();
  const byIata = new Map<string, { id: string; at: LatLon }>();
  const position = new Map<string, LatLon>();
  for (const name of ["airports", "airfields"]) {
    const file = JSON.parse(fs.readFileSync(path.join(dataDir, `${name}.json`), "utf8")) as RefTableFile;
    const col = (c: string) => file.columns.indexOf(c);
    for (const r of file.rows) {
      const a = { id: r[col("id")] as string, at: { lat: r[col("lat")] as number, lon: r[col("lon")] as number } };
      position.set(a.id, a.at);
      if (r[col("icao")]) byIcao.set(r[col("icao")] as string, a);
      if (r[col("iata")]) byIata.set(r[col("iata")] as string, a);
    }
  }

  // Every band's elements, each once: an element that crosses a band's edge comes in both.
  const elements = new Map<string, OsmElement>();
  for (let west = -180; west < 180; west += BAND_DEG) {
    for (const e of await box(-90, west, 90, west + BAND_DEG, refresh)) elements.set(`${e.type}/${e.id}`, e);
  }

  // Each airport's grounds: the area its position lies in, else the nearest, within MAX_OUTSIDE_KM.
  const areas = new Map<string, Area & { away: number }>();
  for (const e of elements.values()) {
    const tags = e.tags ?? {};
    if (tags.aeroway !== "aerodrome" || e.type === "node") continue;
    const airport = byIcao.get((tags.icao ?? "").trim().toUpperCase()) ?? byIata.get((tags.iata ?? "").trim().toUpperCase());
    if (!airport) continue;
    const outer = e.type === "way" ? rings([e.geometry ?? []]) : rings((e.members ?? []).filter((m) => m.type === "way" && m.role !== "inner").map((m) => m.geometry ?? []));
    const inner = e.type === "way" ? [] : rings((e.members ?? []).filter((m) => m.type === "way" && m.role === "inner").map((m) => m.geometry ?? []));
    if (!outer.length) continue;
    const box = boxOf(outer);
    const area: Area = { airportId: airport.id, outer, inner, box, size: (box[2] - box[0]) * (box[3] - box[1]) };
    const away = inArea(airport.at, area) ? 0 : kmOutside(airport.at, box);
    if (away > MAX_OUTSIDE_KM) continue;
    const old = areas.get(airport.id);
    if (!old || away < old.away) areas.set(airport.id, { ...area, away });
  }

  // The areas by a grid of tenths of a degree, to find the one a part lies in.
  const grid = new Map<string, Area[]>();
  for (const a of areas.values())
    for (let lat = Math.floor(a.box[0] * 10); lat <= Math.floor(a.box[2] * 10); lat++)
      for (let lon = Math.floor(a.box[1] * 10); lon <= Math.floor(a.box[3] * 10); lon++) grid.set(`${lat},${lon}`, [...(grid.get(`${lat},${lon}`) ?? []), a]);
  const areaAt = (p: LatLon) =>
    (grid.get(`${Math.floor(p.lat * 10)},${Math.floor(p.lon * 10)}`) ?? [])
      .filter((a) => inArea(p, a))
      .sort((a, b) => a.size - b.size)[0];

  const rows: AirportMapPart[] = [];
  const encode = (lines: LatLon[][]) =>
    lines
      .map(simplify)
      .map((l) => encodePolyline(l.map((p) => ({ lat: round5(p.lat), lon: round5(p.lon) }))))
      .join(" ");
  for (const a of areas.values()) rows.push({ airportId: a.airportId, kind: "area", ref: null, shape: encode([...a.outer, ...a.inner]), widthM: null });
  let outside = 0;
  for (const e of elements.values()) {
    const tags = e.tags ?? {};
    if (!PART_KINDS.has(tags.aeroway ?? "")) continue;
    const s = shapeOf(e);
    if (!s) continue;
    const area = areaAt(s.at);
    if (!area) {
      outside++;
      continue;
    }
    // A passenger building is a terminal, a satellite or a pier by the words of its names (src/terminals.ts).
    const building = tags.aeroway === "terminal";
    const kind = building ? buildingKind(tags) : (tags.aeroway as AirportMapPart["kind"]);
    // A building's short name ("T5"), unless it is one left unnamed; a taxiway's and a gate's ref.
    const ref = building ? terminalLabel(tags, unnamedTerminals[area.airportId]) : tags.ref?.trim() || null;
    const width = Number.parseFloat(tags.width ?? "");
    rows.push({ airportId: area.airportId, kind, ref, shape: encode(s.lines), widthM: kind === "taxiway" || kind === "taxilane" ? (Number.isFinite(width) && width > 0 ? Math.round(width) : null) : null });
  }

  // One file per cell of the airports' positions, written afresh.
  const order = ["area", "apron", "terminal", "satellite", "pier", "taxiway", "taxilane", "gate"];
  const byCell = new Map<string, AirportMapPart[]>();
  for (const r of rows) {
    const at = position.get(r.airportId)!;
    const cell = airportMapCell(at.lat, at.lon);
    byCell.set(cell, [...(byCell.get(cell) ?? []), r]);
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  for (const [cell, cellRows] of byCell) {
    cellRows.sort((a, b) => compare(a.airportId, b.airportId) || order.indexOf(a.kind) - order.indexOf(b.kind) || compare(a.ref ?? "", b.ref ?? "") || compare(a.shape, b.shape));
    writeTable("airport_maps", version, [ATTRIBUTION], COLUMNS, cellRows, `airport-maps/${cell}`);
  }
  const bytes = [...byCell.keys()].reduce((n, c) => n + fs.statSync(path.join(OUT_DIR, `${c}.json`)).size, 0);
  const count = (k: string) => rows.filter((r) => r.kind === k).length;
  console.log(
    `airport maps: ${areas.size} airports with grounds, ${count("terminal")} terminals, ${count("satellite")} satellites, ${count("pier")} piers, ${count("apron")} aprons, ${count("taxiway")} taxiways, ${count("taxilane")} taxilanes, ${count("gate")} gates; ` +
      `${outside} parts at no known airport left out; ${byCell.size} files, ${(bytes / 1e6).toFixed(1)} MB`,
  );
}

await main();
