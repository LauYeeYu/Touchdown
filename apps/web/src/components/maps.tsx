// Maps drawn with d3-geo on Natural Earth land (world-atlas, public domain), following
// docs/23-tracks-and-maps.md: Equal Earth across the full width on wide screens, cropped to the period's
// latitudes; on phones a disc centred on the period (a globe when it fits one hemisphere).

import { useEffect, useRef } from "react";
import { geoAzimuthalEqualArea, geoBounds, geoDistance, geoEqualEarth, geoGraticule10, geoInterpolate, geoOrthographic, geoPath, type GeoProjection } from "d3-geo";
import { scaleSqrt } from "d3-scale";
import { feature } from "topojson-client";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import world from "world-atlas/countries-110m.json";
import { t } from "@touchdown/i18n";
import { esc, hideTip, showTip, whenTouchedOutside } from "./overlay.tsx";
import { AIRLINER_MARKER, gapTip, MARKER_DISC, pointOnTrack, sampleAt, sampleTip, trackGaps, type TrackGap, type TrackMarker, type TrackSample } from "../lib/trackStatus.ts";
import { TrackLoadingNote, useTracksLoading } from "../lib/trackLoading.tsx";
import { reducedMotion } from "../lib/reducedMotion.ts";

/** The least a fitted map shows, in degrees: a single spotting place is framed with its region around it. */
const MIN_LON = 24;
const MIN_LAT = 14;

/** How far from a route's line, in pixels, a finger's tap on the world map still takes it. */
const FINGER_REACH = 10;

/** The world map's places: a finger's tap on one takes it before any route. */
const PLACES = ".spot-hit, .airport-hit, .airport-label";

export type LonLat = [number, number];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const LAND = feature(world as any, (world as any).objects.countries) as unknown as FeatureCollection;
const SVG_NS = "http://www.w3.org/2000/svg";

export interface MapFlight {
  id: string;
  from: LonLat;
  to: LonLat;
  fromCode: string;
  toCode: string;
  fromId: string;
  toId: string;
  fromName: string;
  toName: string;
  route: string; // undirected route key, for highlighting
  both: boolean; // aircraft also photographed
  tip: string; // tooltip HTML (escaped by the caller)
  track?: LonLat[] | null; // recorded track's points; the great circle is drawn when there is none
  line: LonLat[][]; // drawn solid: the recorded stretches, else the great circle
  gaps?: LonLat[][]; // drawn dotted: what a track does not record, joining it to its airports and across its gaps
  /** Recorded positions with a gap on both sides, which no line passes through: each is drawn as a dot. */
  lone?: LonLat[];
  /** It has a recorded track whose positions are not here yet (they load after the page): the great circle stands in. */
  pending?: boolean;
  /** A planned flight still to come: its great circle, dashed, thinner and fainter, under the flown routes (docs/23). */
  planned?: boolean;
}

export interface MapSpot {
  airportId: string;
  name: string;
  code: string;
  at: LonLat;
  aircraft: number;
  both: boolean;
  /** Tooltip HTML (escaped), its hint worded for a finger's tap (`touch`) or a mouse's click. */
  tip: (touch: boolean) => string;
  label: string; // accessible label
}

/**
 * A recorded track that arrives while a map is showing (tracks load after the page) fades in over 400ms while the line
 * it replaces, the great circle, fades out (DESIGN.md, "Motion"). What is there when the map first draws does not move.
 */
export const ARRIVE_MS = 400;

export interface Arrival {
  /** The line the flight had before its track: drawn fading out. */
  was: LonLat[][];
  /** Milliseconds into the fade, for a map drawn again before it ends. */
  elapsed: number;
}

/** Called each time a map draws, with its flights: which of them have just had their track arrive. */
export function useArrivals() {
  const seen = useRef(new Map<string, { track: boolean; line: LonLat[][] }>());
  const arriving = useRef(new Map<string, { at: number; was: LonLat[][] }>());
  return (flights: { id: string; track?: unknown; line: LonLat[][] }[]): ((id: string) => Arrival | null) => {
    const now = performance.now();
    for (const f of flights) {
      const before = seen.current.get(f.id);
      if (before && !before.track && f.track && !reducedMotion()) arriving.current.set(f.id, { at: now, was: before.line });
      seen.current.set(f.id, { track: !!f.track, line: f.line });
    }
    for (const [id, a] of arriving.current) if (now - a.at >= ARRIVE_MS) arriving.current.delete(id);
    return (id) => {
      const a = arriving.current.get(id);
      return a ? { was: a.was, elapsed: now - a.at } : null;
    };
  };
}

/** What a map shows: its projection, and the part of the projected plane its SVG shows (its viewBox), at a width. */
interface View {
  proj: GeoProjection;
  vb: [number, number, number, number];
  width: number;
}

/** A map's move to a new view when a track arrives (DESIGN.md, "Motion"). */
const CAMERA_MS = 450;

/**
 * When a track arrives and the map's view changes for it (its framing takes the track in), the map moves and zooms
 * from the old view to the new one instead of jumping. The new drawing is set where the old one was by the pan and
 * zoom that best carries one onto the other, worked out from points both show, and eased into place; the SVG's height
 * follows, so what is below slides. A view that moved by more than a pan and zoom (another projection, a turn of the
 * globe), a change of width and reduced motion are drawn in place.
 */
