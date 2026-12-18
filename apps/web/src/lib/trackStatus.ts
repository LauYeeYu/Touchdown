// The aircraft's state at a point of a flight's track, for the hover on the flight's map and globe (docs/23, "Maps in
// the app"): the time, height, climb or descent, speed, track and position, as Flightradar24 shows them. At a recorded
// position, what was recorded; between two, an estimate along the line between them, which says so. Pointing at a
// gap says what is missing there.

import { geoInterpolate } from "d3-geo";
import { haversineKm, type Store } from "@touchdown/core";
import { rich, t } from "@touchdown/i18n";
import { esc } from "../components/overlay.tsx";
import { dayShort } from "./format.ts";

type LonLat = [number, number];

/** A recorded position with what was recorded there. */
export interface TrackSample {
  at: LonLat;
  /** Unix seconds. */
  t: number;
  altitudeFt: number | null;
  groundSpeedKt: number | null;
  headingDeg: number | null;
}

/** A stretch of the route with no position recorded: between two positions, or between an airport and the track. */
export interface TrackGap {
  from: LonLat;
  to: LonLat;
  /** The positions either side; null at an airport. */
  before: TrackSample | null;
  after: TrackSample | null;
  /** The airport at the open end, for the stretches before the first position and after the last. */
  airport: string | null;
}

// As the maps split a track (mapdata.ts): nothing for over 10 minutes and 100 km is a gap; a track that starts or ends
// over 30 km from its airport leaves that stretch unrecorded.
const GAP_INSIDE_S = 10 * 60;
const GAP_INSIDE_KM = 100;
const GAP_AIRPORT_KM = 30;

const km = (a: LonLat, b: LonLat) => haversineKm({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] });

/** Whether nothing was recorded between two consecutive positions. */
export function isGap(a: { at: LonLat; t: number }, b: { at: LonLat; t: number }): boolean {
  return b.t - a.t > GAP_INSIDE_S && km(a.at, b.at) > GAP_INSIDE_KM;
}

/** The recorded positions of a flight's track, in order; none when it has no track or its points are not here yet. */
export function trackSamples(store: Store, flightId: string): TrackSample[] {
  const track = store.all("tracks").find((t) => t.flightId === flightId);
  if (!track) return [];
  return store
    .all("track_points")
    .filter((p) => p.trackId === track.id)
    .sort((a, b) => a.seq - b.seq)
    .map((p) => ({ at: [p.lon, p.lat] as LonLat, t: p.t, altitudeFt: p.altitudeFt, groundSpeedKt: p.groundSpeedKt, headingDeg: p.headingDeg }));
}

/** The stretches of a route its track does not record. */
export function trackGaps(samples: TrackSample[], from: LonLat, to: LonLat, fromCode: string, toCode: string): TrackGap[] {
  if (samples.length < 2) return [];
  const out: TrackGap[] = [];
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (km(from, first.at) > GAP_AIRPORT_KM) out.push({ from, to: first.at, before: null, after: first, airport: fromCode });
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    if (isGap(a, b)) out.push({ from: a.at, to: b.at, before: a, after: b, airport: null });
  }
  if (km(last.at, to) > GAP_AIRPORT_KM) out.push({ from: last.at, to, before: last, after: null, airport: toCode });
  return out;
}

/** Feet a minute, from the positions either side within 20 minutes; null when there is none, or no height. */
export function verticalSpeed(samples: TrackSample[], i: number): number | null {
  const p = samples[i]!;
  if (p.altitudeFt === null) return null;
  const rates: number[] = [];
  for (const q of [samples[i - 1], samples[i + 1]]) {
    if (!q || q.altitudeFt === null || q.t === p.t || Math.abs(q.t - p.t) > 1200) continue;
    rates.push((q.altitudeFt - p.altitudeFt) / (q.t - p.t));
  }
  return rates.length ? (rates.reduce((x, y) => x + y, 0) / rates.length) * 60 : null;
}

