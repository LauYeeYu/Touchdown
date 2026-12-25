// An airport's history (docs/13, "Airport history"): where a code that moved to a new airport was before, the codes an
// airport had before its code moved to another, and until which day, so a flight is placed where it flew and a code is
// read as it was on the record's day.
//
// Earlier sites come from Wikidata's "replaces" and "replaced by" (P1365, P1366) between an airport in the tables and
// the one it replaced. A pair is the airport's earlier site when the old airport had no ICAO code of its own on
// Wikidata, or the same one (an old airport with another code is another airport: Doha's, Don Mueang), and the move has
// a day, which is the day the new airport opened: the earlier site's last day is the day before it. Where Wikidata knows
// the opening only to the month or the year, the day the old airport closed stands for it when it falls in that month
// or year. An old airport that closed on another day closed for another reason (Berlin Tempelhof, years before), and a
// pair without the new airport's opening is left out: a wrong site would misplace every flight before it, and a site
// left out only places them where the airport is now.
//
// Codes come from Wikidata's IATA codes (P238) with an end day (P582) and no start (P580): an airport in the tables that
// has another code now had this one until then (Istanbul Atatürk's IST), and a closed airport whose code an airport in
// the same country has now is that airport's earlier site (Athens Ellinikon's ATH). Wikidata writes the end as the last
// day or as the day of the switch, so the end stands only where something took the code over on that day or the next:
// the airport that has it now opened or took it, or, for an airport still in the tables, it closed or its new code
// started. That day is the switch, and the code's last day is the day before. A code an airport had only for a while
// after it opened (Istanbul Airport's ISL) is left out: the table says until when an airport had a code, not since when.
//
// Moves Wikidata lacks, and closed airports in no other table (Berlin Tegel), are curated
// (src/curated/airport-history.ts).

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

/**
 * Wikidata's IATA codes with an end and no start, with what took each over: another airport with the same code (its
 * ICAO code, its opening and the code's start there), or the airport's own other code (its start).
 */
