// How every search on the site and in the CLI reads its text (docs/31-ui.md, "Searching"), and the Flights page's
// search, shared with `touchdown flights --search`: text in a flight's number, airports, cities, registration, airline
// or type, or a route between two airports. "SHA-PEK", "Shanghai - Beijing" and "SHA PEK" find the route either way,
// "SHA > PEK" and "SHA to PEK" only that way.

import { airportName, cityName, type Airport, type RefIndex } from "../ref/index.ts";
import { airlineLabel, typeName } from "./format.ts";
import { flightAirport } from "../derive.ts";
import type { FlightView } from "./views.ts";
import { withoutAccents } from "../normalise/text.ts";

/**
 * Text as a search reads it: lower case, without accents, and only its letters and digits, so "Tu-160", "TU 160" and
 * "tu160" are the same text, and so are "São Paulo" and "sao paulo", "G-ABCD" and "gabcd".
 */
export function searchFold(s: string): string {
  return withoutAccents(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * A thing's text for a search (`searchMatcher`): each of its fields folded on its own and kept apart, so a word of a
 * search is found within one field, never across two.
 */
export function searchText(fields: readonly (string | null | undefined)[]): string {
  return fields
    .map((f) => searchFold(f ?? ""))
    .filter(Boolean)
    .join(" ");
}

/** Airports matching typed text, as the airport fields suggest them: an exact IATA or ICAO code first, then codes, cities and names. */
export function searchAirports(ref: RefIndex, q: string, limit = 8): Airport[] {
  const t = searchFold(q.trim());
  if (!t) return [];
  const exact = ref.airportByCode(t.toUpperCase());
  const out: Airport[] = exact ? [exact] : [];
  const scored: { a: Airport; s: number }[] = [];
  for (const a of ref.airports.values()) {
    if (a === exact) continue;
    // The data's names, in English, and the names shown in the interface's language: either finds it.
    const cities = [searchFold(a.city ?? ""), searchFold(cityName(a) ?? "")].filter(Boolean);
    const names = [searchFold(a.name), searchFold(airportName(a))];
    let s = 0;
    if (a.iata && searchFold(a.iata).startsWith(t)) s = 3;
    else if (a.icao && searchFold(a.icao).startsWith(t)) s = 3;
    else if (cities.some((c) => c.startsWith(t))) s = 2;
    else if (names.some((n) => n.includes(t)) || cities.some((c) => c.includes(t))) s = 1;
    if (s) scored.push({ a, s: s + (a.iata ? 0.5 : 0) });
  }
  scored.sort((x, y) => y.s - x.s || (cityName(x.a) ?? airportName(x.a)).localeCompare(cityName(y.a) ?? airportName(y.a)));
  return [...out, ...scored.slice(0, limit - out.length).map((x) => x.a)];
}

/**
 * A test of a thing's `searchText` against the search `q`: whether it holds each of the search's words, in any order,
 * each folded as `searchFold` does. "Tu160" and "tu 160" find "Tupolev Tu-160", "boeing 300er" finds "Boeing
 * 777-300ER", "London New York" a flight between the two. Null for a search with no letters or digits.
 */
export function searchMatcher(q: string): ((text: string) => boolean) | null {
  const words = q.split(/\s+/).map(searchFold).filter(Boolean);
  return words.length ? (text) => words.every((w) => text.includes(w)) : null;
}


/** Whether an airport, by id or as typed when it is not known, is the one a side of a route names. */
type Side = (id: string | null, raw: string | null) => boolean;

interface Route {
  from: string;
  to: string;
  oneWay: boolean;
}

function routeOf(q: string, ref: RefIndex): Route | null {
  const one = /^(.+?)\s*(?:->|=>|>|→|\sto\s)\s*(.+)$/i.exec(q);
  if (one) return { from: one[1]!, to: one[2]!, oneWay: true };
  const both = /^(.+?)\s*[-–—⇄↔]\s*(.+)$/.exec(q);
  if (both) return { from: both[1]!, to: both[2]!, oneWay: false };
  // Two codes with only a space between.
  const codes = /^(\S{3,4})\s+(\S{3,4})$/.exec(q);
  if (codes && ref.airportByCode(codes[1]) && ref.airportByCode(codes[2])) return { from: codes[1]!, to: codes[2]!, oneWay: false };
  return null;
}

/**
 * One side of a route. An airport's code names only that airport, so "SHA" is Hongqiao and not every Shanghai
 * airport. Other text is the start of a code or a city, or part of a city or airport name: "shang" finds both of
 * Shanghai's.
 */
function airportTerm(term: string, ref: RefIndex): Side {
  const t = searchFold(term);
  const isCode = !!ref.airportByCode(t);
  const seen = new Map<string, boolean>();
  const known = (id: string) => {
    const a = ref.airport(id);
    if (!a) return false;
    const codes = [a.iata, a.icao].filter((c): c is string => !!c).map(searchFold);
    if (isCode) return codes.includes(t);
    // The data's names, in English, and the names shown in the interface's language (docs/13): either finds it.
    const cities = [searchFold(a.city ?? ""), searchFold(cityName(a) ?? "")].filter(Boolean);
    const names = [searchFold(a.name), searchFold(airportName(a))];
    const long = t.length >= 3 || /[\u4e00-\u9fff]/.test(t);
    return codes.some((c) => c.startsWith(t)) || cities.some((c) => c.startsWith(t)) || (long && (cities.some((c) => c.includes(t)) || names.some((n) => n.includes(t))));
  };
  return (id, raw) => {
    if (id) {
      if (!seen.has(id)) seen.set(id, known(id));
      if (seen.get(id)) return true;
    }
    return !!raw && searchFold(raw) === t;
  };
}

/** A test for the flights that match the search text; every flight matches empty text. */
export function flightSearch(q: string, ref: RefIndex): (v: FlightView) => boolean {
  const route = routeOf(q.trim(), ref);
  // A route one way is not its words in any order, which the flights the other way have too: as text, it is read whole.
  const matches = searchMatcher(route?.oneWay ? searchFold(q) : q);
  if (!matches) return () => true;
  const from = route && airportTerm(route.from, ref);
  const to = route && airportTerm(route.to, ref);
  return (v) => {
    const f = v.f;
    if (from && to) {
      const dep = (side: Side) => side(f.fromAirportId, f.fromRaw);
      // A diverted flight is on the route it was flown and on the one it was booked.
      const arr = (side: Side) => side(f.toAirportId, f.toRaw) || (!!f.divertedToAirportId && side(f.divertedToAirportId, null));
      if ((dep(from) && arr(to)) || (!route!.oneWay && dep(to) && arr(from))) return true;
    }
    const a = flightAirport(ref, f, f.fromAirportId);
    const b = flightAirport(ref, f, f.toAirportId);
    return matches(searchText([f.flightNumber, v.fromCode, v.toCode, a?.icao, b?.icao, a?.city, b?.city, cityName(a), cityName(b), f.registration, ref.operator(f.airlineId)?.name, airlineLabel(f.airlineId, ref), f.typeCode, f.typeCode && typeName(f.typeCode, ref)]));
  };
}
