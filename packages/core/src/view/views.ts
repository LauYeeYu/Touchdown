// Data shaped for the pages and the CLI, derived from the stored rows. Nothing here is stored.

import { completingFlights, flightAirport, flightDay, flightDistanceKm, flightDurationMin, routeKey } from "../derive.ts";
import { flownDistances, type FlownDistance } from "../flown.ts";
import { phaseIndex } from "../phases.ts";
import { flightStatus, type FlightStatus } from "../planned.ts";
import type { RefIndex } from "../ref/index.ts";
import type { Airframe, Flight, Sighting } from "../schema/tables.ts";
import type { StatsContext } from "../stats/index.ts";
import type { Store } from "../store.ts";
import { inPeriod } from "./period.ts";
import { textCode, type CodeStyle } from "./codes.ts";

export interface FlightView {
  f: Flight;
  day: string | null;
  /** The flight's distance: entered, else flown along its track, else the great circle (flightDistanceKm). */
  km: number | null;
  /** Its distance along its recorded track, when the track's positions are here. */
  flown: FlownDistance | null;
  min: number | null;
  route: string | null;
  fromCode: string;
  toCode: string;
  /** Upcoming, due or flown, at the time the view was made (docs/10, "A flight's status"). */
  status: FlightStatus;
}

export function viewFlight(f: Flight, ref: RefIndex, style: CodeStyle = "iata", flown?: ReadonlyMap<string, FlownDistance>, now = Date.now()): FlightView {
  const from = flightAirport(ref, f, f.fromAirportId);
  const to = flightAirport(ref, f, f.divertedToAirportId ?? f.toAirportId);
  return {
    f,
    day: flightDay(f),
    km: flightDistanceKm(f, ref, flown),
    flown: flown?.get(f.id) ?? null,
    min: flightDurationMin(f),
    route: routeKey(f, ref),
    // As text, in the user's codes ("LHR", "EGLL" or "LHR/EGLL"); large type and maps use primaryCode.
    fromCode: textCode(from, f.fromRaw, style) || "?",
    toCode: textCode(to, f.toRaw, style) || "?",
    status: flightStatus(f, ref, now),
  };
}

export interface FlightsOptions {
  /** The clock a planned flight's status is read against; by default now. */
  now?: number;
  /** Planned flights still to come too, for the lists and maps that show them (docs/31, "Planned flights"). */
  planned?: boolean;
}

/**
 * Flights in time order (by takeoff instant where known, else flight day): the flights counted, unless `planned`
 * asks for those still to come too. A figure or a count is never made of a planned flight still to come (docs/24).
 */
export function sortedFlights(store: Store, ref: RefIndex, style: CodeStyle = "iata", opts: FlightsOptions = {}): FlightView[] {
  const flown = flownDistances(store, ref);
  const now = opts.now ?? Date.now();
  return store
    .all("flights")
    .map((f) => viewFlight(f, ref, style, flown, now))
    .filter((v) => opts.planned || v.status !== "upcoming")
    .sort((a, b) => (a.f.takeoffAt && b.f.takeoffAt ? Date.parse(a.f.takeoffAt) - Date.parse(b.f.takeoffAt) : (a.day ?? "").localeCompare(b.day ?? "")) || a.f.id.localeCompare(b.f.id));
}

export interface Session {
  key: string;
  date: string | null;
  airportId: string | null;
  sightings: Sighting[];
  aircraft: number; // distinct airframes
  newAircraft: number; // airframes first seen in the whole log in this session
}

/** When each sighting's first photo of the user's own was taken, in milliseconds. */
function photoTimes(store: Store): Map<string, number> {
  const at = new Map<string, number>();
  for (const p of store.all("photos")) {
    if (p.ownerTable !== "sightings" || !p.takenAt) continue;
    const taken = Date.parse(p.takenAt);
    const cur = at.get(p.ownerId);
    if (Number.isFinite(taken) && (cur === undefined || taken < cur)) at.set(p.ownerId, taken);
  }
  return at;
}

/**
 * One day's sightings at one place in the order they were seen, not the order they were added: by the time seen, else
 * by when the sighting's first photo was taken. A sighting with neither stays right after the one added before it, as
 * a session is typed in the order seen.
 */
function inSeenOrder(sightings: Sighting[], photoAt: Map<string, number>): Sighting[] {
  const added = [...sightings].sort((a, b) => a.id.localeCompare(b.id));
  let last = -Infinity;
  const at = added.map((s) => {
    const own = s.seenAt ? Date.parse(s.seenAt) : NaN;
    const seen = Number.isFinite(own) ? own : photoAt.get(s.id);
    if (seen !== undefined) last = seen;
    return last;
  });
  return added
    .map((s, i) => ({ s, i, at: at[i]! }))
    .sort((a, b) => (a.at === b.at ? a.i - b.i : a.at - b.at))
    .map((x) => x.s);
}

