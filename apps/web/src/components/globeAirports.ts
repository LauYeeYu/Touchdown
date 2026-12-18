// The runways a flight's globe draws once it is zoomed in on an airport (docs/23, "Maps in the app"): each at its
// width (lib/runways.ts), under the track, and their ends' designators, which the globe places with its other labels.

import { geoDistance, type GeoProjection } from "d3-geo";
import type { PlacedRunway } from "../lib/runways.ts";

/**
 * A word on the airports' map: placed at (x, y), or, given a direction (ux, uy), just beyond (x, y) that way, as a
 * runway's designator is beyond its end.
 */
export interface GroundLabel {
  text: string;
  x: number;
  y: number;
  ux: number;
  uy: number;
}

/** Metres in a foot: OurAirports gives runways' widths in feet. */
const FOOT_M = 0.3048;
/** A runway is drawn at its width, and no thinner than this, in pixels, so one far off is still a line. */
const MIN_PX = 1;
/** A runway's designators show once it is drawn this many pixels long: a shorter one is a dash with no room for them. */
const RUNWAY_LABEL_PX = 60;

type LonLat = [number, number];

/** Draws the runways in view in `colour` and returns their ends' designators. */
export function drawRunways(ctx: CanvasRenderingContext2D, proj: GeoProjection, centre: LonLat, view: number, perMetre: number, colour: string, runways: PlacedRunway[]): GroundLabel[] {
  const xy = (p: LonLat) => proj(p) as [number, number];
  const designators: GroundLabel[] = [];
  ctx.strokeStyle = colour;
  ctx.lineCap = "butt";
  for (const r of runways) {
    if (geoDistance(r.mid, centre) > view + r.reach) continue;
    const [ax, ay] = xy(r.le);
    const [bx, by] = xy(r.he);
    ctx.lineWidth = Math.max(MIN_PX, (r.widthFt ?? 0) * FOOT_M * perMetre);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    const len = Math.hypot(bx - ax, by - ay);
    if (len < RUNWAY_LABEL_PX) continue;
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    if (r.leIdent) designators.push({ text: r.leIdent, x: ax, y: ay, ux: -ux, uy: -uy });
    if (r.heIdent) designators.push({ text: r.heIdent, x: bx, y: by, ux, uy });
  }
  ctx.lineCap = "round";
  return designators;
}
