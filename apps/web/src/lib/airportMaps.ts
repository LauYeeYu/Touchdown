// The airports' maps a globe draws once it is zoomed in on an airport (docs/23, "Maps in the app"): each
// airport's grounds, aprons, terminals, taxiways and gates from OpenStreetMap (docs/13, "Airport maps"). They come in
// files by cells of the airports' positions, and only the cells a globe shows are read, each once a session.

import { geoDistance } from "d3-geo";
import type { AirportMapPart, RefTableFile } from "@touchdown/core";
import { airportMapCell, airportMapParts, CELL_DEG, decodeShape } from "@touchdown/refdata/airport-maps";

type LonLat = [number, number];

/** A part with its lines decoded, and its middle and reach, in radians of the globe, to tell whether it is in view. */
export interface PlacedPart extends Omit<AirportMapPart, "shape"> {
  lines: LonLat[][];
  mid: LonLat;
  reach: number;
}

const files = import.meta.glob<RefTableFile>("../../../../packages/refdata/data/airport-maps/*.json", { import: "default" });
const fileOf = new Map(Object.entries(files).map(([name, load]) => [name.slice(name.lastIndexOf("/") + 1, -".json".length), load]));
const cells = new Map<string, PlacedPart[]>();
const asked = new Map<string, Promise<PlacedPart[]>>();

/** An airport's grounds reach this far from its position, in degrees: a cell next to the view may hold one in it. */
const REACH_DEG = 0.15;

function placed(p: AirportMapPart): PlacedPart {
  const lines = decodeShape(p.shape);
  const all = lines.flat();
  const lons = all.map((q) => q[0]);
  const lats = all.map((q) => q[1]);
  const mid: LonLat = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
  return { airportId: p.airportId, kind: p.kind, ref: p.ref, widthM: p.widthM, lines, mid, reach: Math.max(0, ...all.map((q) => geoDistance(q, mid))) };
}

/** A cell's parts, read once a session: none for a cell without a file. A read that fails is tried again the next time. */
function cellParts(cell: string): Promise<PlacedPart[]> {
  let parts = asked.get(cell);
  if (!parts) {
    const load = fileOf.get(cell);
    parts = load
      ? load().then((file) => {
          const placedParts = airportMapParts(file).map(placed);
          cells.set(cell, placedParts);
          return placedParts;
        })
      : Promise.resolve([]);
    parts.catch(() => asked.delete(cell));
    asked.set(cell, parts);
  }
  return parts;
}

/** One airport's parts, from the file of the cell its position lies in, which holds them all (docs/13, "Airport maps"). */
export async function airportParts(airportId: string, at: { lat: number; lon: number }): Promise<PlacedPart[]> {
  return (await cellParts(airportMapCell(at.lat, at.lon))).filter((p) => p.airportId === airportId);
}

/**
 * The parts of the airports within `view` radians of `centre`, of the cells read so far. The cells not read yet are
 * asked for, and `loaded` is called as each comes in.
 */
export function airportPartsNear(centre: LonLat, view: number, loaded: () => void): PlacedPart[] {
  const deg = (view * 180) / Math.PI + REACH_DEG;
  const across = deg / Math.max(0.05, Math.cos((centre[1] * Math.PI) / 180));
  const out: PlacedPart[] = [];
  for (let lat = Math.floor((centre[1] - deg) / CELL_DEG) * CELL_DEG; lat <= centre[1] + deg; lat += CELL_DEG) {
    for (let lon = Math.floor((centre[0] - across) / CELL_DEG) * CELL_DEG; lon <= centre[0] + across; lon += CELL_DEG) {
      const cell = airportMapCell(lat, ((((lon + 180) % 360) + 360) % 360) - 180);
      const have = cells.get(cell);
      if (have) out.push(...have);
      else if (fileOf.has(cell) && !asked.has(cell)) cellParts(cell).then(loaded, () => {});
    }
  }
  return out;
}
