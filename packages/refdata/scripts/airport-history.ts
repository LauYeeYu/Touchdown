// An airport's earlier sites (docs/13, "Airport history"): where a code that moved to a new airport was before, and
// until which day, so a flight is placed where it flew. From Wikidata's "replaces" and "replaced by" (P1365, P1366)
// between an airport in the tables and the one it replaced, with the curated rows Wikidata lacks
// (src/curated/airport-history.ts).
//
// A pair is the airport's earlier site when the old airport had no ICAO code of its own on Wikidata, or the same one
// (an old airport with another code is another airport: Doha's, Don Mueang), and the move has a day, which is the day
// the new airport opened: the earlier site's last day is the day before it. Where Wikidata knows the opening only to
// the month or the year, the day the old airport closed stands for it when it falls in that month or year. An old
// airport that closed on another day closed for another reason (Berlin Tempelhof, years before), and a pair without
// the new airport's opening is left out: a wrong site would misplace every flight before it, and a site left out only
// places them where the airport is now. Moves Wikidata lacks are curated.

import type { Airport, AirportHistory } from "../../core/src/ref/types.ts";
import { airportHistory as curated } from "../src/curated/airport-history.ts";
import { compare, parseCsvRecords } from "./lib.ts";

export const AIRPORT_HISTORY_QUERY = `SELECT ?old ?new ?newIcao ?opened ?openedPrec ?closed ?closedPrec ?dissolved ?dissolvedPrec ?oldIcao ?oldIata ?coord ?article ?label WHERE {
  { ?new wdt:P1365 ?old } UNION { ?old wdt:P1366 ?new }
  ?new wdt:P239 ?newIcao .
  OPTIONAL { ?new p:P1619/psv:P1619 [ wikibase:timeValue ?opened; wikibase:timePrecision ?openedPrec ] }
  OPTIONAL { ?old p:P3999/psv:P3999 [ wikibase:timeValue ?closed; wikibase:timePrecision ?closedPrec ] }
  OPTIONAL { ?old p:P576/psv:P576 [ wikibase:timeValue ?dissolved; wikibase:timePrecision ?dissolvedPrec ] }
  OPTIONAL { ?old wdt:P239 ?oldIcao } OPTIONAL { ?old wdt:P238 ?oldIata }
  OPTIONAL { ?old wdt:P625 ?coord }
  OPTIONAL { ?article schema:about ?old; schema:isPartOf <https://en.wikipedia.org/> }
  OPTIONAL { ?old rdfs:label ?label FILTER(LANG(?label) = "en") }
}`;

/** Wikidata's precisions for a date known to the day, the month and the year, and how much of the date each keeps. */
const PRECISION: Record<string, number> = { "11": 10, "10": 7, "9": 4 };

interface Pair {
  old: string;
  newIcao: string;
  /** The new airport's opening, as far as Wikidata knows it: YYYY-MM-DD, YYYY-MM or YYYY. */
  opened: string | null;
  /** The old airport's closing day. */
  closed: string | null;
  oldIcao: Set<string>;
  oldIata: Set<string>;
  at: { lat: number; lon: number } | null;
  article: string | null;
  label: string | null;
}

const qid = (uri: string | undefined) => (uri ?? "").split("/").pop() ?? "";
const round5 = (x: number) => Math.round(x * 1e5) / 1e5;
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const known = (value: string | undefined, precision: string | undefined) => (value && PRECISION[precision ?? ""] ? value.slice(0, PRECISION[precision!]) : null);
const day = (value: string | undefined, precision: string | undefined) => (precision === "11" ? known(value, precision) : null);
/** An English Wikipedia article's address as OurAirports and Wikidata write it, the same for both. */
const articleKey = (url: string | undefined) => {
  if (!url) return "";
  const https = url.replace(/^http:/, "https:");
  // A link OurAirports stored with a stray "%" is kept as it is.
  let text = https;
  try {
    text = decodeURIComponent(https);
  } catch {
    // keep it
  }
  return text.replace(/ /g, "_");
};
/** "Guangzhou Baiyun International Airport (1933–2004)": the years only tell it apart from the airport now. */
const cleanName = (label: string) => label.replace(/\s*\([^)]*\d{4}[^)]*\)\s*$/, "").trim();

export interface AirportHistoryBuild {
  rows: AirportHistory[];
  notes: string[];
}

