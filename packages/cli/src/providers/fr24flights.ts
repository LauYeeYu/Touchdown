// Flightradar24's page of a flight number, its history a row a day (the aircraft, the times and the status), and the
// track file of one of its rows, read and downloaded through the user's Chrome as the aircraft pages are (fr24.ts,
// docs/13-reference-data.md, "Flightradar24"): opt-in (--fr24), and a bot check stops it.
//
// The page's times are clock times in the time zone the account shows ("1:29 PM"), with no zone named, so they are not
// read: the takeoff and landing come from the track file's own times (trackGroundTimes in core).

import type { Flight, RefIndex } from "@touchdown/core";
import { ChromeTab, catchDownloads } from "../chrome.ts";

export interface Fr24FlightRow {
  /** The page's id of the row (data-flight-id), digits. */
  id: string;
  /** The day it gives, YYYY-MM-DD. */
  date: string;
  /** Each airport's codes, IATA and ICAO. */
  from: string[];
  to: string[];
  typeCode: string | null;
  registration: string | null;
  /** "Landed 5:57 PM", "Scheduled", "Diverted to …". */
  status: string;
  /** Whether the row has a track to play: the flight that flew, among rows Flightradar24 keeps beside it. */
  track: boolean;
}

/** What the page script gives for each row, before it is read. */
export interface Fr24FlightPageRow {
  id: string;
  date: string;
  airports: string[][];
  aircraft: { text: string; label: string }[];
  cells: string[];
}

export interface Fr24FlightPage {
  title: string;
  header: string[];
  rows: Fr24FlightPageRow[];
}

export const fr24FlightUrl = (flightNumber: string) => `https://www.flightradar24.com/data/flights/${encodeURIComponent(flightNumber.toLowerCase())}`;

/** The rows of the page: each airport's codes are the short words in its link, each aircraft link with the hidden words naming it. */
const READ_ROWS = `JSON.stringify({
  title: document.title,
  header: [...document.querySelectorAll("thead th")].map((th) => th.textContent.trim()),
  rows: [...document.querySelectorAll("tr[data-flight-id]")].map((tr) => ({
    id: tr.getAttribute("data-flight-id"),
    date: tr.querySelector("time[datetime]")?.getAttribute("datetime") ?? "",
    airports: [...tr.querySelectorAll('a[href*="/data/airports/"]')].map((a) => [...a.querySelectorAll("span")].map((s) => s.textContent.trim()).filter((t) => /^[A-Z0-9]{3,4}$/.test(t))),
    aircraft: [...tr.querySelectorAll('a[href*="/data/aircraft/"]')].map((a) => ({ text: a.textContent.trim(), label: (a.parentElement?.querySelector("[hidden]")?.textContent ?? "").trim() })),
    cells: [...tr.querySelectorAll("td")].map((td) => td.innerText.trim()),
  })),
})`;

const STATUS_RE = /^(landed|scheduled|estimated|delayed|diverted|cancel|unknown|en route|departed)/i;

/** The page's rows, read. The aircraft links are the type, then the registration, as their hidden words say. */
export function fr24FlightRows(page: Fr24FlightPage): Fr24FlightRow[] {
  const statusAt = page.header.findIndex((h) => /^status$/i.test(h.trim()));
  return page.rows
    .filter((r) => /^\d{1,20}$/.test(r.id) && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.airports.length >= 2)
    .map((r) => {
      const labelled = (re: RegExp) => r.aircraft.find((a) => re.test(a.label))?.text ?? null;
      const type = labelled(/type/i) ?? r.aircraft[0]?.text ?? null;
      const registration = labelled(/registration/i) ?? (r.aircraft.length > 1 ? r.aircraft[1]!.text : null);
      return {
        id: r.id,
        date: r.date,
        from: r.airports[0]!,
        to: r.airports[1]!,
        typeCode: type && /^[A-Z0-9]{2,4}$/i.test(type) ? type.toUpperCase() : null,
        registration: registration || null,
        status: ((statusAt >= 0 ? r.cells[statusAt] : r.cells.find((c) => STATUS_RE.test(c))) ?? "").replace(/\s+/g, " ").trim(),
        track: r.cells.some((c) => /^play\b/i.test(c.trim())),
      };
    });
}

/** A flight's airport codes, IATA and ICAO, as the page's rows give them. */
const codesOf = (id: string | null, ref: RefIndex) => [ref.airport(id)?.iata, ref.airport(id)?.icao].filter((c): c is string => !!c);

