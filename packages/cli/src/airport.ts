// `touchdown airport CODE` (docs/34, "Reading"): an airport's page: how often the user left from it, landed at it
// and changed planes there, the flights, the aircraft photographed there, and its runways and passenger buildings,
// which the page's globe draws (docs/31, "Airports"). An airport the log has never been to shows those alone. And
// `touchdown airports`: the Airports page's list of the airports the log has been to, and with --all of every airport.

import { cityName, flightName, todayIn } from "@touchdown/core";
import { AIRPORT_ORDERS, airlineLabel, airportLayout, airportList, airportSummary, airportWithCode, countryName, earlierSiteLines, primaryCode, secondaryCode, shortAirport, shownAirports, sortAirports, textCode, type AirportOrder } from "@touchdown/core/view";
import { readAirportParts } from "@touchdown/refdata/airport-map-files";
import { loadRunways } from "@touchdown/refdata/runways";
import { list, t } from "@touchdown/i18n/cli";
import { aircraftLabel, airportJson, duration, flightJson, statusMark } from "./shape.ts";
import { argsOrHelp, fail, findAirport, openOrFail, optionLines, periodOf, plain, printJson, readFrom, readOptions, section, table, usage, EXIT } from "./read.ts";
import { bold, dim, tc } from "./term.ts";

export const airportsHelp = () => `${usage("./touchdown airports [--all] [--search TEXT] [--sort count | last | first | name | country] [--log FILE] [--json]")}

${t("cliRead.airports.help")}

${optionLines(15, [
  ["--all", t("cliRead.airports.option.all")],
  ["--search TEXT", t("cliRead.airports.option.search")],
  ["--sort ORDER", t("cliRead.airports.option.sort")],
])}
${readOptions(15)}`;

export async function airportsCommand(args: string[]) {
  const a = argsOrHelp(args, { values: ["--search", "--sort"], flags: ["--all"] }, airportsHelp(), [0, 0]);
  const json = a.flags.has("--json");
  const sort = (a.values.get("--sort") ?? "count") as AirportOrder;
  if (!AIRPORT_ORDERS.includes(sort)) return fail(json, t("cliRead.airports.sortInvalid"));
  const log = await openOrFail(json, a.values.get("--log"));
  const rows = airportList(log.store, log.ref);
  const countries = new Set(rows.map((r) => log.ref.airport(r.id)?.country).filter(Boolean)).size;
  const search = (a.values.get("--search") ?? "").trim();
  // The page's All is --all here: in a terminal, the log's airports serve better to start with.
  const shown = sortAirports(shownAirports(log.ref, rows, { all: a.flags.has("--all"), search }), sort, log.ref, search);

  if (json)
    return printJson({
      ok: true,
      from: log.from,
      total: rows.length,
      countries,
      count: shown.length,
      airports: shown.map((r) => ({ airport: airportJson(log, r.id, null), flights: r.flights, departures: r.departures, landings: r.landings, transits: r.transits, sightings: r.sightings, first: r.first, last: r.last })),
    });
  const summary = rows.length ? tc("cliRead.airports.summary", { airports: rows.length, countries }, { b: bold }) : t("cliRead.airports.empty");
  console.log(`${[summary, shown.length !== rows.length ? t("cliRead.airports.shown", { count: shown.length }) : null].filter(Boolean).join(" ")} ${dim(readFrom(log))}`);
  if (!shown.length) {
    if (search) console.log(t("cliRead.airports.none"));
    return;
  }
  console.log("");
  const n = (v: number) => (v ? String(v) : "");
  const head = [
    { head: t("cliRead.column.airport") },
    { head: t("cliRead.column.name"), flex: true },
    { head: t("cliRead.column.country") },
    { head: t("cliRead.column.flown"), align: "right" as const },
    { head: t("cliRead.column.transits"), align: "right" as const },
    { head: t("cliRead.column.seen"), align: "right" as const },
    { head: t("cliRead.column.first") },
    { head: t("cliRead.column.last") },
  ];
  const lines = table(
    head,
    shown.map((r) => {
      const ap = log.ref.airport(r.id)!;
      return [textCode(ap, null, log.codes), shortAirport(ap, log.ref), countryName(ap.country), n(r.flights), n(r.transits), n(r.sightings), r.first ?? "", r.last ?? ""];
    }),
  );
  for (const line of lines) console.log(line);
}