/** Degrees from north from one position to the next. */
export function bearing(a: LonLat, b: LonLat): number {
  const r = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
  const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (t: number) => {
  const d = new Date(t * 1000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
const day = (t: number) => dayShort(new Date(t * 1000).toISOString().slice(0, 10));
/** "8 min", "2 h 07 min". */
export const span = (seconds: number) => {
  const m = Math.round(Math.abs(seconds) / 60);
  return m >= 60 ? t("data.track.span.hours", { h: Math.floor(m / 60), m: pad(m % 60) }) : t("data.track.span.minutes", { m });
};
const position = ([lon, lat]: LonLat) => t("data.track.latLon", { lat: Math.abs(lat).toFixed(2), ns: lat >= 0 ? "n" : "s", lon: Math.abs(lon).toFixed(2), ew: lon >= 0 ? "e" : "w" });
/** A unit in a tooltip, set in the muted colour. */
const muted = (parts: string[]) => `<span class="muted">${parts.join("")}</span>`;

/** A point of a track: `f` of the way from recorded position `i` to the next, 0 at position `i` itself. */
export interface TrackPoint {
  i: number;
  f: number;
}

/** Within this many pixels of a recorded position, pointing at the track is pointing at the position itself. */
const SNAP_PX = 3;

/**
 * The point of the track nearest (x, y) within `radius`, from the positions on screen (`points`, null where hidden):
 * on the line between two positions, or at a position. The line across a gap is not the track's: a gap says what is
 * missing instead. Null when the track is not that near.
 */
export function pointOnTrack(samples: TrackSample[], points: ([number, number] | null)[], x: number, y: number, radius: number): TrackPoint | null {
  let best: TrackPoint | null = null;
  let bd = radius;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    if (!a) continue;
    const d = Math.hypot(a[0] - x, a[1] - y);
    if (d < bd) [bd, best] = [d, { i, f: 0 }];
    const b = points[i + 1];
    if (!b || isGap(samples[i]!, samples[i + 1]!)) continue;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (!len) continue;
    const along = Math.max(0, Math.min(len, ((x - a[0]) * dx + (y - a[1]) * dy) / len));
    const off = Math.hypot(x - (a[0] + (dx * along) / len), y - (a[1] + (dy * along) / len));
    if (off >= bd) continue;
    bd = off;
    best = along <= SNAP_PX ? { i, f: 0 } : along >= len - SNAP_PX ? { i: i + 1, f: 0 } : { i, f: along / len };
  }
  return best;
}

/** The aircraft's state at a point of the track: recorded at a position, estimated along the line between two. */
export function sampleAt(samples: TrackSample[], p: TrackPoint): TrackSample {
  const a = samples[p.i]!;
  const b = samples[p.i + 1];
  if (!p.f || !b) return a;
  const lerp = (u: number | null, v: number | null) => (u === null || v === null ? null : Math.round(u + (v - u) * p.f));
  const turn = a.headingDeg === null || b.headingDeg === null ? null : ((((b.headingDeg - a.headingDeg) % 360) + 540) % 360) - 180;
  return {
    at: geoInterpolate(a.at, b.at)(p.f) as LonLat,
    t: Math.round(a.t + (b.t - a.t) * p.f),
    altitudeFt: lerp(a.altitudeFt, b.altitudeFt),
    groundSpeedKt: lerp(a.groundSpeedKt, b.groundSpeedKt),
    headingDeg: turn === null ? null : (((a.headingDeg! + turn * p.f) % 360) + 360) % 360,
  };
}

/** "40 s" under a minute, else as `span`. */
const apart = (seconds: number) => (Math.abs(seconds) < 60 ? t("data.track.span.seconds", { s: Math.round(Math.abs(seconds)) }) : span(seconds));

/**
 * The tooltip for a point of the track. Times are UTC with their date (the position is over no airport). `takeoff`
 * (Unix seconds) gives the time since takeoff; without it, the time since the first position. Between two recorded
 * positions it is an estimate, and says how far apart they were recorded.
 */
export function sampleTip(samples: TrackSample[], at: TrackPoint, takeoff: number | null): string {
  const { i } = at;
  const p = sampleAt(samples, at);
  const between = at.f > 0 && i + 1 < samples.length;
  const since = takeoff !== null && p.t >= takeoff ? t("data.track.sinceTakeoff", { span: span(p.t - takeoff) }) : t("data.track.sinceFirst", { span: span(p.t - samples[0]!.t) });
  const a = samples[i]!;
  const b = samples[i + 1];
  // Between two positions, the climb or descent from one to the other.
  const v = between && a.altitudeFt !== null && b!.altitudeFt !== null && b!.t > a.t && b!.t - a.t <= 1200 ? ((b!.altitudeFt - a.altitudeFt) / (b!.t - a.t)) * 60 : between ? null : verticalSpeed(samples, i);
  const vs = v === null ? null : Math.abs(v) < 150 ? t("data.track.level") : rich<"data.track.vertical", string>("data.track.vertical", { direction: v > 0 ? "up" : "down", rate: Math.round(Math.abs(v) / 50) * 50 }, { muted }).join("");
  const track = p.headingDeg ?? (b ? bearing(a.at, b.at) : i ? bearing(samples[i - 1]!.at, a.at) : null);
  const rows: [string, string | null][] = [
    [t("data.track.altitude"), p.altitudeFt === null ? null : p.altitudeFt <= 0 ? t("data.track.onGround") : rich<"data.track.feet", string>("data.track.feet", { ft: p.altitudeFt }, { muted }).join("")],
    [t("data.track.verticalSpeed"), vs],
    [t("data.track.groundSpeed"), p.groundSpeedKt === null ? null : rich<"data.track.knots", string>("data.track.knots", { kt: p.groundSpeedKt }, { muted }).join("")],
    [t("data.track.track"), track === null ? null : `${String(Math.round(track) % 360).padStart(3, "0")}°`],
    [t("data.track.position"), position(p.at)],
  ];
  return (
    `<strong>${esc(t("data.track.title", { day: day(p.t), time: clock(p.t) }))}</strong><br><span class="muted">${since}</span>` +
    (between ? `<br><span class="muted">${esc(t("data.track.between", { span: apart(b!.t - a.t) }))}</span>` : "") +
    `<dl class="tip-facts">${rows
      .filter(([, v]) => v !== null)
      .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`)
      .join("")}</dl>`
  );
}

/** The tooltip for a stretch with no position recorded. */
export function gapTip(g: TrackGap): string {
  const dist = Math.round(km(g.from, g.to));
  if (!g.before && g.after) {
    return `<strong>${t("data.track.gap.before.title")}</strong><br>${t("data.track.gap.before.text", { km: dist, airport: esc(g.airport), time: clock(g.after.t) })}<br><span class="muted">${t("data.track.gap.greatCircle")}</span>`;
  }
  if (g.before && !g.after) {
    return `<strong>${t("data.track.gap.after.title")}</strong><br>${t("data.track.gap.after.text", { km: dist, time: clock(g.before.t), airport: esc(g.airport) })}<br><span class="muted">${t("data.track.gap.greatCircle")}</span>`;
  }
  const a = g.before!;
  const b = g.after!;
  return `<strong>${t("data.track.gap.none.title")}</strong><br>${t("data.track.gap.none.text", { span: span(b.t - a.t), km: dist, from: clock(a.t), to: clock(b.t) })}<br><span class="muted">${t("data.track.gap.none.note")}</span>`;
}

/** A top-down airliner pointing north in a 24-unit box, centred on (12, 12): the hover marker, turned to the track. */
export const AIRLINER_TOP = "M12 2c.8 0 1.3 1 1.3 2.2V9l7.7 4.6v2l-7.7-2.3v4.6l2.2 1.7V21L12 20l-3.5 1v-1.4l2.2-1.7v-4.6L3 15.6v-2L10.7 9V4.2C10.7 3 11.2 2 12 2z";

/**
 * The aircraft drawn at a position of its track, from above and pointing north: its path, drawn `scale` pixels to a
 * unit about `centre`, which goes on the position. Turned to the track as it is drawn.
 */
export interface TrackMarker {
  path: string;
  scale: number;
  centre: [number, number];
}

/** The marker's longer side in pixels, large enough to tell the type, and the radius of the paper disc under it. */
export const MARKER_SIZE = 28;
export const MARKER_DISC = 17;

/** The usual airliner, for an aircraft whose type has no drawing (components/Silhouette.tsx, `trackMarker`). */
export const AIRLINER_MARKER: TrackMarker = { path: AIRLINER_TOP, scale: MARKER_SIZE / 20, centre: [12, 12] };
