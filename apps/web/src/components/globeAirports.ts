// The airports a flight's globe draws once it is zoomed in on one (docs/23, "Maps in the app"): each one's grounds
// with their boundary, its aprons, taxiways, runways and terminals (lib/airportMaps.ts, lib/runways.ts), under the
// track, and the words that name them, which the globe places with its other labels.

import { geoDistance, type GeoProjection } from "d3-geo";
import { t } from "@touchdown/i18n";
import type { PlacedPart } from "../lib/airportMaps.ts";
import type { PlacedRunway } from "../lib/runways.ts";

type LonLat = [number, number];

export interface GroundColours {
  ground: string;
  edge: string;
  pavement: string;
  terminal: string;
  runway: string;
}

/**
 * A word on the airports' map: placed at (x, y), or, given a direction (ux, uy), just beyond (x, y) that way, as a
 * runway's designator is beyond its end. In `ink2` for places, `ink3` for the rest.
 */
export interface GroundLabel {
  text: string;
  x: number;
  y: number;
  ux: number;
  uy: number;
  ink: "ink2" | "ink3";
  /** The widest the word may be, in pixels, as a terminal's name must fit across the terminal as drawn. */
  fit?: number;
}

/** Metres in a foot: OurAirports gives runways' widths in feet. */
const FOOT_M = 0.3048;
/** A runway or a taxiway is drawn at its width, and no thinner than this, in pixels, so one far off is still a line. */
const MIN_PX = 1;
/** A taxiway's width where OpenStreetMap gives none: ICAO Annex 14's for the largest airliners (codes D and E). */
const TAXIWAY_M = 23;
/** A runway's designators show once it is drawn this many pixels long: a shorter one is a dash with no room for them. */
const RUNWAY_LABEL_PX = 60;
/** A taxiway's letter shows once the stretch is this long on screen. */
const TAXIWAY_LABEL_PX = 80;
/** Gates' numbers show once a pixel is at most this many metres: airliners' stands, 40 to 80 m wide, are then 20px or more apart. */
const GATE_MAX_M_PER_PX = 2;

/** A terminal's name as the boards give it: a bare number or letter as "T4", else its own short name. */
const terminalName = (ref: string) => (/^\d+[A-Za-z]?$|^[A-Z]$/.test(ref) ? t("maps.globe.terminal", { ref }) : ref);

/**
 * Draws the airports in view and returns their words, best first: the other airports' codes (`codeOf`, for those not
 * in `named`), terminals, runways' designators, taxiways' letters and, near enough, gates' numbers.
 */
export function drawAirports(
  ctx: CanvasRenderingContext2D,
  proj: GeoProjection,
  centre: LonLat,
  view: number,
  perMetre: number,
  c: GroundColours,
  runways: PlacedRunway[],
  parts: PlacedPart[],
  codeOf: (airportId: string) => { code: string; at: LonLat } | null,
  named: Set<string>,
): GroundLabel[] {
  const xy = (p: LonLat) => proj(p) as [number, number];
  const shown = parts.filter((p) => geoDistance(p.mid, centre) <= view + p.reach);
  const trace = (lines: LonLat[][], close: boolean) => {
    for (const line of lines) {
      line.forEach((p, i) => {
        const [x, y] = xy(p);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
      if (close) ctx.closePath();
    }
  };
  const fill = (kind: PlacedPart["kind"], colour: string, edge?: string) => {
    ctx.fillStyle = colour;
    for (const p of shown) {
      if (p.kind !== kind) continue;
      ctx.beginPath();
      trace(p.lines, true);
      ctx.fill("evenodd");
      if (edge) ctx.stroke();
    }
  };

  // The grounds, their boundary drawn; then the pavement of the aprons and the taxiways.
  ctx.lineWidth = 1;
  ctx.strokeStyle = c.edge;
  fill("area", c.ground, c.edge);
  fill("apron", c.pavement);
  ctx.strokeStyle = c.pavement;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const p of shown) {
    if (p.kind !== "taxiway" && p.kind !== "taxilane") continue;
    ctx.lineWidth = Math.max(MIN_PX, (p.widthM ?? TAXIWAY_M) * perMetre);
    ctx.beginPath();
    trace(p.lines, false);
    ctx.stroke();
  }

  // The runways, each at its width, then the terminals over the pavement.
  const labels: GroundLabel[] = [];
  const designators: GroundLabel[] = [];
  ctx.strokeStyle = c.runway;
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
    if (r.leIdent) designators.push({ text: r.leIdent, x: ax, y: ay, ux: -ux, uy: -uy, ink: "ink3" });
    if (r.heIdent) designators.push({ text: r.heIdent, x: bx, y: by, ux, uy, ink: "ink3" });
  }
  fill("terminal", c.terminal);
  fill("satellite", c.terminal);
  fill("pier", c.terminal);
  ctx.lineCap = "round";

  // Their words: the other airports' codes, at their positions, and the terminals' names, in the middle of each where
  // they fit across it.
  for (const p of shown) {
    if (p.kind !== "area" || named.has(p.airportId)) continue;
    const mark = codeOf(p.airportId);
    if (mark) labels.push({ text: mark.code, ...at(xy(mark.at)), ink: "ink2" });
  }
  for (const p of shown) {
    if ((p.kind !== "terminal" && p.kind !== "satellite" && p.kind !== "pier") || !p.ref) continue;
    const pts = p.lines[0]!.map(xy);
    const xs = pts.map((q) => q[0]);
    const ys = pts.map((q) => q[1]);
    labels.push({ text: terminalName(p.ref), ...at([(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]), ink: "ink2", fit: Math.max(...xs) - Math.min(...xs) });
  }
  labels.push(...designators);
  // A taxiway's letter at the middle of a stretch long enough to hold it.
  for (const p of shown) {
    if (p.kind !== "taxiway" || !p.ref) continue;
    const pts = p.lines[0]!.map(xy);
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
    if (len >= TAXIWAY_LABEL_PX) labels.push({ text: p.ref, ...at(pts[Math.floor(pts.length / 2)]!), ink: "ink3" });
  }
  if (1 / perMetre <= GATE_MAX_M_PER_PX) for (const p of shown) if (p.kind === "gate" && p.ref) labels.push({ text: p.ref, ...at(xy(p.lines[0]![0]!)), ink: "ink3" });
  return labels;
}

const at = ([x, y]: [number, number]) => ({ x, y, ux: 0, uy: 0 });
