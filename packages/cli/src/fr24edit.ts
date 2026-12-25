// `edit REF… --fr24` (docs/34, "Changing"): a flight filled from what Flightradar24 recorded of it, as one change file.
// Its row on the flight number's page gives the aircraft (registration and type), the aircraft's page its model, the
// row's track file its track and, from the track's own times, its takeoff and landing (trackGroundTimes); the facts
// lookup then gives the aircraft's serial number and transponder address. The file holds, for each flight, the edit, the
// track and the facts, in that order: the facts name the flight, whose aircraft the edit gives it (docs/34, "Change
// files"), so one review imports them all. Everything rests on the track fitting the flight: a track that does not is
// another day's or another route's row, and nothing of that flight is taken.

import { t } from "@touchdown/i18n/cli";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { againChange, applyChange, bookingOf, completingFlights, divertedOrBack, FLIGHT_EDIT_FIELDS, copyStore, fitTrackFile, flightDay, flightEdit, isEmptyChange, readTrackFile, refOverridesOf, trackChangeFor, trackGroundTimes, turnedBack, ulid, type Built, type EditInput, type Flight, type InboxChange, type RefIndex, type Store, type TrackFile } from "@touchdown/core";
import { lookupAirframes, type Provider } from "./airframes.ts";
import { editHelp, parse, writeChanges } from "./change.ts";
import { ChromeTab } from "./chrome.ts";
import { privatePath, shownPath } from "./paths.ts";
import { fr24Evidence, fr24Pages, fr24Url, type Fr24Options, type Fr24Page } from "./providers/fr24.ts";
import { againRowOf, divertedTo, downloadFr24Track, flown, fr24RowOf, readFr24Flights, type Fr24DownloadProblem, type Fr24FlightRow } from "./providers/fr24flights.ts";
import { CACHE_DAYS, DEFAULT_CACHE, DEFAULT_CHROME_PORT, DEFAULT_FR24_DELAY_S, providers } from "./providers/index.ts";
import { fail, findFlight, flightRefLabel, notFound, openOrFail } from "./read.ts";

/** Never on the command line, where the shell's history keeps them. */
const PRIVATE_FIELDS = new Set(["ticketNumber", "bookingRef"]);

/** Where a copy of each track file downloaded is kept, named after its day and the name Flightradar24 gave it. */
export const FR24_TRACKS_DIR = privatePath("tracks/fr24-mine");
const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Flightradar24 as the command reads it: a flight number's page, a row's track file, an aircraft's page. */
export interface Fr24FlightSource {
  rows(flightNumber: string): Promise<Fr24FlightRow[] | { blocked: true }>;
  /** The track file of a row of the page read last: its name and text, or why there is none. */
  track(row: Fr24FlightRow): Promise<{ name: string; text: string } | { problem: string }>;
  aircraft(registration: string): Promise<Fr24Page | { blocked: string }>;
}

/** The REF a flight is known by: "UA123@2026-12-14". */
const refOf = (f: Flight) => (f.flightNumber && f.scheduledDate ? `${f.flightNumber}@${f.scheduledDate}` : f.id);

/** The log's other flights of the same booking: the same flight number, date and departure, such as the return before it. */
const sameBooking = (store: Store, f: Flight) => store.all("flights").filter((g) => g.id !== f.id && g.flightNumber === f.flightNumber && g.scheduledDate === f.scheduledDate && g.fromAirportId === f.fromAirportId);

export interface Fr24EditOptions {
  /** Values for the flight that flew again after a return, as `edit` names them: the user's seat on it. */
  again?: EditInput;
  /** The id the flight that flew again gets; a new one by default. */
  newId?: () => string;
}

/**
 * The changes that fill the flights from Flightradar24, worked out on a copy of the log, and a note for each flight, or
 * part of one, left out and why. The facts lookup (`providers`) runs on the copy once each flight's edit is on it. A
 * flight that turned back and flew again that day, from the same airport, brings the flight that flew again, added
 * with its booking (core `againChange`), unless the log has it already.
 */