function moveCamera(svg: SVGSVGElement, from: View | null, to: View, sample: LonLat[]) {
  if (!from || from.width !== to.width || reducedMotion()) return;
  const pairs: [[number, number], [number, number]][] = [];
  for (const p of sample) {
    const a = from.proj(p);
    const b = to.proj(p);
    if (a && b && Number.isFinite(a[0] + a[1] + b[0] + b[1])) pairs.push([a as [number, number], b as [number, number]]);
  }
  if (pairs.length < 2) return;
  const mean = (i: 0 | 1, axis: 0 | 1) => pairs.reduce((sum, pair) => sum + pair[i][axis], 0) / pairs.length;
  const m0 = [mean(0, 0), mean(0, 1)] as const;
  const m1 = [mean(1, 0), mean(1, 1)] as const;
  let num = 0;
  let den = 0;
  for (const [a, b] of pairs) {
    num += (b[0] - m1[0]) * (a[0] - m0[0]) + (b[1] - m1[1]) * (a[1] - m0[1]);
    den += (b[0] - m1[0]) ** 2 + (b[1] - m1[1]) ** 2;
  }
  const k = den > 0 ? num / den : 1;
  if (!(k > 0.2 && k < 5)) return;
  const d = [m0[0] - k * m1[0], m0[1] - k * m1[1]] as const;
  const off = pairs.reduce((sum, [a, b]) => sum + Math.hypot(k * b[0] + d[0] - a[0], k * b[1] + d[1] - a[1]), 0) / pairs.length;
  if (off > 12) return;
  // On screen the old drawing sat at its point minus its viewBox's corner; the new one is drawn from its own corner.
  const tx = d[0] - from.vb[0] + to.vb[0];
  const ty = d[1] - from.vb[1] + to.vb[1];
  const [h0, h1] = [from.vb[3], to.vb[3]];
  if (Math.abs(k - 1) < 0.003 && Math.abs(tx) < 1 && Math.abs(ty) < 1 && Math.abs(h0 - h1) < 1) return;
  const camera = document.createElementNS("http://www.w3.org/2000/svg", "g");
  camera.append(...svg.childNodes);
  svg.append(camera);
  camera.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
  // The height glides too: the viewBox reaches the taller of the two meanwhile, so nothing is scaled to fit.
  const grows = Math.abs(h0 - h1) >= 1;
  if (grows) {
    svg.setAttribute("viewBox", [to.vb[0], to.vb[1], to.vb[2], Math.max(h0, h1)].join(" "));
    svg.setAttribute("preserveAspectRatio", "xMinYMin slice");
    svg.style.height = `${h0}px`;
  }
  svg.getBoundingClientRect();
  const ease = `${CAMERA_MS}ms cubic-bezier(0.16, 1, 0.3, 1)`;
  camera.style.transition = `transform ${ease}`;
  camera.style.transform = "none";
  if (grows) {
    svg.style.transition = `height ${ease}`;
    svg.style.height = `${h1}px`;
  }
  setTimeout(() => {
    if (!camera.isConnected) return;
    camera.style.transition = "";
    if (grows) {
      svg.setAttribute("viewBox", to.vb.join(" "));
      svg.removeAttribute("preserveAspectRatio");
      svg.style.height = "";
      svg.style.transition = "";
    }
  }, CAMERA_MS + 50);
}

/** Starts an element's arriving or leaving fade where an earlier drawing of it had got to. */
function fadeFrom<E extends SVGElement>(node: E, a: Arrival): E {
  node.style.animationDelay = `${-a.elapsed}ms`;
  return node;
}

function el<K extends keyof SVGElementTagNameMap>(parent: Element, tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent.appendChild(e);
  return e;
}

/** Centre of a set of places on the sphere, and whether they all fit on one hemisphere. */
export function globeCentre(pts: LonLat[]) {
  const rad = Math.PI / 180;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const [lon, lat] of pts) {
    x += Math.cos(lat * rad) * Math.cos(lon * rad);
    y += Math.cos(lat * rad) * Math.sin(lon * rad);
    z += Math.sin(lat * rad);
  }
  const at: LonLat = [Math.atan2(y, x) / rad, Math.atan2(z, Math.hypot(x, y)) / rad];
  return { at, hemisphere: pts.every((p) => geoDistance(p, at) < 1.5) };
}

/**
 * Central meridian for a flat world map: the map's edge goes where the fewest routes cross it, and among
 * equal choices as far as possible from every airport and track point. With routes all round the globe some
 * route has to be cut; this cuts the fewest.
 */
export function centralMeridian(routes: LonLat[][], points: LonLat[]): number {
  if (!routes.length && !points.length) return 10;
  const rel = (lon: number, edge: number) => (((lon - edge) % 360) + 360) % 360;
  let bestEdge = 0;
  let bestScore = Infinity;
  for (let edge = -180; edge < 180; edge += 2) {
    let crossings = 0;
    for (const r of routes) {
      for (let i = 1; i < r.length; i++) {
        const a = r[i - 1]![0];
        const d = ((((r[i]![0] - a + 540) % 360) + 360) % 360) - 180; // shortest signed step in longitude
        const ra = rel(a, edge);
        if (ra + d < 0 || ra + d >= 360) {
          crossings++;
          break; // one cut per route
        }
      }
    }
    let nearest = 180;
    for (const p of points) {
      const x = rel(p[0], edge);
      nearest = Math.min(nearest, x, 360 - x);
    }
    const score = crossings * 1000 - nearest;
    if (score < bestScore) [bestScore, bestEdge] = [score, edge];
  }
  return ((bestEdge + 180 + 540) % 360) - 180;
}

/** Points along a route, what is drawn solid and dashed alike, for framing, centring and pointing. */
/**
 * The second line of an airport's tooltip: its part in the one flight shown, else how many flights the map shows there,
 * then how to open its page, worded for a finger's tap (`touch`) or a mouse's click.
 */
export function airportTip(flights: MapFlight[], id: string, count: number, touch: boolean): string {
  const [only] = flights;
  const how = touch ? "yes" : "no";
  if (flights.length === 1 && only) return t("maps.airport.role", { role: only.fromId === only.toId ? "both" : only.fromId === id ? "from" : "to", touch: how });
  return t("maps.airport.tip", { count, touch: how });
}

export function routeSamplesOf(f: MapFlight): LonLat[] {
  const out: LonLat[] = [];
  for (const part of [...f.line, ...(f.gaps ?? [])]) {
    if (part.length > 60) {
      const step = Math.floor(part.length / 60);
      part.forEach((p, i) => i % step === 0 && out.push(p));
      out.push(part[part.length - 1]!);
      continue;
    }
    for (let i = 1; i < part.length; i++) {
      const at = geoInterpolate(part[i - 1]!, part[i]!);
      for (let k = 0; k <= 10; k++) out.push(at(k / 10) as LonLat);
    }
  }
  return out;
}

