// Values derived from stored fields, never stored themselves (docs/10-domain-model.md, flights "Derived").

import type { FlownDistance } from "./flown.ts";
import type { Airport, RefIndex } from "./ref/index.ts";
import type { Flight, Sighting } from "./schema/tables.ts";
import { haversineKm } from "./geo/index.ts";
import { addDays, instant, localDateOf, minutesBetween } from "./time/index.ts";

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
 * departure airport). It flew, so it counts as a flight, but it has no great circle and no route (docs/10, "Diversions").
 */
export function turnedBack(f: Pick<Flight, "fromAirportId" | "divertedToAirportId">): boolean {
  return !!f.divertedToAirportId && f.divertedToAirportId === f.fromAirportId;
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

/** Undirected route key, codes in alphabetical order (as the owner's sheet counts routes); none for a flight that turned back. */
export function routeKey(f: Flight, ref: RefIndex): string | null {
  if (turnedBack(f)) return null;
  const a = airportCode(f.fromAirportId, ref);
  const b = airportCode(arrivalAirportId(f), ref);
  if (!a || !b) return null;
  return [a, b].sort().join("-");
}

export function recordDate(table: "flights" | "sightings", r: Flight | Sighting): string | null {
  return table === "flights" ? flightDay(r as Flight) : (r as Sighting).seenOn;
}
