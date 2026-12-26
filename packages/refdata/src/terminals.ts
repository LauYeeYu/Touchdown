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

