// A terminal's name on the airport maps (scripts/airport-maps.ts, docs/13, "Airport maps"): the short one the boards
// give, which the globe writes across the building, "T" before a bare number ("T5").

/** A code for a building, as boards write one: a capital and a number of one or two digits, maybe a letter after. */
const CODE = /(?<![A-Za-z0-9])([A-Z]\d{1,2}[A-Z]?)(?![A-Za-z0-9])/;
/** An English name that ends in the terminal's number: "Terminal 2", "Xiamen Airport terminal 3". */
const NUMBERED = /\bterminal\s*(\d{1,2}[A-Za-z]?)$/i;
/**
 * A building's number, not a terminal's, as some airports tag their buildings' refs ("192"): terminals are numbered in
 * single figures, JFK's up to 8, and a list ("222;223") is several buildings' numbers.
 */
const BUILDING = /;|^\d{2,}$/;

/**
 * A terminal's name from its OpenStreetMap tags: its ref, short name or local name, as tagged, unless that is a
 * building's number (`BUILDING`); else the code its name holds ("T3" in "厦门机场T3航站楼", "S1" in "S1卫星厅"); else
 * the number its English name ends in ("Terminal 2" gives "2", shown as T2), so a name in another script still has a
 * short one; else its name. Null when it has none, or when the name is one `unnamed` leaves out, a set of initials a
 * traveller would not know the building by.
 */
export function terminalLabel(tags: Record<string, string | undefined>, unnamed: readonly string[] = []): string | null {
  const tagged = [tags.ref, tags.short_name, tags.loc_name].map((v) => v?.trim()).find((v) => v && !BUILDING.test(v));
  const name = tags.name?.trim();
  const english = tags["name:en"]?.trim();
  const label = tagged || (name && CODE.exec(name)?.[1]) || NUMBERED.exec(english ?? "")?.[1] || NUMBERED.exec(name ?? "")?.[1] || name || null;
  return label && !unnamed.includes(label) ? label : null;
}

/** The words for a satellite in the names airports give one: a building of gates out on the apron, reached from a terminal. */
const SATELLITE = /satellite|satélite|satellit|卫星厅|衛星廳|サテライト/i;
/**
 * The words for a pier or a concourse: a building of gates that runs out from a terminal, or stands apart from it as
 * a concourse does at Atlanta. "Flugsteig" is German's word for both.
 */
const PIER = /\bpier\b|\bconcourse\b|flugsteig|jetée|muelle|espig[oó]n|指廊|\bfinger\b/i;

/**
 * What an `aeroway=terminal` building is: OpenStreetMap tags every passenger building so, and only the words its names
 * use tell a satellite ("S1卫星厅", "Satellite 1") or a pier ("Pier B", "Concourse A", "Terminal 1 Flugsteig A") from a
 * terminal. A satellite's word comes first: "Concourse E - Satellite" is a satellite.
 */
export function buildingKind(tags: Record<string, string | undefined>): "terminal" | "satellite" | "pier" {
  const names = Object.entries(tags)
    .filter(([k]) => k === "name" || k.startsWith("name:") || k === "ref" || k === "short_name" || k === "loc_name" || k === "official_name" || k === "alt_name")
    .map(([, v]) => v ?? "")
    .join(" | ");
  return SATELLITE.test(names) ? "satellite" : PIER.test(names) ? "pier" : "terminal";
}