/** Spotting sessions: sightings grouped by day and place, newest first, each in the order seen. */
export function sessionsOf(store: Store): Session[] {
  const all = store.all("sightings");
  const photoAt = photoTimes(store);
  const firstSeen = new Map<string, string>();
  for (const s of all) {
    if (!s.airframeId) continue;
    const key = `${s.seenOn ?? "9999"}|${s.airportId ?? ""}`;
    const cur = firstSeen.get(s.airframeId);
    if (!cur || key < cur) firstSeen.set(s.airframeId, key);
  }
  const groups = new Map<string, Sighting[]>();
  for (const s of all) {
    const key = `${s.seenOn ?? "9999"}|${s.airportId ?? s.airportRaw ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups]
    .map(([key, group]) => {
      const sightings = inSeenOrder(group, photoAt);
      const ids = new Set(sightings.map((s) => s.airframeId).filter((x): x is string => !!x));
      let fresh = 0;
      for (const id of ids) if (firstSeen.get(id) === key) fresh++;
      return { key, date: sightings[0]!.seenOn, airportId: sightings[0]!.airportId, sightings, aircraft: ids.size, newAircraft: fresh };
    })
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.key.localeCompare(b.key));
}

export interface BothEntry {
  airframe: Airframe;
  flight: Flight;
  sighting: Sighting;
}

/** The flights counted at `now`: every flight but a planned one still to come (docs/24). */
export function countedFlights(store: Store, ref: RefIndex, now = Date.now()): Flight[] {
  return store.all("flights").filter((f) => flightStatus(f, ref, now) !== "upcoming");
}

/**
 * What the figures read besides the records counted, from the whole log: each aircraft, each sighting's statuses,
 * each flight's distance along its track, and the flights that complete one that diverted or turned back.
 */
export function statsContext(store: Store, ref: RefIndex): StatsContext {
  return {
    ref,
    airframes: new Map(store.all("airframes").map((a) => [a.id, a])),
    phases: phaseIndex(store),
    flown: flownDistances(store, ref),
    completes: completingFlights(countedFlights(store, ref)),
  };
}

/** Aircraft flown on and photographed, both within the period. */
export function flownAndPhotographed(store: Store, ref: RefIndex, year: string): BothEntry[] {
  const flights = countedFlights(store, ref).filter((f) => f.airframeId && inPeriod(flightDay(f), year));
  const sightings = store.all("sightings").filter((s) => s.airframeId && inPeriod(s.seenOn, year));
  const sByAirframe = new Map<string, Sighting>();
  for (const s of sightings.sort((a, b) => (a.seenOn ?? "").localeCompare(b.seenOn ?? ""))) if (!sByAirframe.has(s.airframeId!)) sByAirframe.set(s.airframeId!, s);
  const out = new Map<string, BothEntry>();
  for (const f of flights.sort((a, b) => (flightDay(a) ?? "").localeCompare(flightDay(b) ?? ""))) {
    const s = sByAirframe.get(f.airframeId!);
    const a = store.get("airframes", f.airframeId);
    if (s && a && !out.has(a.id)) out.set(a.id, { airframe: a, flight: f, sighting: s });
  }
  return [...out.values()];
}

export interface AircraftView {
  airframe: Airframe;
  registration: string | null;
  /** The flights counted, never a planned one still to come. */
  flights: Flight[];
  /** Its planned flights still to come, oldest first: its page lists them, nothing counts them (docs/31, "Planned flights"). */
  planned: Flight[];
  sightings: Sighting[];
  operatorId: string | null;
  first: string | null;
  last: string | null;
}

/**
 * Each aircraft with the user's records of it: the flights counted, and apart from them its planned flights still to
 * come.
 */
export function aircraftViews(store: Store, ref: RefIndex, now = Date.now()): AircraftView[] {
  const byId = new Map<string, AircraftView>();
  for (const a of store.all("airframes")) byId.set(a.id, { airframe: a, registration: null, flights: [], planned: [], sightings: [], operatorId: null, first: null, last: null });
  const touch = (v: AircraftView, d: string | null) => {
    if (!d) return;
    if (!v.first || d < v.first) v.first = d;
    if (!v.last || d > v.last) v.last = d;
  };
  for (const f of store.all("flights")) {
    const v = f.airframeId ? byId.get(f.airframeId) : undefined;
    if (!v) continue;
    if (flightStatus(f, ref, now) === "upcoming") {
      v.planned.push(f);
      continue;
    }
    v.flights.push(f);
    touch(v, flightDay(f));
  }
  for (const s of store.all("sightings")) {
    const v = s.airframeId ? byId.get(s.airframeId) : undefined;
    if (!v) continue;
    v.sightings.push(s);
    touch(v, s.seenOn);
  }
  for (const v of byId.values()) {
    v.planned.sort((a, b) => (flightDay(a) ?? "").localeCompare(flightDay(b) ?? ""));
    // Latest registration and operator seen on the user's own records.
    const recs = [...v.flights.map((f) => ({ d: flightDay(f) ?? "", reg: f.registration, op: f.operatingAirlineId ?? f.airlineId })), ...v.sightings.map((s) => ({ d: s.seenOn ?? "", reg: s.registration, op: s.operatorId }))].sort((a, b) => a.d.localeCompare(b.d));
    const last = recs[recs.length - 1];
    v.registration = last?.reg ?? store.all("registration_periods").find((p) => p.airframeId === v.airframe.id)?.registration ?? null;
    v.operatorId = [...recs].reverse().find((r) => r.op)?.op ?? null;
  }
  return [...byId.values()];
}