/** A geometry's lines as the projection draws them, resampled and clipped, in the map's units. */
function drawnLines(proj: GeoProjection, g: Geometry): [number, number][][] {
  const lines: [number, number][][] = [];
  geoPath(proj, {
    beginPath: () => {},
    moveTo: (x, y) => void lines.push([[x, y]]),
    lineTo: (x, y) => void lines.at(-1)?.push([x, y]),
    closePath: () => {},
    arc: () => {},
  })(g);
  return lines;
}

function routeSamples(flights: MapFlight[]): LonLat[][] {
  return flights.map(routeSamplesOf);
}

function samplePoints(flights: MapFlight[], spots: MapSpot[]): LonLat[] {
  return [...routeSamples(flights).flat(), ...spots.map((s) => s.at)];
}

/**
 * Bring the active flights forward and fade the rest (or clear the highlight), and grey out the muted ones with the
 * airports only they use. Only classes and the drawing order change, so the map keeps its frame.
 */
function applyHighlight(svg: SVGSVGElement, flights: MapFlight[], active: Set<string> | null | undefined, muted: Set<string> | null | undefined) {
  svg.classList.toggle("is-focus-route", !!active?.size);
  const arcs = [...svg.querySelectorAll<SVGElement>(".arc")];
  for (const p of arcs) {
    const id = p.dataset.id ?? "";
    p.classList.toggle("is-active", !!active?.has(id));
    p.classList.toggle("is-muted", !!muted?.has(id));
  }
  for (const h of svg.querySelectorAll<SVGElement>(".arc-hit")) h.classList.toggle("is-muted", !!muted?.has(h.dataset.id ?? ""));
  // Muted in their own layer under the rest, faded as one so routes flown many times do not add up; active on top;
  // each in drawing order, and all under the hit areas.
  const layer = svg.querySelector(".arcs-muted");
  const group = svg.querySelector(".arcs");
  const hits = group?.querySelector(".arc-hit") ?? null;
  const rank = (p: SVGElement) => (p.classList.contains("is-active") ? 1 : 0);
  for (const p of arcs.sort((a, b) => rank(a) - rank(b) || Number(a.dataset.order) - Number(b.dataset.order))) {
    if (p.classList.contains("is-muted")) layer?.append(p);
    else group?.insertBefore(p, hits);
  }
  const used = new Set(flights.filter((f) => !muted?.has(f.id)).flatMap((f) => [f.fromCode, f.toCode]));
  for (const a of svg.querySelectorAll<SVGElement>("[data-code]")) a.classList.toggle("is-muted", !!muted?.size && !used.has(a.dataset.code ?? ""));
}

