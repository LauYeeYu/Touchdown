// One airport in the user's log (docs/31-ui.md, "Airport page"), for the web app's airport page and
// `touchdown airport`: the flights that left or landed there, the transits, the aircraft photographed there. And the
// Airports page's list of them all, shared with `touchdown airports`.

import { locale, t } from "@touchdown/i18n";
import { arrivalAirportId } from "../derive.ts";
import { haversineKm } from "../geo/index.ts";
import { airportName, cityName, type Airport, type RefIndex } from "../ref/index.ts";
import type { Flight, Settings, Sighting } from "../schema/tables.ts";
import { countryName, dateOnly, distance, shortAirport } from "./format.ts";
import { airportVisits, visitsByAirport, type AirportVisits } from "../stats/index.ts";
import type { Store } from "../store.ts";
import type { CodeStyle } from "./codes.ts";
import { searchFold, searchMatcher, searchText } from "./search.ts";
import { inPeriod } from "./period.ts";
import { sortedFlights, type FlightView } from "./views.ts";

/** An aircraft photographed at the airport, with the registration and operator as last seen there. */
export interface Spotted {
  key: string;
  airframeId: string | null;
  sightingId: string;
  registration: string;
  operatorId: string | null;
  operatorRaw: string | null;
  typeCode: string | null;
  days: Set<string>;
  count: number;
  last: string | null;
}

export interface AirportSummary {
  /**
   * The period's flights that left from or landed at the airport, oldest first, planned ones still to come included:
   * the list and the map show them, nothing counts them (docs/31, "Planned flights").
   */
  here: FlightView[];
  /** The flights of `here` that count: all but the planned ones still to come. */
  counted: FlightView[];
  visits: AirportVisits;
  transitIds: Set<string>;
  sightings: Sighting[];
  /** Aircraft photographed there, last seen first. */
  spotted: Spotted[];
  /** Days with a sighting there. */
  days: Set<string>;
  /** Flights per airframe over the whole log, for "you flew on it". */
  flownOn: Map<string, number>;
  /** The airport flown to and from most often from here, with the number of flights. */
  topOther: [string, number] | null;
  firstDay: string | null;
  /** A flight left from or landed at the airport in any period, planned ones still to come included. */
  everFlight: boolean;
  everSpotted: boolean;
}

function newSpotted(key: string, s: Sighting): Spotted {
  return {
    key,
    airframeId: s.airframeId,
    sightingId: s.id,
    registration: s.registration ?? s.registrationRaw ?? "",
    operatorId: s.operatorId,
    operatorRaw: s.operatorRaw,
    typeCode: s.typeCode,
    days: new Set(),
    count: 0,
    last: null,
  };
}

export function airportSummary(store: Store, ref: RefIndex, id: string, year: string, style: CodeStyle = "iata", now = Date.now()): AirportSummary {
  const all = sortedFlights(store, ref, style, { planned: true, now });
  const isCounted = (v: FlightView) => v.status !== "upcoming";
  const touches = (f: Flight) => f.fromAirportId === id || arrivalAirportId(f) === id;
  const everFlight = all.some((v) => touches(v.f));
  const allSightings = store.all("sightings").filter((s) => s.airportId === id);
  const inYear = all.filter((v) => inPeriod(v.day, year));
  const here = inYear.filter((v) => touches(v.f));
  const counted = here.filter(isCounted);
  // A transit needs the user's very next flight, so the visits are worked out over all the period's counted flights.
  const visits = airportVisits(
    inYear.filter(isCounted).map((v) => v.f),
    id,
  );
  const transitIds = new Set(visits.transits.flatMap((t) => [t.arrive.id, t.depart.id]));
  const sightings = allSightings.filter((s) => inPeriod(s.seenOn, year));
  const flownOn = new Map<string, number>();
  for (const v of all) if (v.f.airframeId && isCounted(v)) flownOn.set(v.f.airframeId, (flownOn.get(v.f.airframeId) ?? 0) + 1);
  const byAirframe = new Map<string, Spotted>();
  for (const s of sightings) {
    const key = s.airframeId ?? `s:${s.id}`;
    const e = byAirframe.get(key) ?? newSpotted(key, s);
    e.count++;
    if (s.seenOn) {
      e.days.add(s.seenOn);
      if (!e.last || s.seenOn > e.last) e.last = s.seenOn;
    }
    // The registration and operator as last seen here.
    if (s.seenOn && s.seenOn === e.last) {
      e.registration = s.registration ?? s.registrationRaw ?? e.registration;
      e.operatorId = s.operatorId ?? e.operatorId;
    }
    byAirframe.set(key, e);
  }
  const spotted = [...byAirframe.values()].sort((a, b) => (b.last ?? "").localeCompare(a.last ?? "") || a.registration.localeCompare(b.registration));
  const days = new Set(sightings.map((s) => s.seenOn).filter((d): d is string => !!d));
  // Where the user flew to and from here, most often first.
  const others = new Map<string, number>();
  for (const v of counted) {
    const other = v.f.fromAirportId === id ? arrivalAirportId(v.f) : v.f.fromAirportId;
    if (other && other !== id) others.set(other, (others.get(other) ?? 0) + 1);
  }
  const topOther = [...others].sort((a, b) => b[1] - a[1])[0] ?? null;
  const firstDay = [...counted.map((v) => v.day), ...sightings.map((s) => s.seenOn)].filter((d): d is string => !!d).sort()[0] ?? null;
  return { here, counted, visits, transitIds, sightings, spotted, days, flownOn, topOther, firstDay, everFlight, everSpotted: allSightings.length > 0 };
}

