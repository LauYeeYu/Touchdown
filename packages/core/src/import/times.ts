// Building date-times from a date and separate clock times (docs/21-import-export.md,
// "Building date-times from clock times").

import { list, t } from "@touchdown/i18n";
import { formatOffset, parseClock, parseDateTime, toZoned, zonedInstants, addDays } from "../time/index.ts";
import type { ImportIssue } from "./candidate.ts";

export interface ClockInputs {
  scheduledDate: string; // the row's date: the scheduled local departure date
  originTz: string | null;
  destTz: string | null;
  boarding?: string | null; // clock times, HH:MM
  takeoff?: string | null;
  landing?: string | null;
  durationMin?: number | null;
  /** The timetable's departure and arrival, clock times at each airport. */
  departureScheduled?: string | null;
  arrivalScheduled?: string | null;
  /** The airports as the row gives them, for saying which one a time waits for. */
  origin?: string | null;
  dest?: string | null;
}

export interface BuiltTimes {
  boardingAt: string | null;
  takeoffAt: string | null;
  landingAt: string | null;
  departureScheduledAt: string | null;
  arrivalScheduledAt: string | null;
  issues: ImportIssue[];
}

const clockMinutes = (s: string) => {
  const c = parseClock(s)!;
  return c.h * 60 + c.m;
};

