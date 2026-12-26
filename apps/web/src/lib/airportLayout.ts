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
 * An airport's layout once its files are read: undefined while they are, null for an airport with neither grounds nor
 * runways, or when a file cannot be read.
 */
export function useAirportLayout(ref: RefIndex, airport: Airport | null): AirportLayout | null | undefined {
  const [layout, setLayout] = useState<{ id: string; layout: AirportLayout | null } | null>(null);
  const id = airport?.id ?? null;
  useEffect(() => {
    if (!airport) return;
    let live = true;
    Promise.all([loadRunways(), airportParts(airport.id, airport)]).then(
      ([all, parts]) => {
        if (!live) return;
        const runways = runwaysHere(ref, airport.id, all);
        const grounds = parts.filter((p) => p.kind === "area").flatMap((p) => p.lines.flat());
        const frame = grounds.length ? grounds : runways.flatMap((r) => [r.le, r.he]);
        setLayout({ id: airport.id, layout: frame.length ? { frame, runways, parts } : null });
      },
      () => live && setLayout({ id: airport.id, layout: null }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ref]);
  return id && layout?.id === id ? layout.layout : undefined;
}
