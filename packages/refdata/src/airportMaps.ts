// The maps of the airports (docs/13, "Airport maps"): each one's grounds, aprons, terminals, taxiways and gates from
// OpenStreetMap, which a flight's globe draws once it is zoomed in on an airport. Written by scripts/airport-maps.ts to
// data/airport-maps/<cell>.json, one file for the airports whose position lies in each cell of CELL_DEG degrees, so
// the app loads only the cells it shows.

import type { AirportMapPart, RefTableFile } from "../../core/src/ref/types.ts";
import { rowsToObjects } from "../../core/src/ref/types.ts";

/** The cells' size, in degrees of latitude and longitude. */
export const CELL_DEG = 4;

/** The cell a place lies in, as its file is named: "n40w076" for 40° to 44°N, 76° to 72°W. */
export function airportMapCell(lat: number, lon: number): string {
  const s = Math.floor(lat / CELL_DEG) * CELL_DEG;
  const w = Math.floor(lon / CELL_DEG) * CELL_DEG;
  return `${s < 0 ? "s" : "n"}${String(Math.abs(s)).padStart(2, "0")}${w < 0 ? "w" : "e"}${String(Math.abs(w)).padStart(3, "0")}`;
}

/** The parts of a cell's file, read as rows. */
export const airportMapParts = (file: RefTableFile): AirportMapPart[] => rowsToObjects<AirportMapPart>(file);

/** A shape's lines, from Google's encoded polylines joined by spaces, as [lon, lat] points. */
export function decodeShape(shape: string): [number, number][][] {
  return shape.split(" ").map((s) => {
    const out: [number, number][] = [];
    let i = 0;
    let lat = 0;
    let lon = 0;
    const next = () => {
      let n = 0;
      let shift = 0;
      let b: number;
      do {
        b = s.charCodeAt(i++) - 63;
        n |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      return n & 1 ? ~(n >> 1) : n >> 1;
    };
    while (i < s.length) {
      lat += next();
      lon += next();
      out.push([lon / 1e5, lat / 1e5]);
    }
    return out;
  });
}
