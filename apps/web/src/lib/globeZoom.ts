// The globe's zoom (components/Globe.tsx), as Google Maps and Flightradar24 zoom their maps: about the place under the
// pointer, which stays under it, a wheel's notch twice as near and eased, a pinch as far as the fingers spread.

import { geoOrthographic } from "d3-geo";

type LonLat = [number, number];
const RAD = Math.PI / 180;

/** A wheel's notch, the + and − buttons and keys: twice as near, or as far. */
export const STEP = 2;
/** The nearest a globe zooms: 40 times the scale that fits its routes. */
export const NEAREST = 40;
/** The radius of a globe framed on close routes, as a share of its stage's longer side: as wide as the stage, nearly. */
export const EDGE = 0.46;
/** The scale at which a pixel is a metre of ground: the Earth's radius in metres. */
export const METRE_A_PIXEL = 6_371_000;
/** A trackpad's pinch zooms as the fingers' spread to this power: at 1 it follows the fingers, as a touch screen's does. */
export const PINCH = 1;
/** Pixels of scrolling that zoom one STEP, a mouse's notch in Chrome and Edge. */
const NOTCH = 100;
/** macOS gives a mouse's notch as a multiple of this many pixels, and a trackpad's scrolling never is one. */
const MAC_NOTCH = 4.000244140625;

/**
 * A wheel event's zoom: the factor, and whether it is eased, as a wheel's turning is, or taken at once, as a trackpad's
 * pinch is, to follow the fingers. Chrome, Edge and Firefox give a trackpad's pinch as a wheel with Ctrl, its delta
 * −100·ln of the fingers' spread, in steps of a few pixels. One event zooms one STEP at most, so a mouse's wheel with
 * Ctrl does not leap.
 */
export function wheelZoom(e: { deltaY: number; deltaMode: number; ctrlKey: boolean }, pageHeight: number): { factor: number; ease: boolean } {
  const mac = e.deltaMode === 0 && e.deltaY !== 0 && e.deltaY % MAC_NOTCH === 0;
  const px = mac ? Math.sign(e.deltaY) * NOTCH : e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? pageHeight : 1);
  const small = Math.abs(px) < NOTCH / 2;
  const pinch = e.ctrlKey && !mac && small;
  const factor = Math.exp(-px * (pinch ? PINCH / 100 : Math.log(STEP) / NOTCH));
  return { factor: Math.min(STEP, Math.max(1 / STEP, factor)), ease: !pinch };
}

/**
 * The globe's turn [λ, φ] (d3's rotate, without roll) that shows `p` at (u, v): its offset from the globe's centre in
 * radii, v upwards. Of the turns that can, the nearest `rot`. Null when none can, as for a place near a pole put far
 * to one side, which only a rolled globe would show there.
 */
export function turnFor(p: LonLat, u: number, v: number, rot: [number, number]): [number, number] | null {
  const lat = p[1] * RAD;
  const c = Math.cos(lat);
  if (Math.abs(u) > c) return null;
  let best: [number, number] | null = null;
  // The place's longitude once turned, then the tilt that brings it to v on the near side.
  for (const l of [Math.asin(u / c), Math.PI - Math.asin(u / c)]) {
    const a = Math.sin(lat);
    const b = c * Math.cos(l);
    const r = Math.hypot(a, b);
    if (r < 1e-9 || Math.abs(v) > r) continue;
    let phi = (Math.atan2(b, a) - Math.acos(v / r)) / RAD;
    phi -= 360 * Math.round(phi / 360);
    if (Math.abs(phi) > 89) continue;
    let lambda = l / RAD - p[0];
    lambda += 360 * Math.round((rot[0] - lambda) / 360);
    if (!best || Math.hypot(lambda - rot[0], phi - rot[1]) < Math.hypot(best[0] - rot[0], best[1] - rot[1])) best = [lambda, phi];
  }
  return best;
}

/**
 * A scale kept within the globe's zoom: from 0.3 of the stage's shorter side to NEAREST times the scale that fits it,
 * or, on a globe of one flight's recorded positions (`deep`), to a metre a pixel, near enough to follow its taxiing.
 */
export function within(st: { fitScale: number; width: number; height: number; deep: boolean }, scale: number): number {
  return Math.min(st.deep ? METRE_A_PIXEL : st.fitScale * NEAREST, Math.max(Math.min(st.width, st.height) * 0.3, scale));
}

/**
 * How strongly the land and the grid are drawn at `zoom` times the scale that fits: in full up to NEAREST, then fading
 * out over two STEPs. Nearer than any other globe goes, the land's outline (Natural Earth at 1:110m) is kilometres
 * off, so a flight's globe zoomed in on its taxiing shows the track alone.
 */
export function mapAlpha(zoom: number): number {
  return zoom <= NEAREST ? 1 : Math.max(0, 1 - Math.log(zoom / NEAREST) / Math.log(STEP * STEP));
}

/**
 * The room a flight's globe leaves at each side, and at the top and bottom, when it frames its route, in pixels: the
 * buttons lie over the stage at its right, the hint and the map credit along its bottom.
 */
export const CLOSE_INSET = { x: 64, y: 56 };
/** The least a flight's globe frames, from the middle to the nearer edge of the room, in radians: about 30 km, so one airport is not a blur of runways. */
export const CLOSE_MIN = 0.005;
/** The least an airport's layout frames, in radians: about 1 km, so an airfield's one short runway still has its surroundings. */
export const LAYOUT_MIN = 0.00016;

/**
 * A flight's first view (docs/31, "Globe"), or an airport's layout's: the turn and scale that show its points as large
 * as the stage holds, centred on their extent as the globe shows it, a short flight's too, and no nearer than `least`
 * from the middle to the room's nearer edge. The points are within a quarter of the globe from `centre`, their middle.
 */
export function closeFrame(points: LonLat[], width: number, height: number, centre: LonLat, least = CLOSE_MIN): { rot: [number, number]; scale: number } {
  let rot: [number, number] = [-centre[0], -centre[1]];
  let half: [number, number] = [0, 0];
  // Twice: the extent seen from the points' middle, then from the middle of that extent, which a lopsided track moves.
  for (let pass = 0; pass < 2; pass++) {
    const proj = geoOrthographic().rotate([rot[0], rot[1], 0]).scale(1).translate([0, 0]);
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of points) {
      const xy = proj(p);
      if (!xy) continue;
      [x0, x1, y0, y1] = [Math.min(x0, xy[0]), Math.max(x1, xy[0]), Math.min(y0, xy[1]), Math.max(y1, xy[1])];
    }
    if (x0 > x1) break;
    half = [(x1 - x0) / 2, (y1 - y0) / 2];
    const mid = proj.invert!([(x0 + x1) / 2, (y0 + y1) / 2]);
    if (mid) rot = [-mid[0], -mid[1]];
  }
  // The room from the middle to each edge, the insets taken off, but at least a quarter of the stage.
  const room: [number, number] = [Math.max(width / 4, width / 2 - CLOSE_INSET.x), Math.max(height / 4, height / 2 - CLOSE_INSET.y)];
  const fits = (r: number, h: number) => (h > 0 ? r / h : Infinity);
  return { rot, scale: Math.min(fits(room[0], half[0]), fits(room[1], half[1]), fits(Math.min(...room), least)) };
}