export const AIRPORT_CODES_QUERY = `SELECT ?item ?code ?end ?endPrec ?icao ?coord ?cc ?closed ?closedPrec ?dissolved ?dissolvedPrec ?article ?label ?nextIcao ?nextStart ?nextStartPrec ?nextOpened ?nextOpenedPrec ?ownStart ?ownStartPrec WHERE {
  ?item p:P238 ?st . ?st ps:P238 ?code ; pqv:P582 [ wikibase:timeValue ?end ; wikibase:timePrecision ?endPrec ] .
  FILTER NOT EXISTS { ?st pq:P580 ?anyStart }
  OPTIONAL { ?item wdt:P239 ?icao }
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P17/wdt:P297 ?cc }
  OPTIONAL { ?item p:P3999/psv:P3999 [ wikibase:timeValue ?closed ; wikibase:timePrecision ?closedPrec ] }
  OPTIONAL { ?item p:P576/psv:P576 [ wikibase:timeValue ?dissolved ; wikibase:timePrecision ?dissolvedPrec ] }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label) = "en") }
  OPTIONAL {
    ?next p:P238 ?ns . ?ns ps:P238 ?code . ?next wdt:P239 ?nextIcao .
    OPTIONAL { ?ns pqv:P580 [ wikibase:timeValue ?nextStart ; wikibase:timePrecision ?nextStartPrec ] }
    OPTIONAL { ?next p:P1619/psv:P1619 [ wikibase:timeValue ?nextOpened ; wikibase:timePrecision ?nextOpenedPrec ] }
    FILTER(?next != ?item)
  }
  OPTIONAL {
    ?item p:P238 ?os . ?os ps:P238 ?otherCode ; pqv:P580 [ wikibase:timeValue ?ownStart ; wikibase:timePrecision ?ownStartPrec ] .
    FILTER(?otherCode != ?code)
  }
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
const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
/** Kilometres between two positions, on a sphere. */
const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
/** Two positions of one airport lie within its grounds: the longest runways are about 5.5 km (scripts/runways.ts). */
const SAME_AIRPORT_KM = 10;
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

export function buildAirportHistory(wikidataCsv: string | null, codesCsv: string | null, airports: Airport[], ourAirportsCsv: string): AirportHistoryBuild {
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
      closed: false,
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

  const codes = codeRows(codesCsv, airports, rows, closedByArticle);
  rows.push(...codes.rows);

  // The curated rows, in place of Wikidata's for the same move or code (on that day or the next).
  for (const c of curated) {
    const airport = byId.get(c.airportId);
    const closed = c.ourairports ? closedByIdent.get(c.ourairports) : undefined;
    for (let at = rows.findIndex((r) => r.airportId === c.airportId && daysApart(r.until, c.until) <= 1); at >= 0; at = rows.findIndex((r) => r.airportId === c.airportId && daysApart(r.until, c.until) <= 1)) rows.splice(at, 1);
    if (airport) {
      // The airport's own name, place and position unless given: a code it had before.
      rows.push({ ...airport, elevationFt: c.lat === undefined ? airport.elevationFt : (closed?.elevationFt ?? null), wikidata: null, ourairports: null, closed: false, ...c, airportId: airport.id, until: c.until });
    } else if (c.closed && c.name && c.lat !== undefined && c.lon !== undefined && c.country && c.tz) {
      // A closed airport in no other table: its last row stands for it.
      rows.push({ icao: null, iata: null, city: null, elevationFt: closed?.elevationFt ?? null, wikidata: null, ourairports: null, ...c, name: c.name, lat: c.lat, lon: c.lon, country: c.country, tz: c.tz, closed: true });
    } else {
      notes.push(`airport_history: curated ${c.airportId} is not in the tables, and not a closed airport with its name, position, country and time zone`);
    }
  }

  rows.sort((a, b) => compare(a.airportId, b.airportId) || compare(a.until, b.until));
  notes.push(`airport_history: ${rows.length} rows; ${otherCode} replaced airports with codes of their own left to the airports, ${noDay} without the day of the move, ${notASwitch} that closed on another day`);
  notes.push(...codes.notes);
  if (unsure.length) notes.push(`airport_history: more than one old airport for a move, left out (curate one in src/curated/airport-history.ts): ${unsure.join("; ")}`);
  return { rows, notes };
}

/** A code that ended on Wikidata, with what took it over. */
interface EndedCode {
  item: string;
  code: string;
  /** The end as Wikidata gives it: the last day, or the day of the switch. */
  end: string;
  icao: Set<string>;
  at: { lat: number; lon: number } | null;
  country: string | null;
  label: string | null;
  article: string | null;
  /** The day the airport closed. */
  closed: string | null;
  /** By the ICAO code of another airport with the code: its opening, and the day the code started there. */
  opened: Map<string, string>;
  started: Map<string, string>;
  /** The days this airport's other codes started. */
  ownStarts: Set<string>;
}

/**
 * The rows of codes that moved (the file's comment): a code an airport in the tables had before, at its own place, or a
 * closed airport's site as an earlier site of the airport in the same country that has its code now.
 */
function codeRows(csv: string | null, airports: Airport[], have: AirportHistory[], closedByArticle: Map<string, { ident: string; elevationFt: number | null }>): { rows: AirportHistory[]; notes: string[] } {
  const ended = new Map<string, EndedCode>();
  for (const r of csv ? parseCsvRecords(csv) : []) {
    const end = day(r.end, r.endPrec);
    const code = (r.code ?? "").trim().toUpperCase();
    if (!end || !/^[A-Z]{3}$/.test(code)) continue;
    const item = qid(r.item);
    const key = `${item} ${code} ${end}`;
    const e = ended.get(key) ?? { item, code, end, icao: new Set<string>(), at: null, country: null, label: null, article: null, closed: null, opened: new Map(), started: new Map(), ownStarts: new Set<string>() };
    if (r.icao) e.icao.add(r.icao.toUpperCase());
    const point = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(r.coord ?? "");
    e.at ??= point ? { lon: Number(point[1]), lat: Number(point[2]) } : null;
    e.country ??= r.cc?.toUpperCase() || null;
    e.label ??= r.label || null;
    e.article ??= r.article || null;
    e.closed ??= day(r.closed, r.closedPrec) ?? day(r.dissolved, r.dissolvedPrec);
    const ownStart = day(r.ownStart, r.ownStartPrec);
    if (ownStart) e.ownStarts.add(ownStart);
    if (r.nextIcao) {
      const icao = r.nextIcao.toUpperCase();
      const opened = day(r.nextOpened, r.nextOpenedPrec);
      const start = day(r.nextStart, r.nextStartPrec);
      if (opened) e.opened.set(icao, opened);
      if (start) e.started.set(icao, start);
    }
    ended.set(key, e);
  }

  const byIcao = new Map(airports.filter((a) => a.icao).map((a) => [a.icao!, a]));
  const byIata = new Map<string, Airport>();
  for (const a of airports) if (a.iata && (!byIata.has(a.iata) || (a.icao && !byIata.get(a.iata)!.icao))) byIata.set(a.iata, a);
  const rows: AirportHistory[] = [];
  const counts = { codes: 0, sites: 0, noDay: 0, elsewhere: 0 };
  // An airport's row for the same move already: from "replaces", or for the same old item, or a day apart.
  const known = (airportId: string, item: string, until: string) => [...have, ...rows].some((r) => r.airportId === airportId && (r.wikidata === item || daysApart(r.until, until) <= 1));
  for (const e of [...ended.values()].sort((a, b) => compare(a.item, b.item) || compare(a.end, b.end))) {
    const now = [...e.icao].map((c) => byIcao.get(c)).find(Boolean);
    const holder = byIata.get(e.code);
    const taker = holder && holder !== now && holder.icao ? holder.icao : null;
    // What took the code over, on the end day or the next: the airport that has it now opened or took it.
    const takenOn = taker ? [e.opened.get(taker), e.started.get(taker)] : [];
    const onSwitch = (days: (string | null | undefined)[]) => days.find((d) => d === e.end || d === dayAfter(e.end));
    if (now) {
      // An airport in the tables: the code it had before, at its own place.
      if (now.iata === e.code) continue;
      if (e.at && km(now, e.at) > SAME_AIRPORT_KM) {
        counts.elsewhere++;
        continue;
      }
      const switched = onSwitch([...takenOn, e.closed, ...e.ownStarts]);
      if (!switched) {
        counts.noDay++;
        continue;
      }
      const until = dayBefore(switched);
      if (known(now.id, e.item, until)) continue;
      rows.push({ airportId: now.id, until, icao: now.icao, iata: e.code, name: now.name, city: now.city, country: now.country, lat: now.lat, lon: now.lon, elevationFt: now.elevationFt, tz: now.tz, wikidata: e.item, ourairports: null, closed: false });
      counts.codes++;
    } else if (holder && e.at && e.label && e.country === holder.country) {
      // A closed airport whose code the airport in its country has now: that airport's earlier site.
      const switched = onSwitch(takenOn);
      if (!switched) {
        counts.noDay++;
        continue;
      }
      const until = dayBefore(switched);
      if (known(holder.id, e.item, until)) continue;
      const closed = closedByArticle.get(articleKey(e.article ?? undefined));
      rows.push({
        airportId: holder.id,
        until,
        icao: [...e.icao].sort()[0] ?? holder.icao,
        iata: e.code,
        name: cleanName(e.label),
        city: holder.city,
        country: holder.country,
        lat: round5(e.at.lat),
        lon: round5(e.at.lon),
        elevationFt: closed?.elevationFt ?? null,
        tz: holder.tz,
        wikidata: e.item,
        ourairports: closed?.ident ?? null,
        closed: false,
      });
      counts.sites++;
    }
  }
  return {
    rows,
    notes: [`airport_history: from codes that moved, ${counts.codes} earlier codes and ${counts.sites} earlier sites; ${counts.noDay} without the day of the switch, ${counts.elsewhere} at another place than the airport with the ICAO code now`],
  };
}
