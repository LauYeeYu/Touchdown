// Turning flights and sightings into map marks.

import { flightAirport, flightName, haversineKm, simplifyTrack, type RefIndex, type Settings, type Sighting, type Store } from "@touchdown/core";
import { t } from "@touchdown/i18n";
import type { MapFlight, MapSpot } from "../components/maps.tsx";
import { esc } from "../components/overlay.tsx";
import { dateOnly, dayShort, distance, shortAirport } from "./format.ts";
import type { FlightView } from "./views.ts";
import { primaryCode, textCode } from "./codes.ts";
import { isGap } from "./trackStatus.ts";

/** A recorded position: where, and when (Unix seconds). */
export interface TrackPoint {
  at: [number, number];
  t: number;
}

/** Recorded track positions per flight id, in order. */
export function trackIndex(store: Store): Map<string, TrackPoint[]> {
  const byTrack = new Map<string, { seq: number; at: [number, number]; t: number }[]>();
  for (const p of store.all("track_points")) {
    const list = byTrack.get(p.trackId) ?? [];
    list.push({ seq: p.seq, at: [p.lon, p.lat], t: p.t });
    byTrack.set(p.trackId, list);
  }
  const out = new Map<string, TrackPoint[]>();
  for (const t of store.all("tracks")) {
    const pts = (byTrack.get(t.id) ?? []).sort((a, b) => a.seq - b.seq).map(({ at, t }) => ({ at, t }));
    if (pts.length > 1) out.set(t.flightId, pts);
  }
  return out;
}

export interface TrackInfo {
  coverage: "complete" | "partial";
  provider: string | null;
  /** Its points are in this browser's copy; they come after the rest of the log when it is read (docs/12). */
  here: boolean;
}

/** Ids of the tracks whose points this browser's copy holds. */
export function tracksHere(store: Store): Set<string> {
  return new Set(store.all("track_points").map((p) => p.trackId));
}

/** Coverage and source of the recorded track per flight id. */
export function trackInfo(store: Store): Map<string, TrackInfo> {
  const here = tracksHere(store);
  return new Map(store.all("tracks").map((t) => [t.flightId, { coverage: t.coverage ?? "complete", provider: t.provider, here: here.has(t.id) }]));
}

// Overview maps draw many flights at a small scale; a few hundred points per track look the same.
const OVERVIEW_TRACK_POINTS = 400;
const GAP_KM = 30;
// Inside a track, a stretch with nothing received for over 10 minutes and 100 km is a gap, drawn dashed (isGap).
// Stored tracks keep a point every few minutes at most, so only a gap in the recording is this long.

/**
 * Map marks for flights: the recorded track where there is one, else the great circle. What a track does not record
 * (from the departure to its first point, gaps inside it, from its last point to the arrival) is drawn dashed, so
 * every route stays whole, as great circles. Tracks are cut to `trackPoints` points; a map of one flight keeps them all.
 * A track cut short can be read again in full (`detail`), for a globe zoomed in on its taxiing.
 */
export function mapFlights(views: FlightView[], ref: RefIndex, unit: Settings["distanceUnit"], bothAirframes: Set<string> = new Set(), store?: Store, trackPoints = OVERVIEW_TRACK_POINTS): MapFlight[] {
  const out: MapFlight[] = [];
  const tracks = store ? trackIndex(store) : new Map<string, TrackPoint[]>();
  const stored = store ? storedTracks(store) : null;
  // Flights with a recorded track whose positions are not in this browser yet: they come after the rest of the log.
  const recorded = new Set(store?.all("tracks").map((t) => t.flightId));
  for (const v of views) {
    // Each airport where it was on the flight's day (docs/13, "Airport history").
    const a = flightAirport(ref, v.f, v.f.fromAirportId);
    const b = flightAirport(ref, v.f, v.f.divertedToAirportId ?? v.f.toAirportId);
    if (!a || !b) continue;
    out.push({
      id: v.f.id,
      from: [a.lon, a.lat],
      to: [b.lon, b.lat],
      // Map labels have room for one code; the tooltip below shows them as text.
      fromCode: primaryCode(a),
      toCode: primaryCode(b),
      fromId: a.id,
      toId: b.id,
      fromName: shortAirport(a, ref),
      toName: shortAirport(b, ref),
      route: v.route ?? "",
      both: !!v.f.airframeId && bothAirframes.has(v.f.airframeId),
      tip: `<strong>${esc(flightName(v.f) ?? t("data.map.flight"))} · ${esc(v.fromCode)} → ${esc(v.toCode)}</strong><br><span class="muted">${v.status === "upcoming" ? `${t("data.map.planned")} · ` : ""}${v.day ? `${dayShort(v.day)} ${v.day.slice(0, 4)}` : t("data.map.noDate")}${v.km ? ` · ${distance(v.km, unit)}` : ""}</span>`,
      ...overviewTrack(tracks.get(v.f.id), [a.lon, a.lat], [b.lon, b.lat], trackPoints, stored ? () => stored(v.f.id) : undefined),
      pending: recorded.has(v.f.id) && !tracks.has(v.f.id),
      planned: v.status === "upcoming",
    });
  }
  return out;
}