export const airportHelp = () => `${usage("./touchdown airport CODE [--year Y | all] [--log FILE] [--json]")}

${t("cliRead.airport.help")}

${optionLines(13, [
  ["CODE", t("cliRead.airport.option.code")],
  ["--year Y", t("cliRead.option.yearDefault")],
])}
${readOptions(13)}

${t("cliRead.airport.exit")}`;

export async function airportCommand(args: string[]) {
  const a = argsOrHelp(args, { values: ["--year"] }, airportHelp(), [1, 1]);
  const json = a.flags.has("--json");
  // With the tracks' positions, so distances are the ones flown, as the web app shows them.
  const log = await openOrFail(json, a.values.get("--log"), { tracks: true });
  const ap = findAirport(log.ref, a.positional[0]!);
  if (!ap) return fail(json, t("cliRead.find.airport.notCode", { text: a.positional[0]! }), EXIT.notFound);
  const year = periodOf(log.store, a.values.get("--year"), "default");
  if (typeof year !== "string") return fail(json, year.error);
  const s = airportSummary(log.store, log.ref, ap.id, year, log.codes);
  const logged = s.everFlight || s.everSpotted;
  const dep = s.visits.departures.length;
  const land = s.visits.landings.length;
  const trans = s.visits.transits.length;
  const layout = airportLayout(log.ref, ap.id, await loadRunways(), readAirportParts(ap.id, ap), log.unit);

  if (json)
    return printJson({
      ok: true,
      from: log.from,
      year,
      airport: airportJson(log, ap.id, null),
      // Where its code was before the airport moved (docs/13, "Airport history").
      earlierSites: log.ref.earlierSites(ap.id).map((h) => ({ ...airportJson(log, ap.id, null, h.until), lat: h.lat, lon: h.lon })),
      departures: dep,
      landings: land,
      transits: trans,
      daysSpotting: s.days.size,
      firstDay: s.firstDay,
      mostFlownWith: s.topOther ? { airport: airportJson(log, s.topOther[0], null), flights: s.topOther[1] } : null,
      flights: [...s.here].reverse().map((v) => ({ ...flightJson(log, v), transit: s.transitIds.has(v.f.id) })),
      spotted: s.spotted.map((x) => ({ aircraftId: x.airframeId, registration: x.registration, typeCode: x.typeCode, type: aircraftLabel(log, x.typeCode, null) || null, airline: x.operatorId ? airlineLabel(x.operatorId, log.ref) : x.operatorRaw, sightings: x.count, days: x.days.size, last: x.last, flownOn: x.airframeId ? (s.flownOn.get(x.airframeId) ?? 0) : 0 })),
      logged,
      runways: layout.runways.map((r) => ({ name: r.name, lengthM: r.lengthM, widthM: r.widthM })),
      terminals: layout.terminals,
      satellites: layout.satellites,
      piers: layout.piers,
    });

  const name = shortAirport(ap.id, log.ref);
  const other = secondaryCode(ap, log.codes);
  console.log(bold(`${primaryCode(ap, null, log.codes)} · ${cityName(ap) ?? ap.name}`) + dim(` · ${ap.name}${ap.country ? `, ${countryName(ap.country)}` : ""}${other ? ` · ${other}` : ""}`));
  for (const line of earlierSiteLines(log.ref, ap.id, log.unit)) console.log(dim(line));
  const thisYear = todayIn().slice(0, 4);
  const period = year === "all" ? "all" : year === thisYear ? "current" : "past";
  const parts: string[] = [];
  if (dep) parts.push(t("cliRead.airport.visits.left", { airport: name, count: dep }));
  if (land) parts.push(dep ? t("cliRead.airport.visits.landedThere", { count: land }) : t("cliRead.airport.visits.landed", { airport: name, count: land }));
  if (trans) parts.push(dep || land ? t("cliRead.airport.visits.changedThere", { count: trans }) : t("cliRead.airport.visits.changed", { airport: name, count: trans }));
  const sentences: string[] = [];
  if (parts.length) sentences.push(t("cliRead.airport.visits", { period, year, visits: list(parts) }));
  if (s.sightings.length) sentences.push(t("cliRead.airport.photographed", { aircraft: s.spotted.length, days: s.days.size }));
  if (s.topOther) sentences.push(t("cliRead.airport.mostOften", { airport: plain(airportWithCode(s.topOther[0], log.ref, null, log.codes)), count: s.topOther[1] }));
  // A planned flight still to come is listed, marked, but counted nowhere (docs/31, "Planned flights").
  const planned = s.here.length - s.counted.length;
  if (!sentences.length && planned) sentences.push(t("cliRead.airport.planned", { airport: name, count: planned }));
  console.log(sentences.length ? sentences.join(" ") : t("cliRead.airport.nothing", { airport: name, year: logged ? year : "all" }));

  if (s.here.length) {
    const rows = [...s.here].reverse().map((v) => [v.day ?? "", `${v.fromCode} → ${v.toCode}${statusMark(v)}`, flightName(v.f) ?? "", airlineLabel(v.f.airlineId, log.ref) || v.f.airlineRaw || "", [aircraftLabel(log, v.f.typeCode, null), v.f.registration].filter(Boolean).join(" · "), duration(v.min), s.transitIds.has(v.f.id) ? t("cliRead.airport.transit") : ""]);
    const head = [{ head: t("cliRead.column.date") }, { head: t("cliRead.column.route") }, { head: t("cliRead.column.flight") }, { head: t("cliRead.column.airline") }, { head: t("cliRead.column.aircraft"), flex: true }, { head: t("cliRead.column.time"), align: "right" as const }, { head: "" }];
    for (const line of section(t("cliRead.airport.flights", { count: s.counted.length, planned }), table(head, rows))) console.log(line);
  }
  if (s.spotted.length) {
    const rows = s.spotted.map((x) => [x.registration, aircraftLabel(log, x.typeCode, null), x.operatorId ? airlineLabel(x.operatorId, log.ref) : (x.operatorRaw ?? ""), String(x.count), x.last ?? "", x.airframeId && s.flownOn.get(x.airframeId) ? t("cliRead.airport.flew", { count: s.flownOn.get(x.airframeId)! }) : ""]);
    const head = [{ head: t("cliRead.column.registration") }, { head: t("cliRead.column.aircraft"), flex: true }, { head: t("cliRead.column.airline") }, { head: t("cliRead.column.seen"), align: "right" as const }, { head: t("cliRead.column.last") }, { head: "" }];
    for (const line of section(t("cliRead.airport.spotted", { count: s.spotted.length }), table(head, rows))) console.log(line);
  }
  if (layout.runways.length) {
    const head = [{ head: t("cliRead.column.runway") }, { head: t("cliRead.column.length"), align: "right" as const }, { head: t("cliRead.column.width"), align: "right" as const }];
    for (const line of section(t("cliRead.airport.runways", { count: layout.runways.length }), table(head, layout.runways.map((r) => [r.name, r.length, r.width ?? ""])))) console.log(line);
  }
  const buildings = [["terminal", layout.terminals], ["satellite", layout.satellites], ["pier", layout.piers]] as const;
  if (buildings.some(([, names]) => names.length)) console.log("");
  for (const [kind, names] of buildings) if (names.length) console.log(t("cliRead.airport.buildings", { kind, names: list(names) }));
  console.log(dim(`\n${readFrom(log)}`));
}
