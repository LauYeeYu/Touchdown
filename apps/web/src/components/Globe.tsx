// Interactive globe: drag to turn, scroll or pinch to zoom about the pointer (lib/globeZoom.ts), point at a route or a
// spotting location for details, click a route to open the flight. Arrow keys turn it and + / − zoom, for keyboard use.
// Drawn on a canvas with d3-geo (orthographic), from the same marks as the flat maps. Inside a page that
// scrolls (`contained`), scrolling and vertical swipes move the page; a pinch or Ctrl-scroll zooms. A flight's globe
// in a page leaves a finger to the page unless it lands on the track, and turns and zooms with two (`fingerScrolls`).

import { forwardRef, useContext, useEffect, useImperativeHandle, useRef } from "react";
import { geoDistance, geoGraticule10, geoInterpolate, geoOrthographic, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import type { FeatureCollection } from "geojson";
import world from "world-atlas/countries-110m.json";
import { t } from "@touchdown/i18n";
import { airportTip, ARRIVE_MS, routeSamplesOf, screenAngle, type MapFlight, type MapSpot } from "./maps.tsx";
import { AIRLINER_MARKER, gapTip, MARKER_DISC, pointOnTrack, sampleAt, sampleTip, trackGaps, type TrackGap, type TrackMarker, type TrackPoint, type TrackSample } from "../lib/trackStatus.ts";
import { esc as escHtml, hideTip, showTip, whenTouchedOutside } from "./overlay.tsx";
import { TrackLoading } from "../lib/trackLoading.tsx";
import { reducedMotion } from "../lib/reducedMotion.ts";
import { closeFrame, EDGE, flyPath, LAYOUT_MIN, mapAlpha, METRE_A_PIXEL, NEAREST, PINCH, STEP, turnFor, wheelZoom, within, type GlobeTurn } from "../lib/globeZoom.ts";
import { eased } from "../lib/motion.ts";
import { loadRunways, type PlacedRunway } from "../lib/runways.ts";
import { airportPartsNear } from "../lib/airportMaps.ts";
import { drawAirports, type GroundLabel } from "./globeAirports.ts";

/** While tracks load, a great circle waiting for its flight's track is drawn this much fainter, as on the flat maps. */
const PENDING_ALPHA = 0.45;
/** No airport to frame: one array, so a globe without one does not refit on every render. */
const NO_FRAME: LonLat[] = [];

type LonLat = [number, number];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const LAND = feature(world as any, (world as any).objects.countries) as unknown as FeatureCollection;
const RAD = Math.PI / 180;

export interface GlobeHandle {
  zoomBy: (factor: number) => void;
  reset: () => void;
  /** An airport's globe glides to its routes, its first view, or to its layout, framed as large as the stage holds. */
  show: (view: GlobeView) => void;
}

interface Props {
  flights: MapFlight[];
  spots: MapSpot[];
  onFlightClick?: (f: MapFlight) => void;
  onAirportClick?: (airportId: string) => void;
  label: string;
  contained?: boolean;
  /** Great circles drawn dashed under the routes for reference, as on a flight's flat map; not clickable. */
  greatCircles?: LonLat[][];
  /** On a flight's page, its recorded positions: pointing at one shows the aircraft's state there, at a gap what is missing. */
  samples?: TrackSample[];
  /** Takeoff in Unix seconds, for the time since takeoff. */
  takeoff?: number | null;
  /** The aircraft drawn at a recorded position: its type from above, else the usual airliner. */
  marker?: TrackMarker;
  /** An airport's code and position, for the airports a flight's globe shows zoomed in besides its own. */
  airportMark?: (airportId: string) => { code: string; at: LonLat } | null;
  /** Told when the globe starts or stops drawing OpenStreetMap's airport maps, whose credit must then show. */
  onAirportMaps?: (shown: boolean) => void;
  /**
   * A flight's own globe: its first view frames the route, or the track once it comes, as large as the stage holds,
   * a short flight's too, rather than stopping when the globe fills the stage (docs/31, "Globe").
   */
  closeUp?: boolean;
  /**
   * An airport's layout (docs/31, "Airports"), its grounds or its runways: the globe zooms on to a metre a pixel, as a
   * flight's does with its track, and `show("layout")` frames these points as large as the stage holds. With flights,
   * the first view frames their routes, and without them the layout.
   */
  frame?: LonLat[];
  /**
   * In a page, a finger scrolls the page unless it lands on the track, as a flight's flat map did, and two fingers turn
   * and zoom the globe. Expanded, one finger turns it again (docs/31, "Globe").
   */
  fingerScrolls?: boolean;
  /**
   * A globe of many flights that zooms on to a metre a pixel, as Statistics' does: zoomed in past the land it draws the
   * airports, and each track in view with every stored point (MapFlight.detail), its taxiing included.
   */
  deep?: boolean;
  /** Told which of an airport's two views the globe shows, its routes or its layout, or neither once turned or zoomed away. */
  onView?: (view: GlobeView | null) => void;
}

/** An airport's globe's two views (`GlobeHandle.show`). */
export type GlobeView = "routes" | "layout";

type Hover =
  | { kind: "flight"; f: MapFlight }
  | { kind: "spot"; s: MapSpot }
  | { kind: "airport"; a: AirportMark }
  | { kind: "sample"; p: TrackPoint }
  | { kind: "gap"; g: TrackGap }
  | null;

interface AirportMark {
  id: string;
  code: string;
  name: string;
  at: LonLat;
  flights: number;
}

/** Airports of the marks: every route end, and every spotting location. */
function airportMarks(flights: MapFlight[], spots: MapSpot[]): AirportMark[] {
  // By airport and position: an airport's earlier site (docs/13, "Airport history") is a mark of its own.
  const m = new Map<string, AirportMark>();
  const seen = new Set<string>();
  for (const f of flights) {
    for (const [id, code, name, at] of [[f.fromId, f.fromCode, f.fromName, f.from], [f.toId, f.toCode, f.toName, f.to]] as const) {
      const key = `${id} ${at[0]} ${at[1]}`;
      const a = m.get(key) ?? { id, code, name, at, flights: 0 };
      a.flights++;
      m.set(key, a);
      seen.add(id);
    }
  }
  for (const s of spots) if (!seen.has(s.airportId)) m.set(s.airportId, { id: s.airportId, code: s.code, name: s.name, at: s.at, flights: 0 });
  return [...m.values()];
}

interface Colours {
  sphere: string;
  land: string;
  landEdge: string;
  grid: string;
  rule: string;
  greatCircle: string;
  airportGround: string;
  airportEdge: string;
  pavement: string;
  terminal: string;
  runway: string;
  flown: string;
  spotted: string;
  ink: string;
  ink2: string;
  ink3: string;
  paper: string;
}

function readColours(): Colours {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return { sphere: v("--globe-sphere") || v("--sphere"), land: v("--land"), landEdge: v("--land-edge"), grid: v("--grid"), rule: v("--rule-strong"), greatCircle: v("--great-circle"), airportGround: v("--airport-ground"), airportEdge: v("--airport-edge"), pavement: v("--pavement"), terminal: v("--terminal"), runway: v("--runway"), flown: v("--flown"), spotted: v("--spotted"), ink: v("--ink"), ink2: v("--ink-2"), ink3: v("--ink-3"), paper: v("--paper") };
}

/** Points along a route, for hit testing and framing. */
function routePoints(f: MapFlight): LonLat[] {
  return routeSamplesOf(f);
}

function centreOf(points: LonLat[]): LonLat {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const [lon, lat] of points) {
    x += Math.cos(lat * RAD) * Math.cos(lon * RAD);
    y += Math.cos(lat * RAD) * Math.sin(lon * RAD);
    z += Math.sin(lat * RAD);
  }
  return [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** How much wider a finger's target is than a mouse's, in pixels. */
const FINGER = 10;


/**
 * A zoom under way towards the scale `to`, that keeps the place `at` at (x, y) in the stage: `v` its speed, in e-folds
 * of the scale a second, and `t` the time of its last frame.
 */
interface Zooming {
  to: number;
  x: number;
  y: number;
  at: LonLat | null;
  t: number;
  v: number;
}

/**
 * A zoom's smoothing time in seconds. It follows its scale as a critically damped spring does, so a notch eases in
 * and out over about 200ms, and the notches of a turning wheel run together, its speed carried from one to the next.
 */
const SMOOTH = 0.09;

/**
 * A move to a new view drawn over `ms`: an airport's globe between its routes and its layout, or any globe flying to
 * new routes (`path`, flyPath), such as another year's or a flight's track once it comes. With `about`, the place `at`
 * moves on the screen from `from` to `to`, its offsets in pixels from the stage's centre, upwards positive, while the
 * scale changes, so a zoom of thousands of times keeps the airport in view.
 */
interface Glide {
  from: GlobeTurn;
  to: GlobeTurn;
  t: number;
  ms: number;
  about?: { at: LonLat; from: [number, number]; to: [number, number] } | null;
  path?: (k: number) => GlobeTurn;
}
/** As long as a flat map takes to frame a track that comes (maps.tsx). */
const GLIDE_MS = 450;
/**
 * A glide between an airport's views, or a flight to new routes, takes this long for each STEP of its zoom (flyPath's
 * `steps`), as long as the wheel's notch takes to ease (SMOOTH), so the zoom of thousands of times from an airport's
 * routes to its gates runs at the wheel's pace, in about 2s.
 */
const GLIDE_STEP_MS = 200;

interface View {
  rot: [number, number];
  scale: number;
  /** The scale the zoom is measured from: the routes framed, but no larger than a globe as wide as the stage. */
  fitScale: number;
  glide: Glide | null;
  width: number;
  height: number;
  deep: boolean;
  dirty: boolean;
  inertia: number;
  zoom: Zooming | null;
}

/**
 * The fit of `pts` in a stage: their middle, their spread from it in radians, and the scale that shows them all, but
 * no larger than a globe as wide as the stage, so its edge stays in view at the sides and one short flight still sits
 * on a round globe.
 */
function fitOf(pts: LonLat[], width: number, height: number): { c: LonLat; maxD: number; scale: number } {
  const min = Math.min(width, height);
  const c = centreOf(pts);
  const maxD = Math.max(...pts.map((p) => geoDistance(p, c)));
  const whole = (min / 2) * 0.9;
  const edge = Math.max(whole, Math.max(width, height) * EDGE);
  return { c, maxD, scale: maxD >= Math.PI / 2 - 0.05 ? whole : Math.min(edge, Math.max(whole, ((min / 2) * 0.82) / Math.sin(Math.max(maxD, 0.05)))) };
}

/**
 * Where a route's drawn line lies, to find the tracks in a view: its points' middle, the farthest of them from it, and
 * half its longest segment, as far as a point of the line lies from the nearest of its points. Kept with the route.
 */
const reaches = new WeakMap<MapFlight, { c: LonLat; r: number; half: number }>();
function reachOf(f: MapFlight): { c: LonLat; r: number; half: number } {
  let got = reaches.get(f);
  if (!got) {
    const pts = f.line.flat();
    const c = centreOf(pts);
    let r = 0;
    let half = 0;
    for (const p of pts) r = Math.max(r, geoDistance(p, c));
    for (const run of f.line) for (let i = 1; i < run.length; i++) half = Math.max(half, geoDistance(run[i - 1]!, run[i]!) / 2);
    got = { c, r, half };
    reaches.set(f, got);
  }
  return got;
}

/**
 * The tracks in a view zoomed in past the land, with every stored point: those whose line comes within `view` of its
 * centre, by their id. A track's overview line is cut short (mapdata.ts), so it would cross an airport's taxiways.
 */
function tracksInView(flights: MapFlight[], centre: LonLat, view: number): Map<string, LonLat[][]> {
  const out = new Map<string, LonLat[][]>();
  for (const f of flights) {
    if (!f.detail || !f.track) continue;
    const { c, r, half } = reachOf(f);
    if (geoDistance(c, centre) > r + half + view) continue;
    if (!f.line.some((run) => run.some((p) => geoDistance(p, centre) <= view + half))) continue;
    const full = f.detail();
    if (full) out.set(f.id, full);
  }
  return out;
}

/** Where `p` shows in the view, in pixels from the stage's centre, upwards positive, or null on the globe's far side. */
function offsetIn(view: { rot: [number, number]; scale: number }, p: LonLat): [number, number] | null {
  if (geoDistance(p, [-view.rot[0], -view.rot[1]]) > Math.PI / 2 - 0.01) return null;
  const xy = geoOrthographic().rotate([view.rot[0], view.rot[1], 0]).scale(view.scale).translate([0, 0])(p);
  return xy ? [xy[0], -xy[1]] : null;
}

/** Whether the globe shows `view`, as set: the same turn, in whole turns, and the same scale. */
function sameView(st: { rot: [number, number]; scale: number }, view: { rot: [number, number]; scale: number }): boolean {
  const dl = ((((st.rot[0] - view.rot[0]) % 360) + 540) % 360) - 180;
  return Math.abs(dl) < 1e-6 && Math.abs(st.rot[1] - view.rot[1]) < 1e-6 && Math.abs(st.scale / view.scale - 1) < 1e-6;
}

/** The place on the globe at (x, y) in the stage, or null off its edge. */
function placeAt(st: View, x: number, y: number): LonLat | null {
  const q = geoOrthographic().rotate([st.rot[0], st.rot[1], 0]).scale(st.scale).translate([st.width / 2, st.height / 2]).invert!([x, y]);
  return q && Number.isFinite(q[0]) && Number.isFinite(q[1]) ? (q as LonLat) : null;
}

/** Sets the scale and turns the globe so that `at` stays at (x, y), as far as a turn without roll can. */
function scaleAbout(st: View, scale: number, x: number, y: number, at: LonLat | null) {
  st.glide = null;
  st.scale = within(st, scale);
  if (at) st.rot = turnFor(at, (x - st.width / 2) / st.scale, (st.height / 2 - y) / st.scale, st.rot) ?? st.rot;
  st.dirty = true;
}

/** Zooms by `factor` about (x, y) in the stage, by default its centre: eased, unless `ease` is false or the reader asks for less motion. */
function zoomAbout(st: View, factor: number, x = st.width / 2, y = st.height / 2, ease = true) {
  st.glide = null;
  st.inertia = 0;
  const to = within(st, (st.zoom?.to ?? st.scale) * factor);
  const at = placeAt(st, x, y);
  if (ease && !reducedMotion()) st.zoom = { to, x, y, at, t: st.zoom?.t ?? performance.now(), v: st.zoom?.v ?? 0 };
  else {
    st.zoom = null;
    scaleAbout(st, to, x, y, at);
  }
}

export const Globe = forwardRef<GlobeHandle, Props>(function Globe({ flights, spots, onFlightClick, onAirportClick, label, contained = false, greatCircles = [], samples = [], takeoff = null, marker = AIRLINER_MARKER, airportMark, onAirportMaps, closeUp = false, frame = NO_FRAME, fingerScrolls = false, deep: zoomsIn = false, onView }, handle) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useRef({
    rot: [0, 0] as [number, number],
    scale: 300,
    fitScale: 300,
    fitRot: [0, 0] as [number, number],
    // The first view's scale: fitScale, or nearer on a flight's own globe. And the view fit() last set, as set.
    homeScale: 300,
    // An airport's layout framed as large as the stage holds, where show("layout") goes.
    layoutView: null as { rot: [number, number]; scale: number } | null,
    // The airport's view the globe shows, routes or layout, until it is turned or zoomed away from it.
    named: null as GlobeView | null,
    // Zoomed in past the land: the tracks in view with every point, by flight id, as last drawn.
    lines: null as Map<string, LonLat[][]> | null,
    homeView: { rot: [0, 0] as [number, number], scale: 300 },
    glide: null as Glide | null,
    width: 0,
    height: 0,
    deep: false,
    // How strongly an airport's globe draws what stands at one point of an airport (the land's strength), and 1 elsewhere.
    lift: 1,
    osm: false,
    hover: null as Hover,
    dirty: true,
    colours: null as Colours | null,
    velocity: [0, 0] as [number, number],
    inertia: 0,
    zoom: null as Zooming | null,
  });
  // The track's gaps are worked out again only when its positions change.
  const gapsFor = useRef<{ samples: TrackSample[]; gaps: TrackGap[] }>({ samples: [], gaps: [] });
  // The runways, read the first time the globe is zoomed in on an airport (lib/runways.ts).
  const runways = useRef<{ asked: boolean; all: PlacedRunway[] | null }>({ asked: false, all: null });
  const one = flights.length === 1 ? flights[0]! : null;
  if (gapsFor.current.samples !== samples) gapsFor.current = { samples, gaps: one && samples.length > 1 ? trackGaps(samples, one.from, one.to, one.fromCode, one.toCode) : [] };
  // A flight's recorded positions let the globe zoom on to its taxiing, an airport's layout on to its gates, and
  // Statistics' globe on to any airport's. Without them it comes back within the usual zoom.
  const deep = zoomsIn || samples.length > 1 || frame.length > 0;
  if (state.current.deep !== deep) {
    state.current.deep = deep;
    state.current.scale = within(state.current, state.current.scale);
    state.current.dirty = true;
  }
  const loading = useContext(TrackLoading);
  const data = useRef({ flights, spots, onFlightClick, onAirportClick, contained, greatCircles, samples, takeoff, marker, airportMark, onAirportMaps, gaps: gapsFor.current.gaps, loading, closeUp, frame, fingerScrolls, onView });
  data.current = { flights, spots, onFlightClick, onAirportClick, contained, greatCircles, samples, takeoff, marker, airportMark, onAirportMaps, gaps: gapsFor.current.gaps, loading, closeUp, frame, fingerScrolls, onView };

  const fit = () => {
    const st = state.current;
    const { flights, spots, frame, closeUp } = data.current;
    const marks = [...flights.flatMap(routePoints), ...spots.map((s) => s.at)];
    const min = Math.min(st.width, st.height);
    st.layoutView = null;
    if ((!marks.length && !frame.length) || !min) {
      st.fitRot = [0, -20];
      st.fitScale = min / 2.2 || 300;
      st.homeScale = st.fitScale;
    } else {
      // The zoom is measured from the scale that fits the routes, or an airport's grounds on its globe, so the land
      // fades and the zoom stops where they do on every globe, wherever its first view is.
      const measure = fitOf(frame.length ? frame : marks, st.width, st.height);
      st.fitScale = measure.scale;
      if (frame.length) {
        const close = closeFrame(frame, st.width, st.height, measure.c, LAYOUT_MIN);
        st.layoutView = { rot: close.rot, scale: Math.max(close.scale, st.fitScale) };
      }
      if (st.layoutView && !flights.length) {
        // An airport with no flights to show opens on its layout.
        st.fitRot = [...st.layoutView.rot];
        st.homeScale = st.layoutView.scale;
      } else {
        // The routes, framed as large as the stage holds on a flight's own globe and an airport's, however short.
        const routes = frame.length ? fitOf(marks, st.width, st.height) : measure;
        const close = (closeUp || frame.length > 0) && routes.maxD < Math.PI / 2 - 0.05 ? closeFrame(marks, st.width, st.height, routes.c) : null;
        const [rot, scale]: [[number, number], number] = close && close.scale > routes.scale ? [close.rot, close.scale] : [[-routes.c[0], -routes.c[1]], routes.scale];
        st.fitRot = rot;
        // An airport's routes all show at first: its globe opens no nearer than where the land, and the great
        // circles with it, start to fade (`lift`).
        st.homeScale = frame.length ? Math.min(scale, st.fitScale * NEAREST) : scale;
      }
    }
    st.rot = [...st.fitRot];
    st.scale = within(st, st.homeScale);
    st.homeView = { rot: [...st.rot], scale: st.scale };
    st.zoom = null;
    st.glide = null;
    st.dirty = true;
    name(st.layoutView ? (flights.length ? "routes" : "layout") : null);
  };

  const name = (view: GlobeView | null) => {
    if (state.current.named === view) return;
    state.current.named = view;
    data.current.onView?.(view);
  };

  /** Where an airport's view lies: its routes, the first view, or its layout, within the zoom's limits. */
  const viewOf = (view: GlobeView) => {
    const st = state.current;
    const to = view === "layout" ? st.layoutView : { rot: st.fitRot, scale: st.homeScale };
    return to && { rot: to.rot, scale: within(st, to.scale) };
  };

  // Glides to a view, keeping the airport's layout in sight as the scale changes by thousands of times.
  const glideTo = (to: { rot: [number, number]; scale: number }) => {
    const st = state.current;
    const target = { rot: [...to.rot] as [number, number], scale: within(st, to.scale) };
    st.zoom = null;
    st.inertia = 0;
    if (reducedMotion()) {
      st.glide = null;
      st.rot = target.rot;
      st.scale = target.scale;
      st.dirty = true;
      return;
    }
    const from = { rot: [...st.rot] as [number, number], scale: st.scale };
    const at = st.layoutView ? ([-st.layoutView.rot[0], -st.layoutView.rot[1]] as LonLat) : null;
    const a = at && offsetIn(from, at);
    const b = at && offsetIn(target, at);
    const ms = Math.max(GLIDE_MS, (GLIDE_STEP_MS * Math.abs(Math.log(target.scale / from.scale))) / Math.log(STEP));
    st.glide = { from, to: target, t: performance.now(), ms, about: at && a && b ? { at, from: a, to: b } : null };
    st.dirty = true;
  };

  // Flies from `from` to the view fit() has just set, as the routes shown change (flyPath), unless the reader asks for
  // less motion.
  const flyFrom = (from: GlobeTurn) => {
    const st = state.current;
    if (reducedMotion()) return;
    const to = { rot: [...st.rot] as [number, number], scale: st.scale };
    const path = flyPath(from, to, st.width, st.height, within(st, 0));
    st.glide = { from, to, t: performance.now(), ms: Math.max(GLIDE_MS, GLIDE_STEP_MS * path.steps), path: path.at };
    st.rot = [...from.rot];
    st.scale = from.scale;
    st.dirty = true;
  };

  useImperativeHandle(handle, () => ({
    zoomBy: (factor) => zoomAbout(state.current, factor),
    reset: () => fit(),
    show: (view) => {
      const to = viewOf(view);
      if (!to) return;
      glideTo(to);
      name(view);
    },
  }));

  // Size, colours, and the drawing loop.
  useEffect(() => {
    const el = wrap.current!;
    const cv = canvas.current!;
    const ctx = cv.getContext("2d")!;
    const st = state.current;
    let raf = 0;
    st.colours = readColours();

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      st.width = el.clientWidth;
      st.height = el.clientHeight;
      cv.width = Math.round(st.width * dpr);
      cv.height = Math.round(st.height * dpr);
      cv.style.width = `${st.width}px`;
      cv.style.height = `${st.height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      st.dirty = true;
    };
    resize();
    fit();
    const ro = new ResizeObserver(() => {
      const before = Math.min(st.width, st.height);
      resize();
      const after = Math.min(st.width, st.height);
      if (before) {
        st.scale *= after / before;
        st.fitScale *= after / before;
        st.homeScale *= after / before;
        if (st.layoutView) st.layoutView.scale *= after / before;
      }
    });
    ro.observe(el);
    const recolour = () => {
      st.colours = readColours();
      st.dirty = true;
    };
    const mo = new MutationObserver(recolour);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", recolour);

    const draw = () => {
      const c = st.colours!;
      const { flights: fl, spots: sp, greatCircles: gc } = data.current;
      const proj = geoOrthographic()
        .clipAngle(90)
        .precision(0.4)
        .rotate([st.rot[0], st.rot[1], 0])
        .scale(st.scale)
        .translate([st.width / 2, st.height / 2]);
      const path = geoPath(proj, ctx);
      const centre: LonLat = [-st.rot[0], -st.rot[1]];
      const zoom = st.scale / Math.max(1, st.fitScale);
      // New routes taking the old ones' place: what was not there before fades in as what has gone fades out.
      const sw = swap.current;
      const swapped = sw ? 1 - Math.pow(1 - Math.min(1, (performance.now() - sw.at) / ARRIVE_MS), 3) : 1;
      const fadeIn = (was: boolean) => (sw && !was ? swapped : 1);
      ctx.clearRect(0, 0, st.width, st.height);

      ctx.beginPath();
      path({ type: "Sphere" });
      ctx.fillStyle = c.sphere;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.rule;
      ctx.stroke();

      // Zoomed in nearer than other globes go, the land and the grid fade out, and are left out once gone.
      const fade = mapAlpha(zoom);
      // On a globe of many flights, what stands at one point of an airport, as if it began there, comes and goes with
      // the land: the great circles and what a track does not record, the spotting dots, and the airports' dots and
      // codes. Zoomed in on an airport they would cross its buildings from its middle. A recorded track stays, as it is
      // where the aircraft went. A flight's own globe keeps its great circle and gaps, as references beside its track.
      const lift = data.current.closeUp ? 1 : fade;
      st.lift = lift;
      if (fade > 0) {
        ctx.globalAlpha = fade;
        ctx.beginPath();
        path(geoGraticule10());
        ctx.lineWidth = 0.6;
        ctx.strokeStyle = c.grid;
        ctx.stroke();

        ctx.beginPath();
        for (const f of LAND.features) path(f);
        ctx.fillStyle = c.land;
        ctx.fill();
        ctx.lineWidth = 0.6;
        ctx.strokeStyle = c.landEdge;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // On a flight's globe, the airports fade in as the land fades out: each one's grounds, aprons, taxiways, runways
      // and terminals at their size, under the track (globeAirports.ts), their words placed with the airports' codes.
      let groundLabels: GroundLabel[] = [];
      let osm = false;
      st.lines = null;
      if (st.deep && fade < 1) {
        const rw = runways.current;
        if (!rw.asked) {
          rw.asked = true;
          loadRunways().then(
            (all) => {
              rw.all = all;
              st.dirty = true;
            },
            () => (rw.asked = false),
          );
        }
        const view = Math.asin(Math.min(1, Math.hypot(st.width, st.height) / 2 / st.scale));
        st.lines = tracksInView(fl, centre, view);
        const parts = airportPartsNear(centre, view, () => (st.dirty = true));
        osm = parts.length > 0;
        const ground = { ground: c.airportGround, edge: c.airportEdge, pavement: c.pavement, terminal: c.terminal, runway: c.runway };
        const named = new Set([...fl.flatMap((f) => [f.fromId, f.toId]), ...sp.map((x) => x.airportId)]);
        ctx.globalAlpha = 1 - fade;
        groundLabels = drawAirports(ctx, proj, centre, view, st.scale / METRE_A_PIXEL, ground, rw.all ?? [], parts, (id) => data.current.airportMark?.(id) ?? null, named);
        ctx.globalAlpha = 1;
      }
      if (osm !== st.osm) {
        st.osm = osm;
        data.current.onAirportMaps?.(osm);
      }

      // The great circle beside a flight's recorded track: clearer than the grid, fainter than the track's gaps, as on
      // its flat map.
      if (gc.length) {
        ctx.strokeStyle = c.greatCircle;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        for (const line of gc) path({ type: "LineString", coordinates: line });
        ctx.stroke();
        ctx.setLineDash([]);
      }

      const hoverId = st.hover?.kind === "flight" ? st.hover.f.id : null;
      const lineWidth = Math.min(3, 1.4 + Math.log2(Math.max(1, zoom)) * 0.4);
      const smp = data.current.samples;
      const single = smp.length > 1;
      const shown = (p: LonLat) => (geoDistance(p, centre) < Math.PI / 2 - 0.01 ? (proj(p) as [number, number] | null) : null);
      const drawRoute = (f: MapFlight, width: number, alpha: number) => {
        // Arriving: the great circle it had fades out as the track fades in.
        const a = arriving.current.get(f.id);
        if (f.pending && data.current.loading) alpha *= PENDING_ALPHA;
        if (a) {
          const t = Math.min(1, (performance.now() - a.at) / ARRIVE_MS);
          const k = 1 - Math.pow(1 - t, 3);
          // The great circle it had was waiting, so it fades from faint.
          ctx.globalAlpha = alpha * PENDING_ALPHA * (1 - k) * lift;
          ctx.strokeStyle = c.flown;
          ctx.lineWidth = width;
          ctx.setLineDash([]);
          ctx.beginPath();
          path({ type: "MultiLineString", coordinates: a.was });
          ctx.stroke();
          alpha *= k;
        }
        // A planned flight still to come: its great circle dashed, and on a globe of many flights thinner and fainter.
        const planned = !!f.planned && !single;
        const base = planned && fl.length > 1 ? alpha * 0.7 : alpha;
        ctx.globalAlpha = f.track ? base : base * lift;
        ctx.strokeStyle = c.flown;
        ctx.lineWidth = planned && fl.length > 1 ? width * 0.75 : width;
        ctx.lineCap = f.planned ? "butt" : "round";
        ctx.lineJoin = "round";
        ctx.setLineDash(f.planned ? [6, 5] : []);
        ctx.beginPath();
        path({ type: "MultiLineString", coordinates: st.lines?.get(f.id) ?? f.line });
        ctx.stroke();
        ctx.setLineDash([]);
        // What the track does not record: grey dots, since gold means the aircraft was there.
        if (f.gaps?.length && lift > 0) {
          ctx.globalAlpha = base * lift;
          ctx.strokeStyle = c.ink3;
          ctx.lineWidth = single ? 2 : width;
          ctx.setLineDash(single ? [0.1, 5] : [0.1, 4]);
          ctx.beginPath();
          for (const g of f.gaps) path({ type: "LineString", coordinates: g });
          ctx.stroke();
          ctx.setLineDash([]);
        }
        // A lone position between two gaps, which no line passes through, as a dot, as on the flat maps.
        if (f.lone?.length) {
          ctx.globalAlpha = base;
          ctx.fillStyle = c.flown;
          ctx.strokeStyle = c.paper;
          ctx.lineWidth = single ? 1.5 : 1;
          for (const at of f.lone) {
            const xy = shown(at);
            if (!xy) continue;
            ctx.beginPath();
            ctx.arc(xy[0], xy[1], single ? 3.4 : 2.4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
      };
      // The routes that have gone, fading out under the new ones. Then planned flights, under the flown routes.
      if (sw) for (const f of sw.gone) drawRoute(f, lineWidth, (hoverId ? 0.22 : 0.85) * (1 - swapped));
      for (const f of [...fl].sort((a, b) => Number(!!b.planned) - Number(!!a.planned))) if (f.id !== hoverId) drawRoute(f, lineWidth, (hoverId ? 0.22 : 0.85) * fadeIn(!!sw?.flights.has(f.id)));
      const hovered = hoverId ? fl.find((f) => f.id === hoverId) : undefined;
      if (hovered) drawRoute(hovered, lineWidth + 1.6, 1);
      // A gap under the pointer, over its own dots.
      if (st.hover?.kind === "gap") {
        ctx.strokeStyle = c.ink;
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.setLineDash([0.1, 5]);
        ctx.beginPath();
        path({ type: "LineString", coordinates: [st.hover.g.from, st.hover.g.to] });
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Pointing at the track: where the aircraft was there, from above, turned the way it was going, on a paper disc.
      if (st.hover?.kind === "sample") {
        const p = smp[st.hover.p.i] ? sampleAt(smp, st.hover.p) : null;
        const xy = p && geoDistance(p.at, centre) < Math.PI / 2 - 0.01 ? proj(p.at) : null;
        if (xy) {
          ctx.globalAlpha = 0.9;
          ctx.fillStyle = c.paper;
          ctx.beginPath();
          ctx.arc(xy[0], xy[1], MARKER_DISC, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.save();
          ctx.translate(xy[0], xy[1]);
          ctx.rotate((screenAngle(smp, st.hover.p.i, (q) => proj(q) as [number, number] | null) * Math.PI) / 180);
          const m = data.current.marker;
          ctx.scale(m.scale, m.scale);
          ctx.translate(-m.centre[0], -m.centre[1]);
          const plane = new Path2D(m.path);
          ctx.lineWidth = 1.4 / m.scale;
          ctx.strokeStyle = c.paper;
          ctx.stroke(plane);
          ctx.fillStyle = c.ink;
          ctx.fill(plane);
          ctx.restore();
        }
      }

      // Spotting locations, sized by aircraft seen against the most at one of them; far side hidden. Those that have
      // gone keep the sizes they had.
      const maxAircraft = Math.max(1, ...sp.map((s) => s.aircraft));
      const dots = [...(sw?.goneSpots ?? []).map((s) => ({ s, most: sw!.mostAircraft, alpha: 1 - swapped })), ...sp.map((s) => ({ s, most: maxAircraft, alpha: fadeIn(!!sw?.spots.has(s.code)) }))];
      for (const { s, most, alpha } of dots.sort((a, b) => b.s.aircraft / b.most - a.s.aircraft / a.most)) {
        if (lift === 0 || geoDistance(s.at, centre) > Math.PI / 2 - 0.02) continue;
        const xy = proj(s.at);
        if (!xy) continue;
        const r = 4 + 9 * Math.sqrt(s.aircraft / most);
        ctx.beginPath();
        ctx.arc(xy[0], xy[1], r, 0, Math.PI * 2);
        ctx.fillStyle = c.spotted;
        ctx.globalAlpha = (hoverId ? 0.35 : 1) * lift * alpha;
        ctx.fill();
        ctx.globalAlpha = lift * alpha;
        ctx.lineWidth = 2;
        ctx.strokeStyle = c.paper;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Airports flown through, with labels placed greedily without overlaps. Those of the routes that have gone fade
      // out, and those new to the globe fade in.
      const airports = new Map<string, { at: LonLat; n: number; alpha: number }>();
      const addAirports = (flights: MapFlight[], places: MapSpot[], alpha: (code: string) => number) => {
        const added = new Set<string>();
        for (const f of flights) {
          for (const [code, at] of [[f.fromCode, f.from], [f.toCode, f.to]] as const) {
            if (airports.has(code) && !added.has(code)) continue;
            const a = airports.get(code) ?? { at, n: 0, alpha: alpha(code) };
            a.n++;
            airports.set(code, a);
            added.add(code);
          }
        }
        for (const s of places) if (!airports.has(s.code)) airports.set(s.code, { at: s.at, n: 0, alpha: alpha(s.code) });
      };
      addAirports(fl, sp, (code) => fadeIn(!!sw?.airports.has(code)));
      if (sw) addAirports(sw.gone, sw.goneSpots, () => 1 - swapped);
      // What lies over the globe in its stage (the credit, the hint, the buttons): no label goes under it.
      const at = cv.getBoundingClientRect();
      const boxes: number[][] = [...(el.closest(".globe-stage")?.querySelectorAll(".globe-credit, .globe-hint, .globe-controls, .globe-expand, .globe-views") ?? [])]
        .map((o) => o.getBoundingClientRect())
        .filter((r) => r.width && r.height)
        .map((r) => [r.left - at.left, r.top - at.top, r.right - at.left, r.bottom - at.top]);
      const labels: { code: string; x: number; y: number; n: number; alpha: number }[] = [];
      for (const [code, a] of airports) {
        if (lift === 0 || geoDistance(a.at, centre) > Math.PI / 2 - 0.02) continue;
        const xy = proj(a.at);
        if (!xy) continue;
        const hoverAirport = st.hover?.kind === "airport" && st.hover.a.code === code;
        if (a.n) {
          ctx.globalAlpha = lift * a.alpha;
          ctx.beginPath();
          ctx.arc(xy[0], xy[1], hoverAirport ? 5.5 : 3.5, 0, Math.PI * 2);
          ctx.fillStyle = c.ink;
          ctx.fill();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = c.paper;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        labels.push({ code, x: xy[0], y: xy[1], n: a.n, alpha: a.alpha });
        boxes.push([xy[0] - 5, xy[1] - 5, xy[0] + 5, xy[1] + 5]);
      }
      ctx.font = "600 11px 'Source Sans 3 Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
      ctx.textBaseline = "middle";
      for (const l of labels.sort((a, b) => b.n - a.n)) {
        const w = ctx.measureText(l.code).width;
        const tries: [number, number, CanvasTextAlign][] = [
          [l.x + 8, l.y, "left"],
          [l.x - 8, l.y, "right"],
          [l.x, l.y - 13, "center"],
          [l.x, l.y + 13, "center"],
        ];
        for (const [x, y, align] of tries) {
          const x0 = align === "left" ? x : align === "right" ? x - w : x - w / 2;
          const box = [x0 - 2, y - 7, x0 + w + 2, y + 7];
          if (box[0]! < 2 || box[2]! > st.width - 2 || box[1]! < 2 || box[3]! > st.height - 2) continue;
          if (boxes.some((b) => box[0]! < b[2]! && box[2]! > b[0]! && box[1]! < b[3]! && box[3]! > b[1]!)) continue;
          boxes.push(box);
          ctx.globalAlpha = lift * l.alpha;
          ctx.textAlign = align;
          ctx.lineWidth = 3;
          ctx.strokeStyle = c.paper;
          ctx.strokeText(l.code, x, y);
          ctx.fillStyle = c.ink2;
          ctx.fillText(l.code, x, y);
          ctx.globalAlpha = 1;
          break;
        }
      }
      // The airports' words, best first, where no other word is: a runway's designator just beyond its end.
      ctx.globalAlpha = 1 - fade;
      ctx.textAlign = "center";
      for (const l of groundLabels) {
        const w = ctx.measureText(l.text).width;
        if (l.fit !== undefined && w > l.fit) continue;
        const d = l.ux || l.uy ? 5 + Math.abs(l.ux) * (w / 2 + 2) + Math.abs(l.uy) * 7 : 0;
        const x = l.x + l.ux * d;
        const y = l.y + l.uy * d;
        const box = [x - w / 2 - 2, y - 7, x + w / 2 + 2, y + 7];
        if (box[0]! < 2 || box[2]! > st.width - 2 || box[1]! < 2 || box[3]! > st.height - 2) continue;
        if (boxes.some((b) => box[0]! < b[2]! && box[2]! > b[0]! && box[1]! < b[3]! && box[3]! > b[1]!)) continue;
        boxes.push(box);
        ctx.lineWidth = 3;
        ctx.strokeStyle = c.paper;
        ctx.strokeText(l.text, x, y);
        ctx.fillStyle = l.ink === "ink2" ? c.ink2 : c.ink3;
        ctx.fillText(l.text, x, y);
      }
      ctx.globalAlpha = 1;
    };

    const loop = () => {
      // Moving to a new view: along its path, or the turn and the scale's logarithm eased together.
      if (st.glide) {
        const g = st.glide;
        const k = eased(Math.min(1, (performance.now() - g.t) / g.ms));
        if (g.path) {
          const v = g.path(k);
          st.rot = v.rot;
          st.scale = v.scale;
        } else {
          const dl = ((((g.to.rot[0] - g.from.rot[0]) % 360) + 540) % 360) - 180;
          const straight: [number, number] = [g.from.rot[0] + dl * k, g.from.rot[1] + (g.to.rot[1] - g.from.rot[1]) * k];
          st.scale = g.from.scale * (g.to.scale / g.from.scale) ** k;
          const a = g.about;
          st.rot = a ? (turnFor(a.at, (a.from[0] + (a.to[0] - a.from[0]) * k) / st.scale, (a.from[1] + (a.to[1] - a.from[1]) * k) / st.scale, st.rot) ?? straight) : straight;
        }
        if (k >= 1) {
          st.rot = [...g.to.rot];
          st.scale = g.to.scale;
          st.glide = null;
        }
        st.dirty = true;
      }
      // Draw every frame while a track is arriving, or new routes are taking the old ones' place, until the fade is over.
      if (arriving.current.size) {
        const now = performance.now();
        for (const [id, a] of arriving.current) if (now - a.at >= ARRIVE_MS) arriving.current.delete(id);
        st.dirty = true;
      }
      if (swap.current) {
        if (performance.now() - swap.current.at >= ARRIVE_MS) swap.current = null;
        st.dirty = true;
      }
      // A zoom under way: the spring's exact step, on the scale's logarithm, over the time since the last frame.
      if (st.zoom) {
        const z = st.zoom;
        const now = performance.now();
        const dt = Math.min(0.1, (now - z.t) / 1000);
        z.t = now;
        z.to = within(st, z.to);
        const w = 2 / SMOOTH;
        const c = Math.log(st.scale / z.to);
        const k = z.v + w * c;
        const e = Math.exp(-w * dt);
        const next = (c + k * dt) * e;
        z.v = (z.v - w * k * dt) * e;
        const done = Math.abs(next) < 0.002 && Math.abs(z.v) < 0.05;
        scaleAbout(st, done ? z.to : z.to * Math.exp(next), z.x, z.y, z.at);
        if (done) st.zoom = null;
      }
      if (st.inertia > 0) {
        st.rot = [st.rot[0] + st.velocity[0], Math.max(-89, Math.min(89, st.rot[1] + st.velocity[1]))];
        st.velocity = [st.velocity[0] * 0.92, st.velocity[1] * 0.92];
        st.inertia = Math.hypot(...st.velocity) > 0.02 ? 1 : 0;
        st.dirty = true;
      }
      if (st.dirty) {
        st.dirty = false;
        // An airport's globe shows a view while it is exactly there, however it came: its button, Turn back or the 0
        // key. Turned or zoomed away by hand, it shows neither. Gliding, the view it goes to.
        if (st.layoutView && !st.glide) {
          const routes = viewOf("routes");
          const layout = viewOf("layout");
          name(routes && sameView(st, routes) ? "routes" : layout && sameView(st, layout) ? "layout" : null);
        }
        draw();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      mq.removeEventListener("change", recolour);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A track that arrives while the globe shows fades in over the great circle it replaces, as on the flat maps
  // (maps.tsx, ARRIVE_MS). Tracks arriving is new data too: the globe draws again.
  const seen = useRef(new Map<string, { track: boolean; line: LonLat[][] }>());
  const arriving = useRef(new Map<string, { at: number; was: LonLat[][] }>());
  // New routes taking the place of those the globe showed, as it flies to them: the routes and spotting places that have
  // gone, drawn fading out (with the most aircraft one of those places had, for their sizes), and the flights, places
  // and airport codes shown before, so only what is new fades in.
  const swap = useRef<{ at: number; gone: MapFlight[]; goneSpots: MapSpot[]; mostAircraft: number; flights: Set<string>; spots: Set<string>; airports: Set<string> } | null>(null);
  useEffect(() => {
    const now = performance.now();
    const still = reducedMotion();
    for (const f of flights) {
      const before = seen.current.get(f.id);
      if (before && !before.track && f.track && !still) arriving.current.set(f.id, { at: now, was: before.line });
      seen.current.set(f.id, { track: !!f.track, line: f.line });
    }
    state.current.dirty = true;
  }, [flights]);

  // Tracks starting or stopping to load: the waiting great circles change shade.
  useEffect(() => {
    state.current.dirty = true;
  }, [loading]);

  // New data: redraw; refit when the set of marks changes. The globe flies to the new routes and places, as Statistics'
  // does for another year, the old ones fading out as the new ones fade in (docs/31, "Globe"), from an empty globe or
  // to one too, such as a year still to come. A new airport's layout is a new airport's page, framed at once.
  const frameKey = frame.length + " " + (frame[0]?.join(" ") ?? "");
  const key = flights.map((f) => f.id).join(",") + "|" + spots.map((s) => s.code).join(",") + "|" + frameKey;
  const shown = useRef<{ flights: MapFlight[]; spots: MapSpot[]; frameKey: string } | null>(null);
  useEffect(() => {
    const st = state.current;
    const was = shown.current;
    shown.current = { flights, spots, frameKey };
    if (!st.width) return;
    const from = { rot: [...st.rot] as [number, number], scale: st.scale };
    // An airport's globe the reader put on its layout, or gliding to it, stays there as the period changes, its routes
    // changing round it. One that opened on it, having no flights in the period and no buttons, opens on the routes.
    const keepLayout = !!was && was.frameKey === frameKey && was.flights.length > 0 && st.named === "layout";
    fit();
    if (!was || was.frameKey !== frameKey) return;
    const layout = keepLayout ? viewOf("layout") : null;
    if (layout) {
      st.rot = [...from.rot];
      st.scale = from.scale;
      if (sameView(st, layout)) st.dirty = true;
      else glideTo(layout);
      name("layout");
    } else flyFrom(from);
    if (reducedMotion()) return;
    const ids = new Set(flights.map((f) => f.id));
    const codes = new Set(spots.map((s) => s.code));
    swap.current = {
      at: performance.now(),
      gone: was.flights.filter((f) => !ids.has(f.id)),
      goneSpots: was.spots.filter((s) => !codes.has(s.code)),
      mostAircraft: Math.max(1, ...was.spots.map((s) => s.aircraft)),
      flights: new Set(was.flights.map((f) => f.id)),
      spots: new Set(was.spots.map((s) => s.code)),
      airports: new Set([...was.flights.flatMap((f) => [f.fromCode, f.toCode]), ...was.spots.map((s) => s.code)]),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A flight's own globe, framed before its track came, moves to frame the track as it comes, as a flat map does,
  // unless the reader has moved it since. Still flying to the flight (another flight's page), it flies on to the track.
  const tracked = flights.map((f) => (f.track ? "t" : "-")).join("");
  const wasTracked = useRef(tracked);
  useEffect(() => {
    if (wasTracked.current === tracked) return;
    wasTracked.current = tracked;
    const st = state.current;
    const home = sameView(st, st.homeView) || (!!st.glide && sameView(st.glide.to, st.homeView));
    if (!closeUp || !st.width || !home || st.zoom || st.inertia) return;
    const from = { rot: [...st.rot] as [number, number], scale: st.scale };
    fit();
    flyFrom(from);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracked]);

  // Pointer interaction.
  useEffect(() => {
    const cv = canvas.current!;
    const st = state.current;
    const pointers = new Map<number, { x: number; y: number }>();
    // A drag that `turns` the globe, or a finger's that leaves the page to scroll and may still be a tap (fingerScrolls).
    let drag: { x: number; y: number; rot: [number, number]; moved: number; t: number; coasting: boolean; turns: boolean } | null = null;
    // A touch screen's pinch: the fingers' distance, the scale and the place between them as it began.
    let pinch: { dist: number; scale: number; at: LonLat | null } | null = null;
    // Safari's trackpad pinch under way: the scale it started from, and where the pointer was.
    let gesture: { scale: number; x: number; y: number; at: LonLat | null } | null = null;
    // A finger following the track, by its pointer.
    let following: number | null = null;
    let last = { x: 0, y: 0, t: 0 };
    // The last moments of a drag, for its speed when it ends: one move alone is too uneven to go by.
    let trail: { x: number; y: number; t: number }[] = [];
    let still: ReturnType<typeof setTimeout> | undefined;

    /** Whether a finger here leaves the page to scroll rather than turning the globe (fingerScrolls, in a page). */
    const scrolls = (e: PointerEvent) => data.current.fingerScrolls && data.current.contained && e.pointerType === "touch";

    const local = (e: { clientX: number; clientY: number }) => {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const view = () => ({
      proj: geoOrthographic().clipAngle(90).rotate([st.rot[0], st.rot[1], 0]).scale(st.scale).translate([st.width / 2, st.height / 2]),
      centre: [-st.rot[0], -st.rot[1]] as LonLat,
    });

    /** On a flight's track: the point of it within `radius` pixels of (x, y) (trackStatus.ts), else a gap within 7/12 of that. */
    const trackAt = (x: number, y: number, radius: number) => {
      const { proj, centre } = view();
      const { samples: smp, gaps } = data.current;
      if (smp.length < 2) return null;
      const shown = (p: LonLat) => (geoDistance(p, centre) < Math.PI / 2 - 0.01 ? (proj(p) as [number, number] | null) : null);
      const p = pointOnTrack(smp, smp.map((s) => shown(s.at)), x, y, radius);
      if (p) return { kind: "sample" as const, p };
      for (const g of gaps) {
        const f = geoInterpolate(g.from, g.to);
        let prev: [number, number] | null = null;
        for (let k = 0; k <= 40; k++) {
          const q = shown(f(k / 40) as LonLat);
          if (q && prev && segmentDistance(x, y, prev[0], prev[1], q[0], q[1]) < (radius * 7) / 12) return { kind: "gap" as const, g };
          prev = q;
        }
      }
      return null;
    };

    /** What is under (x, y): a spotting place, an airport, the track, a route. `slack` widens each for a finger. */
    const hitTest = (x: number, y: number, slack = 0) => {
      const { proj, centre } = view();
      const { flights: fl, spots: sp } = data.current;
      const maxAircraft = Math.max(1, ...sp.map((s) => s.aircraft));
      // What an airport's globe has faded out with the land cannot be pointed at.
      const gone = state.current.lift === 0;
      for (const s of sp) {
        if (gone || geoDistance(s.at, centre) > Math.PI / 2) continue;
        const xy = proj(s.at);
        if (xy && Math.hypot(xy[0] - x, xy[1] - y) < 4 + 9 * Math.sqrt(s.aircraft / maxAircraft) + 3 + slack) return { kind: "spot" as const, s };
      }
      for (const a of airportMarks(fl, sp)) {
        if (gone || !a.flights || geoDistance(a.at, centre) > Math.PI / 2) continue;
        const xy = proj(a.at);
        if (xy && Math.hypot(xy[0] - x, xy[1] - y) < 9 + slack) return { kind: "airport" as const, a };
      }
      const onTrack = trackAt(x, y, 12 + slack);
      if (onTrack) return onTrack;
      let best: MapFlight | null = null;
      let bestD = 8 + slack;
      for (const f of fl) {
        if (gone && !f.track) continue;
        // Zoomed in past the land, every point of a recorded track counts, as it is drawn there in full; elsewhere a
        // sample of a route's points is near enough.
        const lines = state.current.lines;
        const deep = !!lines && !!f.track;
        const parts = deep ? [...(lines.get(f.id) ?? f.line), ...(gone ? [] : [routeSamplesOf({ ...f, line: [] })])] : [routePoints(f)];
        for (const pts of parts) {
          const step = deep ? 1 : Math.max(1, Math.floor(pts.length / 120));
          let prev: [number, number] | null = null;
          for (let i = 0; i < pts.length; i += step) {
            const p = pts[i]!;
            if (geoDistance(p, centre) > Math.PI / 2) {
              prev = null;
              continue;
            }
            const xy = proj(p) as [number, number] | null;
            if (!xy) continue;
            if (prev) {
              const d = segmentDistance(x, y, prev[0], prev[1], xy[0], xy[1]);
              if (d < bestD) [bestD, best] = [d, f];
            }
            prev = xy;
          }
        }
      }
      return best ? { kind: "flight" as const, f: best } : null;
    };

    /** Whether two things under the pointer are the same. */
    const sameAs = (a: Hover, b: Hover) =>
      (a?.kind === "flight" && b?.kind === "flight" && a.f.id === b.f.id) ||
      (a?.kind === "spot" && b?.kind === "spot" && a.s.code === b.s.code) ||
      (a?.kind === "airport" && b?.kind === "airport" && a.a.id === b.a.id) ||
      (a?.kind === "sample" && b?.kind === "sample" && a.p.i === b.p.i && a.p.f === b.p.f) ||
      (a?.kind === "gap" && b?.kind === "gap" && a.g === b.g);

    const setHover = (h: Hover, e?: PointerEvent) => {
      if (!sameAs(st.hover, h)) {
        st.hover = h;
        st.dirty = true;
      }
      cv.style.cursor = h?.kind === "sample" || h?.kind === "gap" ? "crosshair" : h ? "pointer" : drag ? "grabbing" : "grab";
      if (h && e) {
        const touch = e.pointerType !== "mouse";
        const tip =
          h.kind === "sample"
            ? sampleTip(data.current.samples, h.p, data.current.takeoff)
            : h.kind === "gap"
              ? gapTip(h.g)
              : h.kind === "flight"
                ? h.f.tip
                : h.kind === "spot"
                  ? h.s.tip(touch)
                  : `<strong>${escHtml(t("format.nameWithCode", { name: h.a.name, code: h.a.code }))}</strong><br><span class="muted">${escHtml(airportTip(data.current.flights, h.a.id, h.a.flights, touch))}</span>`;
        showTip(tip, e.clientX, e.clientY, touch, opener(h));
      } else hideTip();
    };

    /** What a click on `h` opens: a route's flight, or a place's airport, when the globe was given what opens them. */
    const opener = (h: Hover): (() => void) | undefined => {
      const { onFlightClick, onAirportClick } = data.current;
      const airportId = h?.kind === "airport" ? h.a.id : h?.kind === "spot" ? h.s.airportId : null;
      if (h?.kind === "flight" && onFlightClick)
        return () => {
          setHover(null);
          onFlightClick(h.f);
        };
      if (airportId && onAirportClick)
        return () => {
          setHover(null);
          onAirportClick(airportId);
        };
      return undefined;
    };

    const down = (e: PointerEvent) => {
      // Take focus for the arrow keys without the browser scrolling the globe into view.
      e.preventDefault();
      cv.focus({ preventScroll: true });
      cv.setPointerCapture(e.pointerId);
      const p = local(e);
      pointers.set(e.pointerId, p);
      st.inertia = 0;
      st.zoom = null;
      st.glide = null;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y), scale: st.scale, at: placeAt(st, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2) };
        drag = null;
        following = null;
      } else if (e.pointerType !== "mouse" && trackAt(p.x, p.y, 12 + FINGER)) {
        // A finger that lands on the track follows it, the globe still, as on the flat map.
        following = e.pointerId;
        drag = null;
        setHover(trackAt(p.x, p.y, 12 + FINGER), e);
      } else {
        drag = { x: p.x, y: p.y, rot: [...st.rot] as [number, number], moved: 0, t: performance.now(), coasting: false, turns: !scrolls(e) };
        last = { x: p.x, y: p.y, t: performance.now() };
        trail = [last];
      }
      cv.style.cursor = "grabbing";
    };

    const move = (e: PointerEvent) => {
      const p = local(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
      // The fingers' pinch zooms as far as they spread, the place between them staying between them.
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        scaleAbout(st, (pinch.scale * d) / pinch.dist, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2, pinch.at);
        return;
      }
      if (e.pointerId === following) {
        const h = trackAt(p.x, p.y, 64);
        if (h) setHover(h, e);
        return;
      }
      // A finger the page scrolls under: the browser takes it once it moves (cancel, below), and until then it may be a tap.
      if (drag && !drag.turns) {
        drag.moved = Math.max(drag.moved, Math.hypot(p.x - drag.x, p.y - drag.y));
        return;
      }
      if (drag) {
        const k = 57.2958 / st.scale;
        const now = performance.now();
        // Moving again after coasting: the globe follows the pointer from where it has turned to.
        if (drag.coasting) {
          drag = { ...drag, x: p.x, y: p.y, rot: [...st.rot] as [number, number], coasting: false };
          st.inertia = 0;
          trail = [];
        }
        const dx = p.x - drag.x;
        const dy = p.y - drag.y;
        drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
        st.rot = [drag.rot[0] + dx * k, Math.max(-89, Math.min(89, drag.rot[1] - dy * k))];
        trail = [...trail.filter((q) => now - q.t < 80), { x: p.x, y: p.y, t: now }];
        const from = trail[0]!;
        const dt = Math.max(16, now - from.t);
        st.velocity = [((p.x - from.x) * k * 16) / dt, (-(p.y - from.y) * k * 16) / dt];
        last = { x: p.x, y: p.y, t: now };
        st.dirty = true;
        // A finger turning the globe puts away what a tap showed.
        if (drag.moved > 4) {
          if (e.pointerType !== "mouse" && st.hover) setHover(null);
          else hideTip();
        }
        // A trackpad's three-finger drag goes on for a moment after the fingers lift, without moving, before it ends.
        // A drag that stops while still fast coasts at once, as it would have on release.
        clearTimeout(still);
        if (e.pointerType === "mouse")
          still = setTimeout(() => {
            if (drag && !pinch && Math.hypot(...st.velocity) > 0.15) {
              drag.coasting = true;
              st.inertia = 1;
            }
          }, 50);
        return;
      }
      if (e.pointerType === "mouse") setHover(hitTest(p.x, p.y), e);
    };

    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      clearTimeout(still);
      if (e.pointerId === following) {
        following = null;
        return;
      }
      if (pinch && pointers.size < 2) {
        pinch = null;
        drag = null;
        return;
      }
      if (drag?.coasting) {
        drag = null;
      } else if (drag) {
        const p = local(e);
        const clicked = drag.moved < 5;
        const recent = drag.turns && performance.now() - last.t < 60;
        drag = null;
        if (clicked) {
          const finger = e.pointerType !== "mouse";
          const h = hitTest(p.x, p.y, finger ? FINGER : 0);
          const open = opener(h);
          // A finger's first tap on a route or a place shows its tooltip, as a mouse's hover does. A second tap, or a
          // tap on the tooltip (showTip), opens it.
          if (finger && open && !sameAs(st.hover, h)) setHover(h, e);
          else if (open) open();
          else setHover(h, e);
        } else if (recent && Math.hypot(...st.velocity) > 0.15) st.inertia = 1;
      }
      cv.style.cursor = "grab";
    };

    // The browser took the gesture, to scroll the page under a vertical swipe: the globe goes back to where the drag
    // began, without spinning on and without a click.
    const cancel = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      clearTimeout(still);
      following = null;
      if (drag) {
        st.rot = drag.rot;
        st.dirty = true;
      }
      drag = null;
      pinch = null;
      st.inertia = 0;
      hideTip();
      cv.style.cursor = "grab";
    };

    // The page scrolls under a finger unless it lands on the track, and two fingers are the globe's (fingerScrolls): the
    // browser leaves a gesture to the page's script only when its touchstart says so.
    const touchStart = (e: TouchEvent) => {
      if (!data.current.fingerScrolls || !data.current.contained) return;
      const f = e.touches[0];
      if (e.touches.length > 1) e.preventDefault();
      else if (f) {
        const p = local(f);
        if (trackAt(p.x, p.y, 12 + FINGER)) e.preventDefault();
      }
    };

    // A mouse leaving puts away what it pointed at. A finger leaves as it lifts, straight after the tap, so what the tap
    // showed stays until the next touch outside (whenTouchedOutside, below), a drag or another tap, as on the flat map.
    const leave = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && !drag) setHover(null);
    };

    const wheel = (e: WheelEvent) => {
      // A trackpad pinch arrives as a wheel event with ctrlKey set, but in Safari as gesture events (below).
      if (data.current.contained && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (gesture !== null) return;
      const { factor, ease } = wheelZoom(e, st.height);
      const p = local(e);
      zoomAbout(st, factor, p.x, p.y, ease);
    };

    // Safari's trackpad pinch, its scale from the gesture's start, as far as Chrome's (lib/globeZoom.ts). A touch
    // screen's pinch is the pointers' (above).
    const gestureStart = (e: Event) => {
      if (pointers.size) return;
      e.preventDefault();
      const p = local(e as Event & { clientX: number; clientY: number });
      st.inertia = 0;
      st.zoom = null;
      gesture = { scale: st.scale, ...p, at: placeAt(st, p.x, p.y) };
    };
    const gestureChange = (e: Event) => {
      if (gesture === null) return;
      e.preventDefault();
      scaleAbout(st, gesture.scale * (e as Event & { scale: number }).scale ** PINCH, gesture.x, gesture.y, gesture.at);
    };
    const gestureEnd = (e: Event) => {
      if (gesture === null) return;
      e.preventDefault();
      gesture = null;
    };

    const key = (e: KeyboardEvent) => {
      st.glide = null;
      const step = 8 * (st.fitScale / st.scale);
      if (e.key === "ArrowLeft") st.rot = [st.rot[0] + step, st.rot[1]];
      else if (e.key === "ArrowRight") st.rot = [st.rot[0] - step, st.rot[1]];
      else if (e.key === "ArrowUp") st.rot = [st.rot[0], Math.max(-89, st.rot[1] - step)];
      else if (e.key === "ArrowDown") st.rot = [st.rot[0], Math.min(89, st.rot[1] + step)];
      else if (e.key === "+" || e.key === "=") zoomAbout(st, STEP);
      else if (e.key === "-" || e.key === "_") zoomAbout(st, 1 / STEP);
      else if (e.key === "0") {
        st.rot = [...st.fitRot];
        st.scale = within(st, st.homeScale);
        st.zoom = null;
      } else return;
      e.preventDefault();
      st.dirty = true;
    };

    cv.addEventListener("pointerdown", down);
    cv.addEventListener("pointermove", move);
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", cancel);
    cv.addEventListener("pointerleave", leave);
    cv.addEventListener("wheel", wheel, { passive: false });
    cv.addEventListener("touchstart", touchStart, { passive: false });
    const outside = whenTouchedOutside(cv, () => st.hover && setHover(null));
    cv.addEventListener("gesturestart", gestureStart);
    cv.addEventListener("gesturechange", gestureChange);
    cv.addEventListener("gestureend", gestureEnd);
    cv.addEventListener("keydown", key);
    return () => {
      cv.removeEventListener("pointerdown", down);
      cv.removeEventListener("pointermove", move);
      cv.removeEventListener("pointerup", up);
      cv.removeEventListener("pointercancel", cancel);
      cv.removeEventListener("pointerleave", leave);
      cv.removeEventListener("wheel", wheel);
      cv.removeEventListener("touchstart", touchStart);
      outside();
      cv.removeEventListener("gesturestart", gestureStart);
      cv.removeEventListener("gesturechange", gestureChange);
      cv.removeEventListener("gestureend", gestureEnd);
      cv.removeEventListener("keydown", key);
      clearTimeout(still);
      hideTip();
    };
  }, []);

  return (
    <div className={`globe${contained ? " globe--contained" : ""}`} ref={wrap}>
      <canvas ref={canvas} className={`globe__canvas${fingerScrolls && contained ? " globe__canvas--scrolls" : ""}`} tabIndex={0} role="img" aria-label={label} />
    </div>
  );
});

