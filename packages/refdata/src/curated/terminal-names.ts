// Terminals the airport maps leave unnamed (scripts/airport-maps.ts, docs/13, "Airport maps"): OpenStreetMap's short
// name for them is a set of initials a traveller would not know the building by. The building is still drawn. Keyed
// by the airport's id, each with the names left out and the reason beside them.

export const unnamedTerminals: Record<string, string[]> = {
  // Seattle–Tacoma: the International Arrivals Facility.
  ap_ksea: ["IAF"],
};
