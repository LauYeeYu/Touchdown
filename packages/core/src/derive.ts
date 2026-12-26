// Values derived from stored fields, never stored themselves (docs/10-domain-model.md, flights "Derived").

import type { FlownDistance } from "./flown.ts";
import type { Airport, RefIndex } from "./ref/index.ts";
import type { Flight, Sighting } from "./schema/tables.ts";
import { haversineKm } from "./geo/index.ts";
import { addDays, instant, localDateOf, minutesBetween, parseDateTime } from "./time/index.ts";

/** Flight day: local date of takeoff, else of gate departure, else the scheduled date. */
export function flightDay(f: Pick<Flight, "takeoffAt" | "scheduledDate">): string | null {
  return localDateOf(f.takeoffAt) ?? f.scheduledDate ?? null;
}

/**
 * One of a flight's airports as it was on the flight's day (RefIndex.airportOn, docs/13, "Airport history"): a flight
 * before its airport moved is placed, named and measured at the site it used.
 */
export function flightAirport(ref: RefIndex, f: Pick<Flight, "takeoffAt" | "scheduledDate">, id: string | null | undefined): Airport | null {
  return ref.airportOn(id, flightDay(f));
}

/**
 * What names a flight in lists and headings: its flight number, else its registration, which is what a private
 * flight's callsign usually is.
 */
export function flightName(f: Pick<Flight, "flightNumber" | "registration">): string | null {
  return f.flightNumber ?? f.registration ?? null;
}

/** Destination for distance and maps: the diversion airport when there was one. */
export function arrivalAirportId(f: Pick<Flight, "toAirportId" | "divertedToAirportId">): string | null {
  return f.divertedToAirportId ?? f.toAirportId ?? null;
}

/**
 * Whether a flight turned back: it diverted to the airport it took off from (an air turnback, a return to the
 * departure airport). It flew, so it counts as a flight, but it has no great circle (docs/10, "Diversions").
 */
export function turnedBack(f: Pick<Flight, "fromAirportId" | "divertedToAirportId">): boolean {
  return !!f.divertedToAirportId && f.divertedToAirportId === f.fromAirportId;
}

/** From this many minutes in the air a flight is long-haul in its sentence, and too long to be a red-eye. */
export const LONG_HAUL_MINUTES = 600;

/**
 * Whether a flight is a red-eye: it takes off late in the evening or soon after midnight (21:00 to 01:59) at the
 * departure's time or at the arrival's, and lands before 10:00 at the arrival's, at least 3 hours later, long enough to
 * take the night's sleep, and less than `LONG_HAUL_MINUTES`, as a long-haul flight overnight is not one. The night it
 * takes can be the one where it lands: a flight east across the Atlantic leaves in the afternoon, when it is already
 * late in the evening in Europe. The Red-eye stamp and a flight's sentence both use it (docs/24, "Stamps").
 */
export function redEye(leaves: string | null, lands: string | null): boolean {
  const [p0, p1] = [leaves ? parseDateTime(leaves) : null, lands ? parseDateTime(lands) : null];
  if (!p0 || !p1) return false;
  const late = (h: number) => h >= 21 || h <= 1;
  const leavesThere = Math.floor((p0.epochMs / 60_000 + p1.offsetMin) / 60) % 24;
  const minutes = (p1.epochMs - p0.epochMs) / 60_000;
  return (late(Number(p0.time.slice(0, 2))) || late((leavesThere + 24) % 24)) && Number(p1.time.slice(0, 2)) < 10 && minutes >= 180 && minutes < LONG_HAUL_MINUTES;
}

/**
 * Whether `b` is the next leg of `a`'s flight number: the same number, leaving within a day from where `a` landed. A
 * flight with a stop, or with a change of aircraft on the way, is sold as one segment of these legs, on one coupon.
 */
export function nextLegOf(a: Flight, b: Flight): boolean {
  if (!a.flightNumber || a.flightNumber !== b.flightNumber || !b.fromAirportId || arrivalAirportId(a) !== b.fromAirportId) return false;
  const landed = instant(a.landingAt);
  const off = instant(b.takeoffAt);
  if (landed !== null && off !== null) return off > landed && off - landed <= 24 * 3600_000;
  const day = flightDay(a);
  const next = flightDay(b);
  return !!day && (next === day || next === addDays(day, 1));
}

/** The great circle from the departure to where the flight landed; none for a flight that turned back. */
export function greatCircleKm(f: Pick<Flight, "fromAirportId" | "toAirportId" | "divertedToAirportId" | "takeoffAt" | "scheduledDate">, ref: RefIndex): number | null {
  if (turnedBack(f)) return null;
  const a = flightAirport(ref, f, f.fromAirportId);
  const b = flightAirport(ref, f, arrivalAirportId(f));
  if (!a || !b) return null;
  return haversineKm(a, b);
}

/**
 * Distance in km: the user's override, else the distance flown along the flight's recorded track (from
 * `flownDistances`, when its positions are in the store), else the great-circle distance.
 */
export function flightDistanceKm(f: Flight, ref: RefIndex, flown?: ReadonlyMap<string, FlownDistance>): number | null {
  return f.distanceKmOverride ?? flown?.get(f.id)?.km ?? greatCircleKm(f, ref);
}

/** Flight time in minutes, takeoff to landing: the user's override, else computed from the instants. */
export function flightDurationMin(f: Flight): number | null {
  if (f.durationMinOverride !== null && f.durationMinOverride !== undefined) return f.durationMinOverride;
  const m = minutesBetween(f.takeoffAt, f.landingAt);
  return m !== null && m > 0 ? m : null;
}

