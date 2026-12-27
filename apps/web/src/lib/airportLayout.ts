// An airport's layout for its page (docs/31, "Airports"): its runways where it is now and the parts of its map, read
// from the files a flight's globe reads (lib/runways.ts, lib/airportMaps.ts), and the points its globe frames.

import { useEffect, useState } from "react";
import { runwaysHere } from "@touchdown/core/view";
import type { Airport, RefIndex } from "@touchdown/core";
import { airportParts, type PlacedPart } from "./airportMaps.ts";
import { loadRunways, type PlacedRunway } from "./runways.ts";

type LonLat = [number, number];

export interface AirportLayout {
  /** Its grounds' outline, else its runways' ends: what the globe frames first. */
  frame: LonLat[];
  runways: PlacedRunway[];
  parts: PlacedPart[];
}

/**
 * The layouts read so far, by reference index and airport. A page opened again, as Back opens it, has its layout at
 * once, so it is as tall as when it was left and Back can scroll it to where it was (docs/31, "Going back").
 */
const known = new WeakMap<RefIndex, Map<string, AirportLayout | null>>();

/**
 * An airport's layout once its files are read: undefined while they are, null for an airport with neither grounds nor
 * runways, or when a file cannot be read.
 */
export function useAirportLayout(ref: RefIndex, airport: Airport | null): AirportLayout | null | undefined {
  const [layout, setLayout] = useState<{ id: string; layout: AirportLayout | null } | null>(null);
  const id = airport?.id ?? null;
  const read = known.get(ref);
  useEffect(() => {
    if (!airport || known.get(ref)?.has(airport.id)) return;
    let live = true;
    Promise.all([loadRunways(), airportParts(airport.id, airport)]).then(
      ([all, parts]) => {
        const runways = runwaysHere(ref, airport.id, all);
        const grounds = parts.filter((p) => p.kind === "area").flatMap((p) => p.lines.flat());
        const frame = grounds.length ? grounds : runways.flatMap((r) => [r.le, r.he]);
        const found = frame.length ? { frame, runways, parts } : null;
        (known.get(ref) ?? known.set(ref, new Map()).get(ref)!).set(airport.id, found);
        if (live) setLayout({ id: airport.id, layout: found });
      },
      // A file that cannot be read now may be read later: nothing is kept.
      () => live && setLayout({ id: airport.id, layout: null }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ref]);
  if (id && read?.has(id)) return read.get(id)!;
  return id && layout?.id === id ? layout.layout : undefined;
}
