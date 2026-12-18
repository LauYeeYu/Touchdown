// The runways a flight's globe draws once it is zoomed in on an airport (docs/23, "Maps in the app"): loaded the first
// time one is, then kept for the session, each with what the globe needs to tell whether it is in view.

import { geoDistance, geoInterpolate } from "d3-geo";
import type { Runway } from "@touchdown/core";

/** A runway with its middle and half its length, in radians of the globe, to tell whether it is in view. */
export interface PlacedRunway extends Runway {
  le: [number, number];
  he: [number, number];
  mid: [number, number];
  reach: number;
}

let loading: Promise<PlacedRunway[]> | null = null;

/** Every runway, read the first time it is asked for. A read that fails is tried again the next time. */
export function loadRunways(): Promise<PlacedRunway[]> {
  loading ??= import("@touchdown/refdata/runways")
    .then((m) => m.loadRunways())
    .then((all) =>
      all.map((r) => {
        const le: [number, number] = [r.leLon, r.leLat];
        const he: [number, number] = [r.heLon, r.heLat];
        return { ...r, le, he, mid: geoInterpolate(le, he)(0.5) as [number, number], reach: geoDistance(le, he) / 2 };
      }),
    )
    .catch((e: unknown) => {
      loading = null;
      throw e;
    });
  return loading;
}