export function buildAirportHistory(wikidataCsv: string | null, airports: Airport[], ourAirportsCsv: string): AirportHistoryBuild {
  const notes: string[] = [];
  const byIcao = new Map(airports.filter((a) => a.icao).map((a) => [a.icao!, a]));
  const byId = new Map(airports.map((a) => [a.id, a]));

  // OurAirports' closed airports, for an old site's elevation and, by the runways build, its runways.
  const closedByArticle = new Map<string, { ident: string; elevationFt: number | null }>();
  const closedByIdent = new Map<string, { ident: string; elevationFt: number | null }>();
  for (const r of parseCsvRecords(ourAirportsCsv)) {
    if (r.type !== "closed") continue;
    const elevation = r.elevation_ft ? Math.round(Number(r.elevation_ft)) : null;
    const closed = { ident: (r.ident ?? "").trim(), elevationFt: Number.isFinite(elevation) ? elevation : null };
    closedByIdent.set(closed.ident, closed);
    if (r.wikipedia_link) closedByArticle.set(articleKey(r.wikipedia_link), closed);
  }

  const pairs = new Map<string, Pair>();
  for (const r of wikidataCsv ? parseCsvRecords(wikidataCsv) : []) {
    const key = `${qid(r.old)} ${r.newIcao}`;
    const p = pairs.get(key) ?? { old: qid(r.old), newIcao: (r.newIcao ?? "").toUpperCase(), opened: null, closed: null, oldIcao: new Set(), oldIata: new Set(), at: null, article: null, label: null };
    p.opened ??= known(r.opened, r.openedPrec);
    p.closed ??= day(r.closed, r.closedPrec) ?? day(r.dissolved, r.dissolvedPrec);
    if (r.oldIcao) p.oldIcao.add(r.oldIcao.toUpperCase());
    if (r.oldIata) p.oldIata.add(r.oldIata.toUpperCase());
    const point = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(r.coord ?? "");
    p.at ??= point ? { lon: Number(point[1]), lat: Number(point[2]) } : null;
    p.article ??= r.article || null;
    p.label ??= r.label || null;
    pairs.set(key, p);
  }

  const found = new Map<string, { row: AirportHistory; closedOnTheDay: boolean }[]>();
  let otherCode = 0;
  let noDay = 0;
  let notASwitch = 0;
  for (const p of pairs.values()) {
    const airport = byIcao.get(p.newIcao);
    if (!airport || !p.at || !p.label) continue;
    if (p.oldIcao.size && !p.oldIcao.has(p.newIcao)) {
      otherCode++;
      continue;
    }
    const sure = p.opened?.length === 10;
    const until = sure ? dayBefore(p.opened!) : p.opened && p.closed?.startsWith(p.opened) ? p.closed : null;
    if (!until) {
      noDay++;
      continue;
    }
    if (sure && p.closed && p.closed !== p.opened && p.closed !== until) {
      notASwitch++;
      continue;
    }
    const closed = closedByArticle.get(articleKey(p.article ?? undefined));
    const row: AirportHistory = {
      airportId: airport.id,
      until,
      icao: airport.icao,
      iata: [...p.oldIata].sort()[0] ?? airport.iata,
      name: cleanName(p.label),
      city: airport.city,
      country: airport.country,
      lat: round5(p.at.lat),
      lon: round5(p.at.lon),
      elevationFt: closed?.elevationFt ?? null,
      tz: airport.tz,
      wikidata: p.old,
      ourairports: closed?.ident ?? null,
    };
    const key = `${row.airportId} ${until}`;
    found.set(key, [...(found.get(key) ?? []), { row, closedOnTheDay: !!p.closed }]);
  }

  // Two old airports for one move: the one that closed as the new one opened, else neither.
  const rows: AirportHistory[] = [];
  const unsure: string[] = [];
  for (const [key, list] of found) {
    const sure = list.length === 1 ? list : list.filter((x) => x.closedOnTheDay);
    if (sure.length === 1) rows.push(sure[0]!.row);
    else unsure.push(`${key} (${list.map((x) => x.row.name).join(", ")})`);
  }

  // The curated rows, in place of Wikidata's for the same move.
  for (const c of curated) {
    const airport = byId.get(c.airportId);
    if (!airport) {
      notes.push(`airport_history: curated ${c.airportId} is not in the tables`);
      continue;
    }
    const closed = c.ourairports ? closedByIdent.get(c.ourairports) : undefined;
    const at = rows.findIndex((r) => r.airportId === c.airportId && r.until === c.until);
    if (at >= 0) rows.splice(at, 1);
    rows.push({
      icao: airport.icao,
      iata: airport.iata,
      city: airport.city,
      country: airport.country,
      tz: airport.tz,
      elevationFt: closed?.elevationFt ?? null,
      wikidata: null,
      ourairports: null,
      ...c,
    });
  }

  rows.sort((a, b) => compare(a.airportId, b.airportId) || compare(a.until, b.until));
  notes.push(`airport_history: ${rows.length} earlier sites; ${otherCode} replaced airports with codes of their own left to the airports, ${noDay} without the day of the move, ${notASwitch} that closed on another day`);
  if (unsure.length) notes.push(`airport_history: more than one old airport for a move, left out (curate one in src/curated/airport-history.ts): ${unsure.join("; ")}`);
  return { rows, notes };
}