export function airportCode(id: string | null, ref: RefIndex, style: "iata" | "icao" | "both" = "iata"): string | null {
  const a = ref.airport(id);
  if (!a) return null;
  if (style === "icao") return a.icao ?? a.iata;
  if (style === "both") return [a.iata, a.icao].filter(Boolean).join("/");
  return a.iata ?? a.icao;
}

/**
 * Undirected route key, codes in alphabetical order (as the owner's sheet counts routes): the route the flight was
 * booked for, from its departure to the airport it was going to, wherever it landed (docs/10, "Diversions").
 */
export function routeKey(f: Pick<Flight, "fromAirportId" | "toAirportId">, ref: RefIndex): string | null {
  const a = airportCode(f.fromAirportId, ref);
  const b = airportCode(f.toAirportId, ref);
  if (!a || !b) return null;
  return [a, b].sort().join("-");
}

/** Whether a flight landed somewhere other than where it was going: diverted, or turned back (docs/10, "Diversions"). */
export function divertedOrBack(f: Pick<Flight, "toAirportId" | "divertedToAirportId">): boolean {
  return !!f.divertedToAirportId && f.divertedToAirportId !== f.toAirportId;
}

type Ordered = Pick<Flight, "id" | "takeoffAt" | "departureScheduledAt" | "scheduledDate">;

/** When a flight left, to order flights by: its takeoff, else its timetable departure, in milliseconds. */
const leftAt = (f: Ordered): number | null => instant(f.takeoffAt) ?? instant(f.departureScheduledAt);

/** -1 or 1 when the two flights' order is known, 0 when it is not: the same day, and one of them without a time. */
function knownOrder(a: Ordered, b: Ordered): number {
  const x = leftAt(a);
  const y = leftAt(b);
  if (x !== null && y !== null && x !== y) return x < y ? -1 : 1;
  const d = (flightDay(a) ?? "").localeCompare(flightDay(b) ?? "");
  return d < 0 ? -1 : d > 0 ? 1 : 0;
}

/** A flight that completes one that diverted or turned back: the flight it follows, and the first of them. */
export interface Completion<F> {
  /** The flight it took the user on after, which landed somewhere other than where it was going. */
  after: F;
  /** The first flight of them, whose route it finishes: `after`, or the flight `after` itself completes. */
  first: F;
}

/**
 * The flights that complete a flight that diverted or turned back (docs/10, "Diversions"). A flight completes another
 * that landed somewhere other than where it was going when it is the user's next flight after it, leaves from where it
 * landed and goes where it was going. It may divert in its turn, and the flight after it then completes both. The
 * pairing is never stored: it is worked out again from the flights given, so an edit or a deletion of either changes it.
 */
export function completingFlights<F extends Ordered & Pick<Flight, "fromAirportId" | "toAirportId" | "divertedToAirportId">>(flights: readonly F[]): Map<string, Completion<F>> {
  const order = [...flights].sort((a, b) => knownOrder(a, b) || (leftAt(a) ?? Infinity) - (leftAt(b) ?? Infinity) || a.id.localeCompare(b.id));
  const completes = new Map<string, Completion<F>>();
  for (const a of order) {
    if (!divertedOrBack(a) || !a.toAirportId) continue;
    const first = completes.get(a.id)?.first ?? a;
    // The next flight may be the first known to come after it, or one of that day whose order with it is not known,
    // as neither has a time.
    let next: F | null = null;
    for (const b of order) {
      const o = b === a ? 1 : knownOrder(a, b);
      if (o > 0 || (o < 0 && next)) continue;
      if (o < 0) next = b;
      if (b.fromAirportId === a.divertedToAirportId && b.toAirportId === a.toAirportId && !completes.has(b.id)) {
        completes.set(b.id, { after: a, first });
        break;
      }
    }
  }
  return completes;
}

/**
 * The booking of the flight that took the user on after `f` diverted or turned back (docs/10, "Diversions"): `f`'s
 * booking, from the airport it landed at. The timetable's departure is left out for a diversion: it is the time at
 * the airport `f` left from.
 */
export function onwardBooking(f: Flight): Partial<Flight> {
  const booking = bookingOf(f);
  if (!divertedOrBack(f) || turnedBack(f)) return booking;
  return { ...booking, fromAirportId: f.divertedToAirportId, fromRaw: null, departureScheduledAt: null };
}

/**
 * A flight's booking: what the flight that took the user on after it diverted or turned back keeps (docs/10,
 * "Diversions"). The airline and flight number, the airports and the timetable, the cabin, fare and reason, the
 * ticket and booking reference. Not the aircraft, the times, the seat, the gate or the notes, which are the new
 * flight's own.
 */
export const BOOKING_FIELDS = ["scheduledDate", "flightNumber", "airlineId", "airlineRaw", "operatingAirlineId", "fromAirportId", "fromRaw", "toAirportId", "toRaw", "departureScheduledAt", "arrivalScheduledAt", "cabinClass", "bookingClass", "fareBrand", "reason", "ticketNumber", "bookingRef"] as const;

/** A flight's booking, its private values included when the flight is read with them. */
export const bookingOf = (f: Flight): Partial<Flight> => Object.fromEntries(BOOKING_FIELDS.map((k) => [k, f[k] ?? null]));

export function recordDate(table: "flights" | "sightings", r: Flight | Sighting): string | null {
  return table === "flights" ? flightDay(r as Flight) : (r as Sighting).seenOn;
}