/** An airport in the Airports list (docs/31, "Airports"): what the whole log has there. */
export interface AirportRow {
  id: string;
  /** Flights that left from it or landed at it, each counted once. */
  flights: number;
  /** As its page counts them: a transit's two flights are one transit, neither a landing nor a departure. */
  departures: number;
  landings: number;
  transits: number;
  sightings: number;
  /** The first and the last day with a flight or a sighting there. */
  first: string | null;
  last: string | null;
}

export type AirportOrder = "count" | "last" | "first" | "name" | "country";
export const AIRPORT_ORDERS: readonly AirportOrder[] = ["count", "last", "first", "name", "country"];

/**
 * Every airport with a flight or a sighting in the log, over all of it. A planned flight still to come counts nowhere
 * (docs/31, "Planned flights"), so an airport only planned flights go to is not listed. Nor is a code the reference
 * data does not have, which has no page.
 */
export function airportList(store: Store, ref: RefIndex, now = Date.now()): AirportRow[] {
  const flown = sortedFlights(store, ref, "iata", { now });
  const rows = new Map<string, AirportRow>();
  const row = (id: string) => rows.get(id) ?? rows.set(id, { id, flights: 0, departures: 0, landings: 0, transits: 0, sightings: 0, first: null, last: null }).get(id)!;
  const on = (r: AirportRow, day: string | null) => {
    if (!day) return;
    if (!r.first || day < r.first) r.first = day;
    if (!r.last || day > r.last) r.last = day;
  };
  for (const v of flown)
    for (const id of new Set([v.f.fromAirportId, arrivalAirportId(v.f)])) {
      if (!id || !ref.airport(id)) continue;
      const r = row(id);
      r.flights++;
      on(r, v.day);
    }
  for (const [id, v] of visitsByAirport(flown.map((x) => x.f))) {
    const r = rows.get(id);
    if (!r) continue;
    r.departures = v.departures.length;
    r.landings = v.landings.length;
    r.transits = v.transits.length;
  }
  for (const s of store.all("sightings")) {
    if (!s.airportId || !ref.airport(s.airportId)) continue;
    const r = row(s.airportId);
    r.sightings++;
    on(r, s.seenOn);
  }
  return [...rows.values()];
}

/**
 * The Airports page's rows (docs/31, "Airports"): the log's airports, or with `all` every airport with an IATA code, the
 * codes airlines sell their flights under, with the log's own, an airport it has not been to with a row of noughts. A
 * search narrows them: with `all`, out of every airport, those without an IATA code too (air bases, and the small
 * airfields once they are read). `texts` holds the airports' search texts when they are kept between searches.
 */