export function mapSpots(sightings: Sighting[], ref: RefIndex, bothAirframes: Set<string> = new Set()): MapSpot[] {
  const byAp = new Map<string, { airframes: Set<string>; days: Set<string>; last: string; both: boolean }>();
  for (const s of sightings) {
    if (!s.airportId) continue;
    const v = byAp.get(s.airportId) ?? { airframes: new Set(), days: new Set(), last: "", both: false };
    if (s.airframeId) v.airframes.add(s.airframeId);
    if (s.seenOn) {
      v.days.add(s.seenOn);
      if (s.seenOn > v.last) v.last = s.seenOn;
    }
    if (s.airframeId && bothAirframes.has(s.airframeId)) v.both = true;
    byAp.set(s.airportId, v);
  }
  const out: MapSpot[] = [];
  for (const [id, v] of byAp) {
    const a = ref.airport(id);
    if (!a) continue;
    const code = primaryCode(a);
    const name = shortAirport(id, ref);
    out.push({
      airportId: id,
      name,
      code,
      at: [a.lon, a.lat],
      aircraft: v.airframes.size,
      both: v.both,
      label: t("data.map.spot.label", { name, count: v.airframes.size }),
      tip: (touch) =>
        `<strong>${esc(t("format.nameWithCode", { name, code: textCode(a) }))}</strong><br><span class="muted">${[t("data.map.spot.seen", { aircraft: v.airframes.size, days: v.days.size }), v.last ? t("data.map.spot.last", { date: dateOnly(v.last) }) : null, t("data.map.spot.open", { touch: touch ? "yes" : "no" })].filter(Boolean).join(" · ")}</span>`,
    });
  }
  return out;
}

const km = (a: [number, number], b: [number, number]) => haversineKm({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] });

/** The recorded stretches of a track (split at its gaps) and the gaps between them. */
export function trackRuns(full: TrackPoint[]): { runs: [number, number][][]; gaps: [[number, number], [number, number]][] } {
  const runs: [number, number][][] = [];
  const gaps: [[number, number], [number, number]][] = [];
  let run: [number, number][] = [full[0]!.at];
  for (let i = 1; i < full.length; i++) {
    const a = full[i - 1]!;
    const b = full[i]!;
    if (isGap(a, b)) {
      runs.push(run);
      gaps.push([a.at, b.at]);
      run = [b.at];
    } else run.push(b.at);
  }
  runs.push(run);
  return { runs, gaps };
}

/** A line cut to `share` points, its ends kept. */
const thin = (r: [number, number][], share: number) => (r.length <= share ? r : simplifyTrack(r.map(([lon, lat]) => ({ lon, lat })), share).map((p) => [p.lon, p.lat] as [number, number]));

/**
 * Each flight's stored track, read from the store's rows when first asked for: a globe zoomed in past the land asks for
 * the tracks it shows (MapFlight.detail), so an overview keeps no second copy of every point until then, and after
 * it only the rows' references.
 */
function storedTracks(store: Store): (flightId: string) => TrackPoint[] | undefined {
  let byFlight: Map<string, { seq: number; lon: number; lat: number; t: number }[]> | null = null;
  return (flightId) => {
    if (!byFlight) {
      const byTrack = new Map<string, { seq: number; lon: number; lat: number; t: number }[]>();
      for (const p of store.all("track_points")) {
        const list = byTrack.get(p.trackId);
        if (list) list.push(p);
        else byTrack.set(p.trackId, [p]);
      }
      byFlight = new Map();
      for (const tr of store.all("tracks")) {
        const rows = byTrack.get(tr.id);
        if (rows) byFlight.set(tr.flightId, rows);
      }
    }
    const rows = byFlight.get(flightId);
    return rows && rows.length > 1 ? [...rows].sort((a, b) => a.seq - b.seq).map((p) => ({ at: [p.lon, p.lat] as [number, number], t: p.t })) : undefined;
  };
}

/**
 * A flight's marks from its recorded track: its stretches cut to `points` points in all, each its share, the gaps
 * between them and to its airports, and, where the cut left points out, `detail`, the stretches with every point,
 * read again by `again` when first asked for and then kept.
 */
export function overviewTrack(full: TrackPoint[] | undefined, from: [number, number], to: [number, number], points: number, again?: () => TrackPoint[] | undefined): Pick<MapFlight, "track" | "line" | "gaps" | "lone" | "detail"> {
  if (!full || full.length < 2) return { track: null, line: [[from, to]], gaps: [] };
  const split = trackRuns(full);
  // Each recorded stretch gets its share of the points.
  const runs = split.runs.map((r) => thin(r, Math.max(2, Math.round((points * r.length) / full.length))));
  const cut = runs.some((r, i) => r !== split.runs[i]);
  let kept: [number, number][][] | null = null;
  const detail = () => {
    if (!kept) {
      const pts = again?.();
      kept = pts ? trackRuns(pts).runs.filter((r) => r.length > 1) : null;
    }
    return kept;
  };
  const first = runs[0]![0]!;
  const lastRun = runs[runs.length - 1]!;
  const last = lastRun[lastRun.length - 1]!;
  const gaps: [number, number][][] = [];
  if (km(from, first) > GAP_KM) gaps.push([from, first]);
  gaps.push(...split.gaps);
  if (km(last, to) > GAP_KM) gaps.push([last, to]);
  // A position with a gap on both sides has no line through it: it is drawn as a dot, or it would not show at all.
  const lone = split.runs.filter((r) => r.length === 1).map((r) => r[0]!);
  return { track: runs.flat(), line: runs.filter((r) => r.length > 1), gaps, lone, ...(cut && again && { detail }) };
}