function hhmm(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Minutes between two clock times, either way round midnight. */
function clockGap(a: string, b: string): number {
  const diff = Math.abs(clockMinutes(a) - clockMinutes(b));
  return Math.min(diff, 1440 - diff);
}

const clockAt = (ms: number, tz: string) => parseDateTime(toZoned(ms, tz))!.time.slice(0, 5);

/**
 * The first moment after `afterMs` that shows `clock` at `tz`, as a date-time there, within three days; null if none.
 * Counted from the day it is at `tz`, not where the flight left: one flown west over the date line lands on an earlier
 * date than it took off.
 */
export function firstClockAfter(afterMs: number, clock: string, tz: string): string | null {
  let day = parseDateTime(toZoned(afterMs, tz))!.date;
  for (let i = 0; i < 3; i++) {
    const t = zonedInstants(day, clock, tz).find((t) => t > afterMs);
    if (t !== undefined) return toZoned(t, tz);
    day = addDays(day, 1);
  }
  return null;
}

export function buildFlightTimes(x: ClockInputs): BuiltTimes {
  const issues: ImportIssue[] = [];
  const out: BuiltTimes = { boardingAt: null, takeoffAt: null, landingAt: null, departureScheduledAt: null, arrivalScheduledAt: null, issues };
  const clock = (v: string | null | undefined) => (v && parseClock(v) ? v : null);
  const boardingClock = clock(x.boarding);
  const takeoffClock = clock(x.takeoff);
  const landingClock = clock(x.landing);
  const departureClock = clock(x.departureScheduled);
  const arrivalClock = clock(x.arrivalScheduled);

  // A clock time needs its airport's zone to be a time: without it the time is left out, and the review says so. A
  // landing or an arrival is worked out from the takeoff or the departure, so it waits for the departure airport too.
  const atOrigin = [boardingClock, takeoffClock, landingClock, departureClock, arrivalClock].filter(Boolean).length;
  const atDest = [landingClock, arrivalClock].filter(Boolean).length;
  const lost = !x.originTz ? atOrigin : !x.destTz ? atDest : 0;
  if (lost) {
    const sides = [!x.originTz && atOrigin ? "from" : null, !x.destTz && atDest ? "to" : null].filter((s) => s !== null);
    const codes = sides.map((s) => (s === "from" ? x.origin : x.dest)?.trim().toUpperCase() ?? "");
    const field = x.originTz ? "landingAt" : "takeoffAt";
    if (codes.every(Boolean)) issues.push({ ruleId: "V-AIRPORT-KNOWN", severity: "warning", field, message: t("importer.times.unknownAirport", { count: lost, codes: list([...new Set(codes)]), airports: new Set(codes).size }) });
    else issues.push({ ruleId: "V-INCOMPLETE", severity: "warning", field, message: t("importer.times.noAirport", { count: lost, side: codes[0] ? "to" : "from" }) });
  }

  // A clock time can happen twice on the day the clocks go back (zonedInstants); the other times decide
  // which one, else the earlier is taken.
  let takeoffMs: number | null = null;
  if (takeoffClock && x.originTz) {
    let day = x.scheduledDate;
    // Takeoff clock earlier than boarding: the takeoff was after midnight.
    if (boardingClock && clockMinutes(takeoffClock) < clockMinutes(boardingClock)) day = addDays(day, 1);
    const candidates = zonedInstants(day, takeoffClock, x.originTz);
    const { durationMin, destTz } = x;
    const byLanding = candidates.length > 1 && durationMin && landingClock && destTz ? candidates.find((t) => clockGap(clockAt(t + durationMin * 60_000, destTz), landingClock) <= 2) : undefined;
    takeoffMs = byLanding ?? candidates[0] ?? null;
    if (takeoffMs !== null) out.takeoffAt = toZoned(takeoffMs, x.originTz);
  }

  let boardingMs: number | null = null;
  if (boardingClock && x.originTz) {
    const candidates = zonedInstants(x.scheduledDate, boardingClock, x.originTz);
    const t0 = takeoffMs;
    boardingMs = (t0 !== null ? candidates.filter((t) => t <= t0).pop() : undefined) ?? candidates[0] ?? null;
    out.boardingAt = boardingMs === null ? null : toZoned(boardingMs, x.originTz);
  }

  if (takeoffMs !== null && x.destTz) {
    if (x.durationMin) {
      const landingMs = takeoffMs + x.durationMin * 60_000;
      out.landingAt = toZoned(landingMs, x.destTz);
      if (landingClock) {
        const got = parseDateTime(out.landingAt)!.time.slice(0, 5);
        if (clockGap(got, landingClock) > 2) {
          // Work back from the landing clock time to say which value is likely wrong.
          const destOffset = parseDateTime(out.landingAt)!.offsetMin;
          const originOffset = parseDateTime(out.takeoffAt!)!.offsetMin;
          const impliedTakeoff = hhmm(clockMinutes(landingClock) - x.durationMin - destOffset + originOffset);
          const twelve = Math.abs(clockMinutes(impliedTakeoff) - clockMinutes(takeoffClock!)) === 720;
          const values = { takeoff: takeoffClock!, duration: hhmm(x.durationMin), landed: got, offset: formatOffset(destOffset), landing: landingClock, implied: impliedTakeoff };
          issues.push({
            ruleId: "I-SOURCE-DIFF",
            severity: "warning",
            field: "landingAt",
            message: twelve ? t("importer.times.landingTwelve", values) : t("importer.times.landing", values),
          });
        }
      }
    } else if (landingClock) {
      // No duration: the landing is the first time after takeoff with this clock time.
      out.landingAt = firstClockAfter(takeoffMs, landingClock, x.destTz);
    }
  }
  // The timetable: the departure on the row's date, the arrival the first such clock time after it (else after the
  // takeoff), as a landing is without a duration.
  let departureMs: number | null = null;
  if (departureClock && x.originTz) {
    departureMs = zonedInstants(x.scheduledDate, departureClock, x.originTz)[0] ?? null;
    if (departureMs !== null) out.departureScheduledAt = toZoned(departureMs, x.originTz);
  }
  const arrivalAfter = departureMs ?? takeoffMs;
  if (arrivalClock && arrivalAfter !== null && x.destTz) out.arrivalScheduledAt = firstClockAfter(arrivalAfter, arrivalClock, x.destTz);
  if (boardingMs !== null && takeoffMs !== null && boardingMs > takeoffMs) {
    issues.push({ ruleId: "V-TIMES-ORDER", severity: "error", field: "boardingAt", message: t("importer.times.boarding", { boarding: boardingClock!, takeoff: takeoffClock! }) });
  }
  return out;
}
