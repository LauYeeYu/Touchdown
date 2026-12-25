// Route extension: the distance a flight flew beyond the great circle between its airports, along its recorded
// track (docs/23-tracks-and-maps.md, "Route extension"), from the distance flown (flown.ts). The same in the web app
// (a flight's page, Statistics) and the CLI. Nothing here is stored.

import { locale, t } from "@touchdown/i18n";
import { arrivalAirportId, divertedOrBack, flightAirport, routeKey } from "../derive.ts";
import { flownDistances } from "../flown.ts";
import { haversineKm } from "../geo/index.ts";
import type { RefIndex } from "../ref/index.ts";
import type { Flight } from "../schema/tables.ts";
import type { Store } from "../store.ts";

export interface RouteExtension {
  flightId: string;
  /** The distance flown along the track (flown.ts), km. */
  flownKm: number;
  /** Between the two airports, km. */
  greatCircleKm: number;
  /** flownKm − greatCircleKm. */
  extraKm: number;
  /** extraKm against greatCircleKm, in percent. */
  percent: number;
  /**
   * The track has a gap, or stops short of an airport, and the missing stretch counts as the great circle: the
   * flight flew at least this much further.
   */
  minimum: boolean;
}

/**
 * Each flight's route extension, by flight id, for the flights given (else every flight) that have a recorded track
 * whose positions are in this store, and two airports at least a kilometre apart. A stretch the track does not record
 * counts as the great circle, a minimum.
 */
export function routeExtensions(store: Store, ref: RefIndex, flights?: Flight[]): Map<string, RouteExtension> {
  const flown = flownDistances(store, ref);
  const out = new Map<string, RouteExtension>();
  for (const f of flights ?? store.all("flights")) {
    const d = flown.get(f.id);
    const a = flightAirport(ref, f, f.fromAirportId);
    const b = flightAirport(ref, f, arrivalAirportId(f));
    if (!d || !a || !b) continue;
    const greatCircleKm = haversineKm(a, b);
    if (greatCircleKm < 1) continue;
    const extraKm = Math.max(0, d.km - greatCircleKm);
    out.set(f.id, { flightId: f.id, flownKm: d.km, greatCircleKm, extraKm, percent: (extraKm / greatCircleKm) * 100, minimum: d.minimum });
  }
  return out;
}

/** One flight's route extension, or null when it has no recorded track, or its positions are not here. */
export function routeExtension(store: Store, ref: RefIndex, f: Flight): RouteExtension | null {
  return routeExtensions(store, ref, [f]).get(f.id) ?? null;
}

export interface RouteExtensionByRoute {
  /** As the Routes ranking keys a route, both ways as one: "BOS-JFK". */
  route: string;
  /** Flights on it with a route extension. */
  flights: number;
  flownKm: number;
  greatCircleKm: number;
  extraKm: number;
  /** The extra distance over all its flights against their great circles, in percent. */
  percent: number;
  minimum: boolean;
}

/**
 * Routes with a route extension for at least `least` of their flights, furthest off the great circle first. A flight
 * that landed somewhere other than where it was going is left out: its route is the one it was booked for, and its
 * extension is measured against where it landed.
 */
export function routeExtensionByRoute(flights: Flight[], extensions: Map<string, RouteExtension>, ref: RefIndex, least = 2): RouteExtensionByRoute[] {
  const by = new Map<string, RouteExtensionByRoute>();
  for (const f of flights) {
    const e = extensions.get(f.id);
    const route = routeKey(f, ref);
    if (!e || !route || divertedOrBack(f)) continue;
    const r = by.get(route) ?? { route, flights: 0, flownKm: 0, greatCircleKm: 0, extraKm: 0, percent: 0, minimum: false };
    r.flights++;
    r.flownKm += e.flownKm;
    r.greatCircleKm += e.greatCircleKm;
    r.extraKm += e.extraKm;
    r.minimum ||= e.minimum;
    by.set(route, r);
  }
  return [...by.values()]
    .filter((r) => r.flights >= least)
    .map((r) => ({ ...r, percent: (r.extraKm / r.greatCircleKm) * 100 }))
    .sort((x, y) => y.percent - x.percent || x.route.localeCompare(y.route));
}

/** "+13%", "+8.4%", "+8%", "under +0.1%": whole percents from 10, one decimal below. "At least" is for the caller to add. */
export function extensionPercent(percent: number): string {
  if (percent < 0.05) return t("view.extension.under");
  return t("view.extension.percent", { percent: upToOneDecimal(percent >= 10 ? Math.round(percent) : Number(percent.toFixed(1))) });
}

const formats = new Map<string, Intl.NumberFormat>();
/** "8.4", "8", "120": at most one decimal, in the interface's language. */
function upToOneDecimal(n: number): string {
  let f = formats.get(locale());
  if (!f) formats.set(locale(), (f = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1, useGrouping: false })));
  return f.format(n);
}