function useWidth(ref: React.RefObject<Element | null>, onResize: (w: number) => void, deps: unknown[]) {
  useEffect(() => {
    const node = ref.current?.parentElement;
    if (!node) return;
    let last = -1;
    const run = () => {
      const w = Math.max(320, node.clientWidth);
      if (w !== last) {
        last = w;
        onResize(w);
      }
    };
    run();
    const ro = new ResizeObserver(run);
    ro.observe(node);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

interface WorldMapProps {
  flights: MapFlight[];
  spots?: MapSpot[];
  mode?: "auto" | "world" | "fit";
  className?: string;
  onArcEnter?: (f: MapFlight) => void;
  onArcLeave?: (f: MapFlight) => void;
  onArcClick?: (f: MapFlight) => void;
  /** Click on an airport or a spotting location: opens the airport page. */
  onAirportClick?: (airportId: string) => void;
  /** Flights to bring forward; the others fade. */
  activeIds?: Set<string> | null;
  /** Flights a search or a filter leaves out: grey behind the rest, still framing the map. */
  mutedIds?: Set<string> | null;
  label: string;
}

export function WorldMap({ flights, spots = [], mode = "auto", className = "", onArcEnter, onArcLeave, onArcClick, onAirportClick, activeIds, mutedIds, label }: WorldMapProps) {
  const ref = useRef<SVGSVGElement>(null);
  const activeKey = activeIds ? [...activeIds].sort().join(",") : "";
  const mutedKey = mutedIds ? [...mutedIds].sort().join(",") : "";
  const highlight = useRef({ flights, activeIds, mutedIds });
  highlight.current = { flights, activeIds, mutedIds };
  const apply = (svg: SVGSVGElement) => applyHighlight(svg, highlight.current.flights, highlight.current.activeIds, highlight.current.mutedIds);
  const handlers = useRef({ onArcEnter, onArcLeave, onArcClick, onAirportClick });
  handlers.current = { onArcEnter, onArcLeave, onArcClick, onAirportClick };
  const dataKey = flights.map((f) => `${f.id}:${f.track?.length ?? 0}`).join(",") + "|" + spots.map((s) => `${s.code}:${s.aircraft}`).join(",");
  const arrivals = useArrivals();
  const view = useRef<View | null>(null);
  // A finger's first tap on a route, a spotting place or an airport shows what a mouse's hover does, its tooltip and,
  // for a route, its highlight; a second tap on the same opens it. A tap anywhere else puts it away. `finger`: the
  // last pointer down was not a mouse; `shown`: what a tap shows now. `route`: the route a finger came down on, where
  // it touched (`routeAt`), and null on a place.
  const tap = useRef<{ finger: boolean; shown: string | null; arc: MapFlight | null; route: { f: MapFlight; x: number; y: number } | null }>({ finger: false, shown: null, arc: null, route: null });
  // Each route's lines as drawn, in the map's units, for `routeAt`.
  const drawn = useRef<{ f: MapFlight; lines: [number, number][][] }[]>([]);
  const putAway = () => {
    const tc = tap.current;
    if (tc.arc) handlers.current.onArcLeave?.(tc.arc);
    if (tc.shown) hideTip();
    tc.shown = null;
    tc.arc = null;
  };
  /**
   * A finger's first tap on `key`: shows its tooltip (and a route's highlight) and says so, the tap going no further.
   * `open` is what a second tap opens, as a tap on the tooltip does.
   */
  const firstTap = (key: string, tip: string, x: number, y: number, open: (() => void) | null, arc?: MapFlight) => {
    const tc = tap.current;
    if (!tc.finger || tc.shown === key) return false;
    putAway();
    tc.shown = key;
    tc.arc = arc ?? null;
    showTip(tip, x, y, true, open ?? undefined);
    if (arc) handlers.current.onArcEnter?.(arc);
    return true;
  };
  /** The route whose line is nearest the point on screen, within a finger's reach of it, the muted left out. */
  const routeAt = (cx: number, cy: number): MapFlight | null => {
    const m = ref.current?.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(cx, cy).matrixTransform(m.inverse());
    const muted = highlight.current.mutedIds;
    let best: MapFlight | null = null;
    // Of routes as near, the last, whose mouse target is on top.
    let min = FINGER_REACH / Math.hypot(m.a, m.b);
    for (const { f, lines } of drawn.current) {
      if (muted?.has(f.id)) continue;
      for (const line of lines)
        for (let i = 1; i < line.length; i++) {
          const d = segmentDistance(p.x, p.y, line[i - 1]!, line[i]!);
          if (d <= min) [min, best] = [d, f];
        }
    }
    return best;
  };
  // A finger takes a route by the distance from its line to where the finger touched, not by the browser's targets:
  // a phone's browser moves a tap's click onto a target near it, and takes a line's target to be the rectangle round
  // it, so a tap beside a route, or nearer another, would take it.
  useEffect(() => {
    const svg = ref.current!;
    const down = (e: PointerEvent) => {
      const tc = tap.current;
      tc.finger = e.pointerType !== "mouse";
      tc.route = null;
      if (!tc.finger) return;
      // A place under the finger itself takes the tap. The event's target may be one only near it, where the browser
      // moved it to.
      const onPlace = document.elementsFromPoint(e.clientX, e.clientY).some((n) => n.matches(PLACES));
      const f = onPlace ? null : routeAt(e.clientX, e.clientY);
      if (f) tc.route = { f, x: e.clientX, y: e.clientY };
      else if (!(e.target as Element).closest(PLACES)) putAway();
    };
    const click = (e: MouseEvent) => {
      const tc = tap.current;
      if (!tc.finger) return;
      const r = tc.route;
      if (!r) {
        // A place's click goes on to it. One the browser moved onto a route's target, away from every line, goes nowhere.
        if ((e.target as Element).closest(".arc-hit")) e.stopPropagation();
        return;
      }
      // The route's, wherever the browser put the click.
      e.stopPropagation();
      const open = () => {
        putAway();
        handlers.current.onArcClick?.(r.f);
      };
      if (!firstTap(`flight:${r.f.id}`, r.f.tip, r.x, r.y, handlers.current.onArcClick ? open : null, r.f)) open();
    };
    svg.addEventListener("pointerdown", down, true);
    svg.addEventListener("click", click, true);
    const outside = whenTouchedOutside(svg, putAway);
    return () => {
      svg.removeEventListener("pointerdown", down, true);
      svg.removeEventListener("click", click, true);
      outside();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useWidth(
    ref,
    (width) => {
      const svg = ref.current!;
      const m = mode === "auto" ? (width < 720 ? "fit" : "world") : mode;
      /** A place's target: a finger's first tap shows its tooltip, and a click (a second tap) or Enter opens it. */
      const tappable = (node: SVGElement, key: string, tip: string, airportId: string) => {
        const open = handlers.current.onAirportClick
          ? () => {
              putAway();
              hideTip();
              handlers.current.onAirportClick?.(airportId);
            }
          : null;
        if (open) node.classList.add("is-clickable");
        node.addEventListener("click", (ev) => {
          if (!firstTap(key, tip, ev.clientX, ev.clientY, open)) open?.();
        });
        if (open)
          node.addEventListener("keydown", (ev) => {
            if ((ev as KeyboardEvent).key === "Enter") open();
          });
      };
      /** The tooltip a mouse's hover shows over `node`; a finger's is a tap's (`firstTap`). */
      const hoverTip = (node: SVGElement, tip: string, on?: () => void, off?: () => void) => {
        const show = (ev: PointerEvent) => {
          if (ev.pointerType !== "mouse") return;
          showTip(tip, ev.clientX, ev.clientY);
          on?.();
        };
        node.addEventListener("pointerenter", show);
        node.addEventListener("pointermove", (ev) => ev.pointerType === "mouse" && showTip(tip, ev.clientX, ev.clientY));
        node.addEventListener("pointerleave", (ev) => {
          if (ev.pointerType !== "mouse") return;
          hideTip();
          off?.();
        });
      };
      const lines = flights.map((f) => ({ type: "MultiLineString" as const, coordinates: f.line }));
      // The whole route (track and gaps) is what the pointer and the map's framing work with.
      const routes = flights.map((f) => ({ type: "MultiLineString" as const, coordinates: [...f.line, ...(f.gaps ?? [])] }));
      const geoms: Geometry[] = [...routes, ...spots.map((s) => ({ type: "Point" as const, coordinates: s.at }))];
      const fc: FeatureCollection = { type: "FeatureCollection", features: geoms.map((g) => ({ type: "Feature", geometry: g, properties: {} }) as Feature) };
      const pts = samplePoints(flights, spots);
      const centre = centralMeridian(routeSamples(flights), [...flights.flatMap((f) => [f.from, f.to]), ...spots.map((s) => s.at)]);
      let proj: GeoProjection = geoEqualEarth().rotate([-centre, 0]);
      let globe = false;
      let vb: [number, number, number, number];
      if (m === "world") {
        proj.fitWidth(width, { type: "Sphere" });
        // The routes' latitudes and 12° more, but no further than 58°S and 82°N, which leave out Antarctica and the
        // Arctic Ocean. A route that goes past them (Santiago to Sydney reaches 62°S) moves the edge, 6° beyond it.
        const [[, south], [, north]] = geoms.length ? geoBounds(fc) : [[0, -40], [0, 70]];
        const top = proj([centre, Math.min(90, Math.max(Math.min(82, north + 12), north + 6))])![1];
        const bottom = proj([centre, Math.max(-90, Math.min(Math.max(-58, south - 12), south - 6))])![1];
        vb = [0, top, width, bottom - top];
      } else {
        const pad = 28;
        if (width < 600 && geoms.length) {
          const c = globeCentre(pts);
          proj = c.hemisphere
            ? geoOrthographic().rotate([-c.at[0], -c.at[1]]).clipAngle(90)
            : geoAzimuthalEqualArea().rotate([-c.at[0], -c.at[1]]).clipAngle(170);
          globe = true;
        }
        // One place, or a few close together, has no extent to fit: the map frames at least a region around them.
        const [[w0, s0], [e0, n0]] = geoms.length ? geoBounds(fc) : [[0, 0], [0, 0]];
        const lonSpan = (e0 - w0 + 360) % 360;
        const small = geoms.length > 0 && lonSpan < MIN_LON && n0 - s0 < MIN_LAT;
        const [cx, cy] = [w0 + lonSpan / 2, (s0 + n0) / 2];
        const region = { type: "MultiPoint" as const, coordinates: [[cx - MIN_LON / 2, cy - MIN_LAT / 2], [cx + MIN_LON / 2, cy + MIN_LAT / 2]] };
        const target = small ? region : geoms.length ? fc : ({ type: "Sphere" } as const);
        proj.fitExtent([[44, pad], [width - 44, Math.max(240, width * (globe ? 1 : 0.55))]], target as never);
        const [[, y0], [, y1]] = geoPath(proj).bounds(target as never);
        const h = Math.max(220, y1 - y0 + 2 * pad);
        vb = [0, (y0 + y1) / 2 - h / 2, width, h];
      }
      const path = geoPath(proj);
      svg.setAttribute("viewBox", vb.join(" "));
      svg.setAttribute("width", String(width));
      svg.setAttribute("height", String(vb[3]));
      svg.replaceChildren();
      if (globe) el(svg, "path", { class: "sphere", d: path({ type: "Sphere" }) ?? "" });
      el(svg, "path", { class: "graticule", d: path(geoGraticule10()) ?? "" });
      const landG = el(svg, "g", {});
      for (const f of LAND.features) el(landG, "path", { class: "land", d: path(f) ?? "" });

      el(svg, "g", { class: "arcs-muted" });
      const arcs = el(svg, "g", { class: "arcs" });
      const arcPaths: SVGPathElement[] = [];
      let order = 0;
      const arrival = arrivals(flights);
      // Planned flights first, so the flown routes are drawn over them, and found first under a pointer.
      const drawOrder = flights.map((f, i) => [f, i] as const).sort(([a], [b]) => Number(!!b.planned) - Number(!!a.planned));
      drawOrder.forEach(([f, i]) => {
        const d = path(lines[i]!) ?? "";
        const a = arrival(f.id);
        const fresh = a ? " is-arriving" : "";
        if (a) fadeFrom(el(arcs, "path", { class: "arc arc--leaving", d: path({ type: "MultiLineString", coordinates: a.was }) ?? "" }), a);
        const line = el(arcs, "path", { class: `arc${f.track ? " arc--track" : ""}${f.pending ? " arc--pending" : ""}${f.planned ? " arc--planned" : ""}${f.both ? " is-both" : ""}${fresh}`, "data-id": f.id, "data-route": f.route, "data-order": order++, d });
        arcPaths.push(a ? fadeFrom(line, a) : line);
        for (const g of f.gaps ?? []) {
          const gap = el(arcs, "path", { class: `arc arc--gap${f.both ? " is-both" : ""}${fresh}`, "data-id": f.id, "data-route": f.route, "data-order": order++, d: path({ type: "LineString", coordinates: g }) ?? "" });
          if (a) fadeFrom(gap, a);
        }
      });
      // A lone position between two gaps, which no line passes through, as a dot.
      for (const f of flights) {
        const a = arrival(f.id);
        for (const at of f.lone ?? []) {
          const xy = path({ type: "Point", coordinates: at }) ? (proj(at) as [number, number] | null) : null;
          if (xy) {
            const dot = el(arcs, "circle", { class: `arc arc--lone${f.both ? " is-both" : ""}${a ? " is-arriving" : ""}`, "data-id": f.id, "data-route": f.route, "data-order": order++, cx: xy[0], cy: xy[1], r: 2.4 });
            if (a) fadeFrom(dot, a);
          }
        }
      }
      // A mouse's target along each route. A finger's tap finds its route by distance (`routeAt`).
      drawOrder.forEach(([f, i]) => {
        const hit = el(arcs, "path", { class: "arc-hit", "data-id": f.id, d: path(routes[i]!) ?? "" });
        hoverTip(
          hit,
          f.tip,
          () => handlers.current.onArcEnter?.(f),
          () => handlers.current.onArcLeave?.(f),
        );
        hit.addEventListener("click", () => {
          putAway();
          handlers.current.onArcClick?.(f);
        });
      });
      drawn.current = flights.map((f, i) => ({ f, lines: drawnLines(proj, routes[i]!) }));

      const spotR = new Map<string, number>();
      // Each place's tooltip by its code, for its label too.
      const tips = new Map<string, string>();
      if (spots.length) {
        const max = Math.max(...spots.map((s) => s.aircraft), 1);
        const r = scaleSqrt().domain([0, max]).range([4, width < 600 ? 9 : 13]);
        const g = el(svg, "g", {});
        for (const s of [...spots].sort((a, b) => b.aircraft - a.aircraft)) {
          const xy = proj(s.at);
          if (!xy) continue;
          spotR.set(s.code, r(s.aircraft));
          const c = el(g, "circle", { class: `spot${s.both ? " is-both" : ""}`, cx: xy[0], cy: xy[1], r: r(s.aircraft), tabindex: 0, role: "link", "aria-label": t("maps.spot.label", { label: s.label }) });
          // A target at least 24px across over it, so a small place is easy to point at and tap.
          const hit = el(g, "circle", { class: "spot-hit", cx: xy[0], cy: xy[1], r: Math.max(12, r(s.aircraft)), "aria-hidden": "true" });
          tips.set(s.code, s.tip(true));
          hoverTip(
            hit,
            s.tip(false),
            () => c.classList.add("is-hover"),
            () => c.classList.remove("is-hover"),
          );
          tappable(hit, `place:${s.code}`, s.tip(true), s.airportId);
          if (handlers.current.onAirportClick) {
            c.classList.add("is-clickable");
            c.addEventListener("keydown", (ev) => {
              if ((ev as KeyboardEvent).key === "Enter") handlers.current.onAirportClick?.(s.airportId);
            });
          }
        }
      }

      // Airports flown through, labelled greedily: no overlaps, nothing outside the frame.
      const visits = new Map<string, { n: number; at: LonLat; code: string; name: string; id: string }>();
      for (const f of flights) {
        for (const [code, at, id, name] of [[f.fromCode, f.from, f.fromId, f.fromName], [f.toCode, f.to, f.toId, f.toName]] as const) {
          const v = visits.get(code) ?? { n: 0, at, code, name, id };
          v.n++;
          visits.set(code, v);
        }
      }
      const apG = el(svg, "g", {});
      for (const [code, v] of visits) {
        if (spotR.has(code)) continue;
        const xy = proj(v.at);
        if (!xy) continue;
        const dot = el(apG, "circle", { class: "airport", "data-code": code, cx: xy[0], cy: xy[1], r: 4 });
        // A larger invisible target, so the small dot is easy to point at and tap.
        const hit = el(apG, "circle", { class: "airport-hit", cx: xy[0], cy: xy[1], r: 12, tabindex: 0, role: "link", "aria-label": t("maps.airport.label", { name: v.name, count: v.n }) });
        const tip = (touch: boolean) => `<strong>${esc(t("format.nameWithCode", { name: v.name, code }))}</strong><br><span class="muted">${esc(airportTip(flights, v.id, v.n, touch))}</span>`;
        tips.set(code, tip(true));
        hoverTip(
          hit,
          tip(false),
          () => dot.classList.add("is-hover"),
          () => dot.classList.remove("is-hover"),
        );
        tappable(hit, `place:${code}`, tip(true), v.id);
      }
      const spotIds = new Map(spots.map((s) => [s.code, s.airportId]));
      const marks = [...new Set([...visits.keys(), ...spotR.keys()])]
        .map((code) => {
          const at = visits.get(code)?.at ?? spots.find((s) => s.code === code)!.at;
          return { code, id: visits.get(code)?.id ?? spotIds.get(code) ?? "", xy: proj(at), r: spotR.get(code) ?? 4, weight: (visits.get(code)?.n ?? 0) * 2 + (spotR.get(code) ?? 0) };
        })
        .filter((d): d is { code: string; id: string; xy: [number, number]; r: number; weight: number } => !!d.xy);
      const boxes = marks.map((d) => [d.xy[0] - d.r - 1, d.xy[1] - d.r - 1, d.xy[0] + d.r + 1, d.xy[1] + d.r + 1]);
      const frame = [vb[0] + 2, vb[1] + 2, vb[0] + vb[2] - 2, vb[1] + vb[3] - 2];
      const blocked = (b: number[], self: number) =>
        b[0]! < frame[0]! || b[1]! < frame[1]! || b[2]! > frame[2]! || b[3]! > frame[3]! ||
        boxes.some((o, i) => i !== self && b[0]! < o[2]! && b[2]! > o[0]! && b[1]! < o[3]! && b[3]! > o[1]!);
      marks
        .map((d, i) => ({ ...d, i }))
        .sort((a, b) => b.weight - a.weight)
        .forEach((d) => {
          const off = d.r + 4;
          const w = d.code.length * 7.2 + 2;
          const [x, y] = d.xy;
          const tries: [number, number, string, number[]][] = [
            [x + off, y + 4, "start", [x + off, y - 7, x + off + w, y + 5]],
            [x - off, y + 4, "end", [x - off - w, y - 7, x - off, y + 5]],
            [x, y - off - 3, "middle", [x - w / 2, y - off - 14, x + w / 2, y - off - 2]],
            [x, y + off + 10, "middle", [x - w / 2, y + off, x + w / 2, y + off + 12]],
          ];
          const pick = tries.find((t) => !blocked(t[3], d.i));
          if (!pick) return;
          boxes.push(pick[3]);
          const t = el(apG, "text", { class: "airport-label is-link", "data-code": d.code, x: pick[0], y: pick[1], "text-anchor": pick[2] });
          t.textContent = d.code;
          if (d.id) tappable(t, `place:${d.code}`, tips.get(d.code) ?? "", d.id);
        });
      apply(svg);
      const now: View = { proj, vb, width };
      moveCamera(svg, flights.some((f) => arrival(f.id)?.elapsed === 0) ? view.current : null, now, pts);
      view.current = now;
    },
    [dataKey, mode],
  );

  // Highlighting only toggles classes, so it never redraws the map; a redraw applies it again.
  useEffect(() => {
    if (ref.current) apply(ref.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, mutedKey, dataKey]);

  // While tracks load, the great circles waiting for theirs are drawn fainter (CSS) and the corner says so.
  const waiting = flights.filter((f) => f.pending).length;
  const loading = useTracksLoading(waiting);
  useEffect(() => {
    ref.current?.classList.toggle("is-loading-tracks", loading);
  }, [loading]);
  return (
    <div className="map-box">
      <svg className={`map ${className}`} ref={ref} role="img" aria-label={label} />
      <TrackLoadingNote waiting={waiting} total={flights.filter((f) => f.pending || f.track).length} />
    </div>
  );
}

interface FlightMapProps {
  from: LonLat;
  to: LonLat;
  fromCode: string;
  toCode: string;
  /** Drawn solid: the recorded stretches, else the great circle. */
  line: LonLat[][];
  /** Drawn dashed: what the track does not record. */
  gaps?: LonLat[][];
  /** Recorded positions with a gap on both sides, drawn as dots. */
  lone?: LonLat[];
  recorded: boolean;
  /** It has a recorded track whose positions are not here yet: the great circle stands in until they come. */
  pending?: boolean;
  label: string;
  onAirportClick?: (which: "from" | "to") => void;
  /** The track's recorded positions: pointing at one shows the aircraft's state there, at a gap what is missing. */
  samples?: TrackSample[];
  /** Takeoff in Unix seconds, for the time since takeoff. */
  takeoff?: number | null;
  /** The aircraft drawn at a recorded position: its type from above, else the usual airliner. */
  marker?: TrackMarker;
}

/** What the pointer can find on a flight map, as last drawn. */
interface TrackHover {
  /** Each recorded position on screen; null on the far side of the globe. */
  points: ([number, number] | null)[];
  gaps: { gap: TrackGap; screen: [number, number][] }[];
  proj: GeoProjection;
  path: ReturnType<typeof geoPath>;
  /** Over the gaps: a gap under the pointer. */
  gapLayer: SVGGElement;
  /** Over everything: the aircraft at a position under the pointer. */
  layer: SVGGElement;
}

/** The way a position's aircraft points on screen: towards the next position, or on from the one before for the last. */
export function screenAngle(samples: TrackSample[], i: number, proj: (p: LonLat) => [number, number] | null): number {
  const last = i === samples.length - 1;
  if (samples.length < 2) return 0;
  const [a, b] = last ? [samples[i - 1]!.at, samples[i]!.at] : [samples[i]!.at, samples[i + 1]!.at];
  const f = geoInterpolate(a, b);
  const s0 = proj(f(last ? 0.98 : 0) as LonLat);
  const s1 = proj(f(last ? 1 : 0.02) as LonLat);
  return s0 && s1 ? (Math.atan2(s1[1] - s0[1], s1[0] - s0[0]) * 180) / Math.PI + 90 : 0;
}

export function FlightMap({ from, to, fromCode, toCode, line, gaps = [], lone = [], recorded, pending = false, label, onAirportClick, samples = [], takeoff = null, marker = AIRLINER_MARKER }: FlightMapProps) {
  const ref = useRef<SVGSVGElement>(null);
  const clickRef = useRef(onAirportClick);
  clickRef.current = onAirportClick;
  const hover = useRef<TrackHover | null>(null);
  const track = useRef({ samples, takeoff, marker });
  track.current = { samples, takeoff, marker };
  const arrivals = useArrivals();
  const view = useRef<View | null>(null);
  useWidth(
    ref,
    (width) => {
      const svg = ref.current!;
      const height = width < 600 ? 280 : 430;
      const mid = geoInterpolate(from, to)(0.5);
      const coords = [...line.flat(), ...gaps.flat()];
      // A flight that turned back without a track is one place (core turnedBack): framed with about 150 km round it.
      const points = [...coords, from, to];
      const one = points.every((p) => Math.abs(p[0] - from[0]) < 0.01 && Math.abs(p[1] - from[1]) < 0.01);
      const framed: [number, number][] = one ? [...points, [from[0] - 1.4, from[1] - 1.4], [from[0] + 1.4, from[1] + 1.4]] : points;
      const proj = geoOrthographic()
        .rotate([-mid[0], -mid[1]])
        .clipAngle(90)
        .fitExtent([[56, 40], [width - 56, height - 36]], { type: "MultiPoint", coordinates: framed });
      const path = geoPath(proj);
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.setAttribute("width", String(width));
      svg.setAttribute("height", String(height));
      svg.replaceChildren();
      el(svg, "path", { class: "sphere", d: path({ type: "Sphere" }) ?? "" });
      el(svg, "path", { class: "graticule", d: path(geoGraticule10()) ?? "" });
      const landG = el(svg, "g", {});
      for (const f of LAND.features) el(landG, "path", { class: "land", d: path(f) ?? "" });
      const gc = { type: "LineString" as const, coordinates: [from, to] };
      let gapLayer: SVGGElement | null = null;
      // The track arriving while the page shows (its positions, which load after the page): it fades in as the great
      // circle it replaces fades out.
      const here = recorded && track.current.samples.length > 1;
      const a = arrivals([{ id: "this", track: here, line: here ? line : [[from, to]] }])("this");
      const fresh = a ? " is-arriving" : "";
      const arriving = <E extends SVGElement>(node: E) => (a ? fadeFrom(node, a) : node);
      if (recorded) {
        el(svg, "path", { class: "gc", d: path(gc) ?? "" });
        if (a) fadeFrom(el(svg, "path", { class: "gc gc--primary gc--leaving", d: path(gc) ?? "" }), a);
        const runs = { type: "MultiLineString" as const, coordinates: line };
        arriving(el(svg, "path", { class: `track-halo${fresh}`, d: path(runs) ?? "" }));
        arriving(el(svg, "path", { class: `track${fresh}`, d: path(runs) ?? "" }));
        for (const g of gaps) arriving(el(svg, "path", { class: `track track--gap${fresh}`, d: path({ type: "LineString", coordinates: g }) ?? "" }));
        gapLayer = el(svg, "g", { class: "track-hover" });
        // A lone position between two gaps, which no line passes through, as a dot.
        for (const at of lone) {
          const xy = geoDistance(at, mid) < Math.PI / 2 - 0.01 ? (proj(at) as [number, number] | null) : null;
          if (xy) arriving(el(svg, "circle", { class: `track-lone${fresh}`, cx: xy[0], cy: xy[1], r: 3.4 }));
        }
      } else el(svg, "path", { class: "gc gc--primary", d: path(gc) ?? "" });
      // One airport for a flight that turned back: drawn and named once.
      const sameEnds = Math.abs(from[0] - to[0]) < 0.01 && Math.abs(from[1] - to[1]) < 0.01;
      const ends = sameEnds ? ([[from, fromCode, "start", "from"]] as const) : ([[from, fromCode, "end", "from"], [to, toCode, "start", "to"]] as const);
      for (const [at, code, anchor, which] of ends) {
        const xy = proj(at);
        if (!xy) continue;
        el(svg, "circle", { class: "airport", cx: xy[0], cy: xy[1], r: 5 });
        const text = el(svg, "text", { class: "airport-label is-link is-clickable", x: xy[0] + (anchor === "end" ? -10 : 10), y: xy[1] + 4, "text-anchor": anchor, style: "font-size:13px" });
        text.textContent = code;
        const hit = el(svg, "circle", { class: "airport-hit is-clickable", cx: xy[0], cy: xy[1], r: 12, tabindex: 0, role: "link", "aria-label": t("maps.airport.open", { code }) });
        for (const node of [text, hit]) {
          node.addEventListener("click", () => clickRef.current?.(which));
          node.addEventListener("keydown", (ev) => {
            if ((ev as KeyboardEvent).key === "Enter") clickRef.current?.(which);
          });
        }
      }
      // The recorded positions and the gaps, as the pointer finds them; the marker is drawn over everything.
      const { samples: pts } = track.current;
      if (recorded && gapLayer && pts.length > 1) {
        const shown = (p: LonLat) => geoDistance(p, mid) < Math.PI / 2 - 0.01;
        const onScreen = (p: LonLat) => (shown(p) ? (proj(p) as [number, number] | null) : null);
        hover.current = {
          points: pts.map((s) => onScreen(s.at)),
          gaps: trackGaps(pts, from, to, fromCode, toCode).map((gap) => {
            const f = geoInterpolate(gap.from, gap.to);
            return { gap, screen: Array.from({ length: 41 }, (_, k) => onScreen(f(k / 40) as LonLat)).filter((q): q is [number, number] => !!q) };
          }),
          proj,
          path,
          gapLayer,
          layer: el(svg, "g", { class: "track-hover" }),
        };
      } else hover.current = null;
      // The track arriving: the map moves and zooms to take it in, from the view it had.
      const flat = line.flat();
      const step = Math.max(1, Math.floor(flat.length / 60));
      const now: View = { proj, vb: [0, 0, width, height], width };
      moveCamera(svg, a?.elapsed === 0 ? view.current : null, now, [from, to, ...flat.filter((_, i) => i % step === 0)]);
      view.current = now;
    },
    [from.join(), to.join(), line.map((l) => l.length).join(), gaps.length, samples.length],
  );

  // Pointing at the track: the nearest point of it within 14px, between recorded positions too, else a gap within 8px,
  // and for a finger twice as far. A finger that lands on the track follows it: the page does not scroll under it, and
  // the aircraft and its state go with the finger, the nearest point within 64px, until it lifts. Anywhere else a
  // finger scrolls the page.
  useEffect(() => {
    const svg = ref.current!;
    let following: number | null = null;
    // Only what the track showed: the tooltip is the page's, and a chart may be showing it.
    const clear = () => {
      const h = hover.current;
      if (!h?.layer.hasChildNodes() && !h?.gapLayer.hasChildNodes()) return;
      h.layer.replaceChildren();
      h.gapLayer.replaceChildren();
      hideTip();
    };
    /** The point under (cx, cy) in the map's units, and the recorded position or gap within `radius` pixels of it. */
    const find = (cx: number, cy: number, radius: number) => {
      const h = hover.current;
      if (!h) return null;
      const r = svg.getBoundingClientRect();
      const k = svg.viewBox.baseVal.width / r.width;
      const [x, y] = [(cx - r.left) * k, (cy - r.top) * k];
      const p = pointOnTrack(track.current.samples, h.points, x, y, radius * k);
      if (p) return { kind: "sample" as const, p };
      const g = h.gaps.find(({ screen }) => screen.some((a, n) => n > 0 && segmentDistance(x, y, screen[n - 1]!, a) < (radius * k * 8) / 14));
      return g ? { kind: "gap" as const, g } : null;
    };
    const show = (e: PointerEvent, radius: number) => {
      const h = hover.current;
      if (!h) return;
      h.layer.replaceChildren();
      h.gapLayer.replaceChildren();
      if ((e.target as Element).closest(".is-clickable")) return hideTip();
      const touch = e.pointerType !== "mouse";
      const found = find(e.clientX, e.clientY, radius);
      if (found?.kind === "sample") {
        const { samples: pts, takeoff: off, marker: m } = track.current;
        const q = h.proj(sampleAt(pts, found.p).at) ?? h.points[found.p.i]!;
        const angle = screenAngle(pts, found.p.i, (p) => h.proj(p) as [number, number] | null);
        el(h.layer, "circle", { class: "track-hover__disc", cx: q[0], cy: q[1], r: MARKER_DISC });
        el(h.layer, "path", { class: "track-hover__plane", d: m.path, transform: `translate(${q[0]} ${q[1]}) rotate(${angle.toFixed(1)}) scale(${m.scale}) translate(${-m.centre[0]} ${-m.centre[1]})` });
        showTip(sampleTip(pts, found.p, off), e.clientX, e.clientY, touch);
        return;
      }
      if (found?.kind === "gap") {
        el(h.gapLayer, "path", { class: "track-hover__gap", d: h.path({ type: "LineString", coordinates: [found.g.gap.from, found.g.gap.to] }) ?? "" });
        showTip(gapTip(found.g.gap), e.clientX, e.clientY, touch);
        return;
      }
      hideTip();
    };
    const onTrack = (cx: number, cy: number, target: EventTarget | null) => !(target as Element | null)?.closest(".is-clickable") && !!find(cx, cy, 28);
    const move = (e: PointerEvent) => {
      if (e.pointerType === "mouse") show(e, 14);
      else if (e.pointerId === following) show(e, 64);
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      if (onTrack(e.clientX, e.clientY, e.target)) {
        following = e.pointerId;
        svg.setPointerCapture(e.pointerId);
      }
      show(e, 28);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId === following) following = null;
    };
    // The page scrolls under a finger unless it lands on the track: there the gesture is the map's.
    const touchStart = (e: TouchEvent) => {
      const f = e.touches[0];
      if (e.touches.length === 1 && f && onTrack(f.clientX, f.clientY, e.target)) e.preventDefault();
    };
    const leave = (e: PointerEvent) => e.pointerType === "mouse" && clear();
    const outside = whenTouchedOutside(svg, clear);
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerdown", down);
    svg.addEventListener("pointerup", up);
    svg.addEventListener("pointercancel", up);
    svg.addEventListener("pointerleave", leave);
    svg.addEventListener("touchstart", touchStart, { passive: false });
    return () => {
      svg.removeEventListener("pointermove", move);
      svg.removeEventListener("pointerdown", down);
      svg.removeEventListener("pointerup", up);
      svg.removeEventListener("pointercancel", up);
      svg.removeEventListener("pointerleave", leave);
      svg.removeEventListener("touchstart", touchStart);
      outside();
      hideTip();
    };
  }, []);
  const loading = useTracksLoading(pending ? 1 : 0);
  useEffect(() => {
    ref.current?.classList.toggle("is-loading-tracks", loading);
  }, [loading]);
  return (
    <div className="map-box">
      <svg className="map" ref={ref} role="img" aria-label={label} />
      <TrackLoadingNote waiting={pending ? 1 : 0} total={1} one />
    </div>
  );
}

/** The distance from a point to a segment on screen. */
function segmentDistance(x: number, y: number, [ax, ay]: [number, number], [bx, by]: [number, number]): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}