export async function fr24FlightChanges(store: Store, ref: RefIndex, flights: Flight[], src: Fr24FlightSource, sources: Provider[], say: (line: string) => void, opts: Fr24EditOptions = {}): Promise<{ changes: InboxChange[]; notes: string[] }> {
  const work = copyStore(store);
  const changes: InboxChange[] = [];
  const notes: string[] = [];
  const pages = new Map<string, Fr24FlightRow[]>();
  const code = (id: string | null) => ref.airport(id)?.iata ?? ref.airport(id)?.icao ?? "?";
  const newId = opts.newId ?? (() => ulid());
  let againUsed = false;

  /**
   * One row's aircraft, track and times, built into a change by `build` (an edit, or the flight that flew again), then
   * its track and the aircraft's facts. `target` is the flight its track is fitted to. False when nothing was taken.
   */
  const take = async (flight: string, target: Flight, row: Fr24FlightRow, build: (input: EditInput) => Built<InboxChange>): Promise<boolean> => {
    if (!row.registration) {
      notes.push(t("cliWrite.fr24Edit.noAircraft", { flight }));
      return false;
    }
    say(t("cliWrite.fr24Edit.found", { flight, aircraft: row.typeCode ? `${row.registration} (${row.typeCode})` : row.registration, status: row.status }));
    const input: EditInput = row.typeCode ? { registration: row.registration, typeCode: row.typeCode } : { registration: row.registration };
    // Diverted, or turned back to where it left: the airport it landed at, which its track is fitted to.
    const diverted = divertedTo(row);
    if (diverted) input.divertedTo = diverted;
    const landedAt = diverted ? (ref.airportByCode(diverted, flightDay(target))?.id ?? null) : target.divertedToAirportId;
    const page = await src.aircraft(row.registration);
    const model = "blocked" in page ? null : fr24Evidence(row.registration, page, ref, fr24Url(row.registration))?.model;
    if (model) input.model = model;

    let track: { file: TrackFile; coverage: "complete" | "partial" } | null = null;
    const file = await src.track(row);
    const read = "problem" in file ? { error: file.problem } : readTrackFile(file.name, file.text);
    // Without a track, the aircraft is still the row's: on the flight's day, between its airports.
    if ("error" in read) notes.push(t("cliWrite.fr24Edit.noTrack", { flight, problem: read.error }));
    else {
      const fit = fitTrackFile(read.points, { ...target, divertedToAirportId: landedAt }, ref);
      if ("problem" in fit) {
        notes.push(t("cliWrite.fr24Edit.notThisFlight", { flight, problem: fit.problem }));
        return false;
      }
      const times = trackGroundTimes(fit.points);
      if (times.takeoff) input.takeoff = times.takeoff;
      if (times.landing) input.landing = times.landing;
      track = { file: { ...read, points: fit.points }, coverage: fit.coverage };
    }

    const built = build(input);
    if ("error" in built) {
      notes.push(`${flight}: ${built.error}`);
      return false;
    }
    notes.push(...built.notes.map((n) => `${flight}: ${n}`));
    if (!isEmptyChange(built.change)) {
      changes.push(built.change);
      applyChange(work, ref, built.change, () => [], { history: false });
    }
    if (track) changes.push(trackChangeFor(target.id, track.file, track.coverage));
    // The aircraft the change gave the flight, on the copy: its facts name the flight, as the aircraft has no id in the log yet.
    const report = await lookupAirframes(work, ref, { providers: sources, only: [row.registration], log: say });
    for (const x of report.stored) changes.push({ op: "facts", flightId: target.id, facts: x.facts });
    return true;
  };

  try {
    for (const [i, f] of flights.entries()) {
      const flight = refOf(f);
      if (!f.flightNumber || !f.scheduledDate) {
        notes.push(t("cliWrite.fr24Edit.noFlightNumber", { flight }));
        continue;
      }
      let rows = pages.get(f.flightNumber);
      if (!rows) {
        const read = await src.rows(f.flightNumber);
        if ("blocked" in read) {
          notes.push(t("cliWrite.fr24Edit.stopped", { count: flights.length - i }));
          break;
        }
        pages.set(f.flightNumber, (rows = read));
      }
      const others = sameBooking(work, f);
      const row = fr24RowOf(rows, f, ref, { onward: !turnedBack(f) && others.some(turnedBack) });
      if (!row) {
        notes.push(t("cliWrite.fr24Edit.notOnPage", { flight, flightNumber: f.flightNumber, from: code(f.fromAirportId), to: code(f.toAirportId), date: f.scheduledDate }));
        continue;
      }
      if (!flown(row)) {
        notes.push(t("cliWrite.fr24Edit.notLanded", { flight, status: row.status }));
        continue;
      }
      if (!(await take(flight, f, row, (input) => flightEdit(work, ref, work.get("flights", f.id)!, input)))) continue;

      // Turned back, then flew again: the flight that flew again, unless the log has it already (docs/10, "Diversions").
      const next = others.length ? null : againRowOf(rows, row, f, ref);
      if (!next) continue;
      const id = newId();
      // Fitted by the day alone: the booking's timetable is the one it was late on.
      const target = { ...f, ...bookingOf(f), id, divertedToAirportId: null, takeoffAt: null, landingAt: null, departureScheduledAt: null, arrivalScheduledAt: null } as Flight;
      if (await take(t("cliWrite.fr24Edit.again", { flight }), target, next, (input) => againChange(work, ref, work.get("flights", f.id)!, id, { ...opts.again, ...input }))) againUsed = true;
    }
  } finally {
    ref.setUserOverrides(refOverridesOf(store));
  }
  if (opts.again && Object.keys(opts.again).length && !againUsed) notes.push(t("cliWrite.fr24Edit.againUnused"));
  return { changes, notes };
}

