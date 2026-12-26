// An airport's layout as words: its runways and terminals, which its page lists under the map of it and `touchdown
// airport` prints (docs/31, "Airports"; docs/34), from OurAirports' runways and OpenStreetMap's terminals (docs/13).

import { t } from "@touchdown/i18n";
import { haversineKm } from "../geo/index.ts";
import type { RefIndex } from "../ref/index.ts";
import type { AirportMapPart, Runway } from "../ref/types.ts";
import type { Settings } from "../schema/tables.ts";
import { nf } from "./format.ts";

/** The farthest a runway's middle lies from its airport, as the runways' table keeps them (docs/13, "Runways"). */
const RUNWAY_REACH_KM = 10;
/** Metres in a foot: OurAirports gives runways' widths in feet. */
const FOOT_M = 0.3048;

/**
 * The runways of an airport where it is now: those within reach of its position and nearer it than any earlier site,
 * whose runways the table keeps under the same id (Kai Tak's under Hong Kong's).
 */
export function runwaysHere<R extends Runway>(ref: RefIndex, airportId: string, all: readonly R[]): R[] {
  const now = ref.airport(airportId);
  if (!now) return [];
  const earlier = ref.earlierSites(airportId).flatMap((h) => {
    const site = ref.airportOn(airportId, h.until);
    return site && haversineKm(site, now) >= 0.5 ? [site] : [];
  });
  return all.filter((r) => {
    if (r.airportId !== airportId) return false;
    const mid = { lat: (r.leLat + r.heLat) / 2, lon: (r.leLon + r.heLon) / 2 };
    const km = haversineKm(mid, now);
    return km <= RUNWAY_REACH_KM && earlier.every((site) => haversineKm(mid, site) > km);
  });
}

export interface LayoutRunway {
  /** Its two ends' designators, "16L/34R". */
  name: string;
  /** Between its ends' positions, to the nearest 10 m. */
  lengthM: number;
  widthM: number | null;
  /** In metres, or in feet for a user who counts in miles. */
  length: string;
  width: string | null;
}

/** A terminal's name as the boards give it: a bare number or letter as "T4", else its own short name. */
export const terminalName = (ref: string) => (/^\d+[A-Za-z]?$|^[A-Z]$/.test(ref) ? t("maps.globe.terminal", { ref }) : ref);

const byName = new Intl.Collator("en", { numeric: true }).compare;

/**
 * An airport's runways (`runwaysHere`), with their lengths and widths in the user's unit, and the names of its
 * passenger buildings, each once, as terminals, satellites and piers (OpenStreetMap's, told apart by the words of their
 * names, docs/13, "Airport maps"), each in order of name.
 */
export function airportLayout(ref: RefIndex, airportId: string, runways: readonly Runway[], parts: readonly Pick<AirportMapPart, "airportId" | "kind" | "ref">[], unit: Settings["distanceUnit"] = "km") {
  const measure = (m: number) => (unit === "km" ? t("format.measure.m", { n: nf.format(m) }) : t("format.measure.ft", { n: nf.format(Math.round(m / FOOT_M / 10) * 10) }));
  const list: LayoutRunway[] = runwaysHere(ref, airportId, runways).map((r) => {
    const lengthM = Math.round((haversineKm({ lat: r.leLat, lon: r.leLon }, { lat: r.heLat, lon: r.heLon }) * 1000) / 10) * 10;
    const widthM = r.widthFt ? Math.round(r.widthFt * FOOT_M) : null;
    const width = r.widthFt ? (unit === "km" ? t("format.measure.m", { n: nf.format(widthM!) }) : t("format.measure.ft", { n: nf.format(r.widthFt) })) : null;
    return { name: [r.leIdent, r.heIdent].filter(Boolean).join("/") || "—", lengthM, widthM, length: measure(lengthM), width };
  });
  const names = (kind: AirportMapPart["kind"]) => [...new Set(parts.filter((p) => p.airportId === airportId && p.kind === kind && p.ref).map((p) => terminalName(p.ref!)))].sort(byName);
  return { runways: list.sort((a, b) => byName(a.name, b.name)), terminals: names("terminal"), satellites: names("satellite"), piers: names("pier") };
}
