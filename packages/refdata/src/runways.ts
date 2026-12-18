// The runways of the reference airports and airfields (docs/13, "Runways"), which a flight's globe draws once it is
// zoomed in on an airport. Loaded only then, as an entry of its own (`@touchdown/refdata/runways`), so loading the
// tables does not load it. Written by scripts/runways.ts.

import { rowsToObjects, type RefTableFile, type Runway } from "../../core/src/ref/types.ts";

/** Every runway in the table. */
export async function loadRunways(): Promise<Runway[]> {
  // Through a module that imports the file: a browser takes a JSON file imported at run time only as JSON, and the
  // build serves it as a script (as airfields.ts).
  const file = (await import("./runways/table.ts")).default as RefTableFile;
  return rowsToObjects<Runway>(file);
}