export function shownAirports(ref: RefIndex, log: readonly AirportRow[], opts: { all: boolean; search?: string; texts?: ReadonlyMap<string, string> }): AirportRow[] {
  const matches = searchMatcher(opts.search ?? "");
  const text = (a: Airport) => opts.texts?.get(a.id) ?? airportSearchText(a);
  const rows = log.filter((r) => !matches || matches(text(ref.airport(r.id)!)));
  if (!opts.all) return rows;
  const listed = new Set(log.map((r) => r.id));
  for (const a of ref.airports.values())
    if (!listed.has(a.id) && (matches ? matches(text(a)) : !!a.iata)) rows.push({ id: a.id, flights: 0, departures: 0, landings: 0, transits: 0, sightings: 0, first: null, last: null });
  return rows;
}

/**
 * The rows in an order of the list's: the most flights first (then sightings), the last day there first, the first
 * day there first, by name, or by country and then the most flights, the airports with the same figures by name. An
 * airport whose code a search gives whole comes first.
 */
export function sortAirports(rows: readonly AirportRow[], order: AirportOrder, ref: RefIndex, search = ""): AirportRow[] {
  const code = searchFold(search.trim());
  const keyed = rows.map((r) => {
    const a = ref.airport(r.id);
    return { r, exact: !!code && !!a && (searchFold(a.iata ?? "") === code || searchFold(a.icao ?? "") === code), name: shortAirport(a, ref), country: order === "country" ? countryName(a?.country) : "" };
  });
  type K = (typeof keyed)[number];
  // One collator for thousands of names, and dates compared as the ISO text they are.
  const collate = new Intl.Collator(locale()).compare;
  const day = (a: string | null, b: string | null) => (a === b ? 0 : (a ?? "") < (b ?? "") ? -1 : 1);
  const most = (a: K, b: K) => b.r.flights - a.r.flights || b.r.sightings - a.r.sightings || day(b.r.last, a.r.last);
  const by: (a: K, b: K) => number =
    order === "last"
      ? (a, b) => day(b.r.last, a.r.last) || most(a, b)
      : order === "first"
        ? (a, b) => day(a.r.first ?? "9999", b.r.first ?? "9999") || most(a, b)
        : order === "name"
          ? () => 0
          : order === "country"
            ? (a, b) => collate(a.country, b.country) || most(a, b)
            : most;
  return keyed.sort((a, b) => Number(b.exact) - Number(a.exact) || by(a, b) || collate(a.name, b.name)).map((k) => k.r);
}

/** An airport's text for a search (`searchMatcher`): its codes, its name and city in English and as shown, and its country. */
export function airportSearchText(a: Airport): string {
  return searchText([a.iata, a.icao, a.name, airportName(a), a.city, cityName(a), countryName(a.country)]);
}

/**
 * The airport's earlier sites and codes (docs/13, "Airport history"), one sentence each, the earliest first, for its
 * page: the last day its code was at another site and that site's name, with how far it is from where the airport is
 * now, the last day it had another name or code, and for a closed airport its last day.
 */
export function earlierSiteLines(ref: RefIndex, id: string, unit: Settings["distanceUnit"] = "km"): string[] {
  const now = ref.airport(id);
  if (!now) return [];
  const day = (d: string) => dateOnly(d, { day: "numeric", month: "short", year: "numeric" });
  const lines = ref.earlierSites(id).flatMap((h) => {
    const site = ref.airportOn(id, h.until)!;
    const km = haversineKm(now, site);
    // The IATA code it had then where that differs from now, the code people know. Only a code that changed alone
    // falls back to the ICAO code.
    const iata = site.iata && site.iata !== now.iata ? site.iata : null;
    const icao = site.icao && site.icao !== now.icao ? site.icao : null;
    // Under half a kilometre the distance reads "0 km": the same place, under another name or code.
    const kind = km >= 0.5 ? "moved" : site.name !== now.name ? "renamed" : iata || icao ? "code" : null;
    if (!kind) return [];
    const code = kind === "code" ? (iata ?? icao) : iata;
    return [t("view.airport.earlier", { kind, date: day(h.until), name: airportName(site), coded: code ? "yes" : "no", code: code ?? "", distance: distance(km, unit) })];
  });
  const closed = ref.closedAfter(id);
  return closed ? [...lines, t("view.airport.closed", { date: day(closed) })] : lines;
}
