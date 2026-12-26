// One airport's map read from its cell's file on disk (docs/13, "Airport maps"), for the command line: the browser
// reads the files through its build instead (apps/web/src/lib/airportMaps.ts).

import fs from "node:fs";
import path from "node:path";
import type { AirportMapPart, RefTableFile } from "../../core/src/ref/types.ts";
import { airportMapCell, airportMapParts } from "./airportMaps.ts";

const DIR = path.join(import.meta.dirname, "../data/airport-maps");

/** An airport's parts, from the file of the cell its position lies in: none when the cell has no file. */
export function readAirportParts(airportId: string, at: { lat: number; lon: number }): AirportMapPart[] {
  const file = path.join(DIR, `${airportMapCell(at.lat, at.lon)}.json`);
  if (!fs.existsSync(file)) return [];
  return airportMapParts(JSON.parse(fs.readFileSync(file, "utf8")) as RefTableFile).filter((p) => p.airportId === airportId);
}