const DOWNLOAD_PROBLEM: Record<Fr24DownloadProblem | "tooBig", () => string> = {
  noChrome: () => t("cliWrite.fr24Edit.download.noChrome"),
  noMenu: () => t("cliWrite.fr24Edit.download.noMenu"),
  noCsv: () => t("cliWrite.fr24Edit.download.noCsv"),
  none: () => t("cliWrite.fr24Edit.download.none"),
  tooBig: () => t("cliWrite.fr24Edit.download.tooBig"),
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Flightradar24 through the user's Chrome: a pause before each flight number's page, each download into a new empty directory. */
function chromeSource(tab: ChromeTab, opts: Fr24Options, say: (line: string) => void): Fr24FlightSource & { close(): Promise<void> } {
  const pages = fr24Pages(opts);
  let last = 0;
  const downloads = privatePath("cache/fr24-downloads");
  return {
    async rows(flightNumber) {
      const wait = last + opts.delayMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      return readFr24Flights(tab, flightNumber);
    },
    async track(row) {
      mkdirSync(downloads, { recursive: true });
      const dir = mkdtempSync(join(downloads, "d-"));
      try {
        const got = await downloadFr24Track(tab, opts.port, row, dir);
        if ("problem" in got) return { problem: DOWNLOAD_PROBLEM[got.problem]() };
        if (statSync(got.path).size > MAX_FILE_BYTES) return { problem: DOWNLOAD_PROBLEM.tooBig() };
        const text = readFileSync(got.path, "utf8");
        // The name the site gave, as a plain file name.
        const name = basename(got.name).replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || `${row.id}.csv`;
        mkdirSync(FR24_TRACKS_DIR, { recursive: true });
        const kept = join(FR24_TRACKS_DIR, `${row.date}_${name}`);
        writeFileSync(kept, text, { mode: 0o600 });
        say(t("cliWrite.fr24Edit.kept", { name, path: shownPath(kept) }));
        return { name, text };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    aircraft: (registration) => pages.read(registration, fr24Url(registration)),
    close: () => pages.close(),
  };
}

/** The onward flight's own values given with --again, as `edit` names them: never a ticket number or booking reference. */
function againInput(values: string[], json: boolean): EditInput {
  const again: EditInput = {};
  for (const v of values) {
    const eq = v.indexOf("=");
    const field = eq < 0 ? v : v.slice(0, eq);
    if (PRIVATE_FIELDS.has(field)) return fail(json, t("cliWrite.fr24Edit.againPrivate"));
    if (eq < 1 || !v.slice(eq + 1).trim() || !(FLIGHT_EDIT_FIELDS as readonly string[]).includes(field)) return fail(json, t("cliWrite.fr24Edit.againField", { value: v }));
    again[field] = v.slice(eq + 1);
  }
  return again;
}

/**
 * `edit REF --again F=V…` without --fr24: the flight that took the user on after REF diverted or turned back (docs/10,
 * "Diversions"), as the web app's "Add onward flight" adds it: REF's booking from where it landed, with the values
 * given, in one change file for a review.
 */
export async function onwardCommand(args: string[]) {
  const json = args.includes("--json");
  if (args.includes("--set") || args.includes("--clear")) return fail(json, t("cliWrite.onward.noSet"));
  const c = parse(args, editHelp(), { lists: ["--again"] });
  if (c.positional.length !== 1) return fail(c.json, c.positional.length ? t("cliWrite.change.edit.oneRef") : t("cliWrite.change.edit.whichRecord"));
  const again = againInput(c.lists.get("--again") ?? [], c.json);
  const log = await openOrFail(c.json, c.log);
  const found = findFlight(log.store, c.positional[0]!);
  if (!("row" in found)) return notFound(c.json, found);
  const f = found.row;
  if (!divertedOrBack(f)) return fail(c.json, t("cliWrite.onward.notDiverted", { ref: c.positional[0]! }));
  const already = [...completingFlights(log.store.all("flights"))].find(([, x]) => x.after.id === f.id)?.[0];
  if (already) return fail(c.json, t("cliWrite.onward.already", { ref: c.positional[0]!, onward: `${flightRefLabel(log.store.get("flights", already)!)} · ${already}` }));
  const built = againChange(log.store, log.ref, f, ulid(), again);
  if ("error" in built) return fail(c.json, built.error);
  return writeChanges(log, "edit", [built.change], c, built.notes);
}

export async function fr24EditCommand(args: string[]) {
  const json = args.includes("--json");
  if (args.includes("--set") || args.includes("--clear")) return fail(json, t("cliWrite.fr24Edit.noSet"));
  const c = parse(args, editHelp(), { switches: ["--fr24"], values: ["--chrome-port", "--fr24-delay"], lists: ["--again"] });
  if (!c.positional.length) return fail(c.json, t("cliWrite.change.edit.whichRecord"));
  // The flight that flew again after a return: values only the user knows, such as the seat.
  const again = againInput(c.lists.get("--again") ?? [], c.json);
  const port = Number(c.values.get("--chrome-port") ?? DEFAULT_CHROME_PORT);
  const delayS = Number(c.values.get("--fr24-delay") ?? DEFAULT_FR24_DELAY_S);
  const log = await openOrFail(c.json, c.log);
  const flights = c.positional.map((text) => {
    const found = findFlight(log.store, text);
    return "row" in found ? found.row : notFound(c.json, found);
  });
  const tab = await ChromeTab.open(port);
  if (!tab) return fail(c.json, t("cliWrite.providers.fr24.noChrome", { port }));
  const say = (line: string) => {
    if (!c.json) console.log(line);
  };
  const opts: Fr24Options = { port, delayMs: Math.max(5, delayS) * 1000, cacheDir: DEFAULT_CACHE, maxAgeDays: CACHE_DAYS };
  const src = chromeSource(tab, opts, say);
  let built: { changes: InboxChange[]; notes: string[] };
  try {
    built = await fr24FlightChanges(log.store, log.ref, flights, src, providers(log.ref, say, opts), say, { again });
  } finally {
    await src.close();
    await tab.close();
  }
  say("");
  return writeChanges(log, "edit", built.changes, c, built.notes);
}