/** The rows of a flight's day between its airports. */
const dayRows = (rows: Fr24FlightRow[], f: Flight, ref: RefIndex) => {
  const [from, to] = [codesOf(f.fromAirportId, ref), codesOf(f.toAirportId, ref)];
  return rows.filter((r) => r.date === f.scheduledDate && r.from.some((c) => from.includes(c)) && r.to.some((c) => to.includes(c)));
};

/** Whether a row's flight came back to the airport it left. */
export const turnedBackRow = (row: Fr24FlightRow) => {
  const to = divertedTo(row);
  return !!to && row.from.includes(to);
};

/**
 * The row of a flight: on its date, from and to the airports it was going between. Of several (a flight that diverted
 * or turned back keeps its timetable's row beside the one that flew), the one that flew with a track comes first. A
 * flight that turned back flew before the flight that flew again after it, so the row that turned back is the booked
 * flight's, unless `onward`: the log has that return already, and this is the flight after it.
 */
export function fr24RowOf(rows: Fr24FlightRow[], f: Flight, ref: RefIndex, opts: { onward?: boolean } = {}): Fr24FlightRow | null {
  const day = dayRows(rows, f, ref);
  const flew = day.filter((r) => flown(r) && r.track);
  return (opts.onward ? flew.find((r) => !turnedBackRow(r)) : flew.find(turnedBackRow)) ?? flew[0] ?? day.find(flown) ?? day[0] ?? null;
}

/** After the row `back`, which turned back, the row of the flight that flew again: another of its day that flew on, with a track. */
export function againRowOf(rows: Fr24FlightRow[], back: Fr24FlightRow, f: Flight, ref: RefIndex): Fr24FlightRow | null {
  if (!turnedBackRow(back)) return null;
  return dayRows(rows, f, ref).find((r) => r.id !== back.id && r.track && flown(r) && !turnedBackRow(r)) ?? null;
}

export const landed = (row: Fr24FlightRow) => /^landed\b/i.test(row.status);

/** The airport a row says the flight diverted to ("Diverted to LAX"), its own departure airport when it turned back. */
export const divertedTo = (row: Fr24FlightRow): string | null => /^diverted to\s+([A-Z0-9]{3,4})\b/i.exec(row.status)?.[1]?.toUpperCase() ?? null;

/** Whether the row's flight flew: it landed where it was going, or diverted. */
export const flown = (row: Fr24FlightRow) => landed(row) || !!divertedTo(row);

export const isBotCheck = (title: string) => /just a moment|attention required|captcha/i.test(title);

/** Read a flight number's page in the tab: its rows, or the bot check it showed. */
export async function readFr24Flights(tab: ChromeTab, flightNumber: string): Promise<Fr24FlightRow[] | { blocked: true }> {
  await tab.goto(fr24FlightUrl(flightNumber), 30_000, 6000);
  const page = JSON.parse(await tab.evaluate<string>(READ_ROWS)) as Fr24FlightPage;
  if (isBotCheck(page.title)) return { blocked: true };
  return fr24FlightRows(page);
}

export type Fr24DownloadProblem = "noChrome" | "noMenu" | "noCsv" | "none";

/**
 * Download a row's track file as a click on its download menu does, the page in the tab being the row's: into `dir`,
 * a new empty directory, under a name of Chrome's own. The name the site gave comes back beside it.
 */
export async function downloadFr24Track(tab: ChromeTab, port: number, row: Fr24FlightRow, dir: string, timeoutMs = 30_000): Promise<{ name: string; path: string } | { problem: Fr24DownloadProblem }> {
  const got = await catchDownloads(port, dir, async (next): Promise<{ name: string; path: string } | { problem: Fr24DownloadProblem }> => {
    // The id is digits (fr24FlightRows), so it goes in the selector as it is.
    if (!(await tab.click(`document.querySelector('tr[data-flight-id="${row.id}"] button[aria-haspopup="menu"]')`))) return { problem: "noMenu" };
    await new Promise((r) => setTimeout(r, 1500));
    if (!(await tab.click(`[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((e) => /\\bCSV\\b/i.test(e.textContent))`))) return { problem: "noCsv" };
    return (await next(timeoutMs)) ?? { problem: "none" };
  });
  return got ?? { problem: "noChrome" };
}
