# 20 Validation

Sanity checks on every entry (requirement D2) and consistency checks across records (requirement D1). The agent check ([22](22-agent-verification.md)) runs after these and never replaces them.

## Principles

- Checks never block saving (requirement G4). They produce findings.
- Every finding has a rule id, a severity, the records involved, a message, and an optional suggested fix.
- A suggested fix is applied only when the user accepts it. Exception: pure formatting fixes (case, dashes, whitespace) are applied to the normalised value automatically; the raw value is kept.
- The user can accept a warning (IssueAck). It stays hidden until the values that caused it change.
- The same rule code runs in the browser and in the companion CLI (shared TypeScript package).

Severity:
- **error**: almost certainly wrong (type code does not exist, arrival before departure).
- **warning**: probably wrong or worth a look (operator differs from lookup).
- **info**: incomplete or a suggestion (no seat recorded, could fill first-flight date).

## When checks run

| Trigger | Rules run |
|---------|-----------|
| Field edited | Field rules for that field (instant feedback). |
| Record saved | All field rules + identity resolution + cross-record rules touching that record. |
| Import | All rules on every row before anything is committed. |
| Reference data or airframe facts refreshed | All rules on affected records. |
| Manual "check everything" | All rules. |

## Field rules (V-)

| Id | Applies to | Check | Severity | Auto-fix |
|----|-----------|-------|----------|----------|
| V-REG-FORMAT | registration | Matches a known national prefix pattern. | warning | Add/remove dash, uppercase. |
| V-DATE-SANE | date | Not before 1903. Not in the future, unless it is a planned flight's ([10](10-domain-model.md), "A flight's status"): a flight saved or imported with its departure still to come is planned. "Still to come" is read at the departure airport (a sighting's: at its location), as an instant, or for a date alone, a date after that airport's today, never the viewer's. | error | |
| V-AIRPORT-KNOWN | from, to, location | Code resolves to one airport (IATA or ICAO, any case), among the airports, the small airfields and the user's own ([13](13-reference-data.md), "Airports"). | error | A code known now but not linked (saved before its airport was known): "Use White Waltham Airfield (EGLM)", which links every record with that code (built). A code no table has: in the web app, "Add EGLM as an airport…" opens the form for an airport of the user's own ([31](31-ui.md), "Airports of your own"; built). |
| V-AIRPORT-SAME | flight | `from` ≠ `to` (unless the user marks it as a return-to-gate or local flight). | warning | |
| V-AIRPORT-DAY | from, to, location | The code as typed was the linked airport's on the record's day (a flight's day, a sighting's date). Raised when the record is linked to the airport that has the code now but another airport had it that day ([13](13-reference-data.md), "Airport history"): a flight from Bangkok in 2005 saved as BKK and linked to Suvarnabhumi, which opened in 2006 and took the code from Don Mueang. Not for an airport linked otherwise or the user's own. | warning | "Use Don Mueang International Airport (VTBD)", on this record only: the same code on another day can be the other airport's (built). |
| V-OPERATOR-KNOWN | airline, operator | Code resolves (IATA or ICAO, case-insensitive), or the name of an airline or of an operator of the user's own. `AAl` → `AAL`. | error | Case fix. A company's name that is no airline ("Example Motors"): "Add … as an operator", which links every record with that name. Imports and saving in the app add such a name by themselves (built). |
| V-TYPE-KNOWN | typeCode | Exists in the ICAO type list. | error | Suggest from model string. |
| V-MODEL-TYPE | model, typeCode | Model matches one of the type's `modelPatterns` (e.g. `A321-271NX` → A21N). | warning | Suggest typeCode from model, or model naming fix. |
| V-MODEL-PARSE | model | Can be parsed into the standard form from any accepted style (`B777-322ER`, `777-322(ER)`, `Boeing 777-322ER`). | warning | Store the parsed standard form. |
| V-FLIGHTNO-FORMAT | flightNumber | 2–3 character airline designator + 1–4 digits + optional letter, or the aircraft's own registration (a private flight's callsign: "GABCD" or "G-ABCD" on G-ABCD). | warning | Uppercase, remove spaces. |
| V-FLIGHTNO-AIRLINE | flightNumber, airline | Designator prefix matches the airline's IATA or ICAO code. | warning | Fill airline from flight number. |
| V-SEAT-FORMAT | seat | 1–3 digits + one letter. | warning | Uppercase. |
| V-TIMES-ORDER | flight times | boarding ≤ takeoff < landing, compared as instants. | error | |
| V-TIME-OFFSET | any date-time | The UTC offset matches the airport's time zone on that date (catches a wrong zone or a missed daylight-saving change). A diverted flight's landing is checked against the airport it landed at, and its scheduled arrival, a timetable time, against the one it was going to. | error | Recompute the offset from the airport. |
| V-DAY-ROLLOVER | flight | The local date of takeoff is `scheduledDate` or the day after. The day after is fine (late departure) and is shown as info; anything else is an error. | error / info | |
| V-SCHEDULE-DATE | scheduledDate, departureScheduledAt | The scheduled departure's local date is `scheduledDate`, which is defined as that date. A day apart (a retimed flight) is a warning, more is an error: one of the two belongs to another flight. | warning / error | |
| V-TRACK-TIMES | flight, its track | The track still falls on the flight, by the same test as when it was added (`trackTimeProblem` in `packages/core/src/tracks.ts`): overlapping takeoff to landing with 3 hours' room on each side when both are known, else starting on the flight's day, give or take one. Catches a flight whose date or times were changed after its track was added. Read from the track's row (first and last position times), so no points are loaded. | error | |
| V-TRACK-ROUTE | flight, its track | The track's length fits the route (`trackRouteProblem`): a complete track is no shorter than the great circle less 30 km at each end, and no track is longer than three times the great circle and 300 km. Catches airports changed after the track was added. Only the length is kept with a track, so a route of a similar length passes. Skipped when the flight lands where it took off. | warning | |
| V-DURATION-SPEED | flight | Distance / duration between about 150 and 1,100 km/h. Catches wrong airports, wrong dates, wrong times. | warning | |
| V-DISTANCE-DIFF | flight | Entered distance within 3% of great-circle distance. | info | Use computed value. |
| V-BEFORE-FIRST-FLIGHT | flight, sighting | Record date ≥ airframe first flight date. | error | |
| V-REG-COUNTRY | registration, operator | Registration country vs operator country: for a flight, the airline that flew it when one is recorded (`operatingAirlineId`), else the one that sold it. Leasing makes this common, so only info. | info | |
| V-INCOMPLETE | any | Lists empty fields that stats or maps need (airports, date, registration). Not for an upcoming planned flight, whose aircraft is not known yet. | info | Offer auto-fill. |
| V-PRIVATE-IN-NOTES | notes | Notes look like a ticket number or booking reference. | info | Move to private field. |

## Cross-record rules (C-)

| Id | Check | Severity |
|----|-------|----------|
| C-TYPE-MISMATCH | Records linked to the same airframe have a type code different from the airframe's. (Example in [11](11-aircraft-identity.md).) | error |
| C-REG-OVERLAP | One registration has overlapping periods on two airframes. | error |
| C-OPERATOR-MISMATCH | Record's operator differs from the airframe's operator for that date. | warning |
| C-DUP-FLIGHT | Same date + flight number + `from` twice, except a flight that turned back and the flight that flew again after it, from the airport it came back to within a day ([10](10-domain-model.md), "Diversions"). | warning |
| C-DUP-SIGHTING | Same date + registration + location twice. | info (may be intentional) |
| C-DUP-TICKET | Two flights share the same ticket number and coupon (e.g. `/1` twice), except the legs of one flight number in a row (the same number, leaving within a day from where the leg before landed: a stop or a change of aircraft, sold as one segment on one coupon), and the onward flight after one that diverted or turned back, which takes its coupon ([10](10-domain-model.md), "Diversions"). | warning |
| C-FLIGHT-OVERLAP | Two of the user's flights overlap in time. | error |
| C-CODE-VARIANTS | Codes that differ only by case or whitespace across records. | warning (auto-fix) |
| C-LIVERY-NAME | Same special livery spelled differently on the same airframe (`Oneworld Livery` vs `oneworld livery`). | info |
| C-LIVERY-MISSING | A flight or sighting with no special livery on a day the aircraft's other records show it wore one: the same livery is recorded before and after it, or the last record before it has one and is less than a year old. Fix: set that livery. | warning |
| C-SAME-DAY | Sighting of an airframe at airport X on a day the user flew that airframe through X. Not a problem; shown as a link. | info |

## External rules (X-)

Not built: these need the lookup service ([13](13-reference-data.md)), which is not scheduled ([40](40-roadmap.md), "Later"). Once built, they would be skipped offline and shown as "not checked". Until then the CLI compares the lookups' answers with what the user typed when it fills a record (`touchdown spot`, [21](21-import-export.md); `touchdown airframes`, [13](13-reference-data.md), "Checks before anything is stored").

| Id | Check | Severity |
|----|-------|----------|
| X-REG-LOOKUP | Lookup for the registration disagrees with entered type, model, or operator. | warning |
| X-REG-REUSE-POSSIBLE | Lookup knows only the current holder of the registration, and that airframe's first flight is after the record date or its type differs. | warning |
| X-FLIGHT-LOOKUP | Flight lookup (if the provider supports history) disagrees on aircraft type, registration, or times. | warning |

## Auto-fill (requirement D5)

Auto-fill runs after checks and fills only empty fields. Each filled value records its source in `field_provenance`. The lookups are made by the CLI (`touchdown spot`, `touchdown airframes`); the flight lookup is not built ([13](13-reference-data.md), "Flight lookups").

| Empty field | Filled from |
|-------------|-------------|
| typeCode | Linked airframe; else model string via `modelPatterns`. |
| model | Linked airframe. |
| manufacturer, family | Type code (always derived, never typed). |
| operator (sighting) | Airframe operator period for that date (suggestion only). |
| airline | Flight number designator. |
| distanceKm | Airport coordinates. |
| durationMin | Takeoff and landing instants. |
| seatPosition | Seat letter + aircraft type's usual layout (marked as a guess). |
| firstFlightDate, MSN | Airframe lookup. |
| registration, type, times (flight) | Flight lookup by flight number + date, if a provider supports history (see 13). Suggestion only. |

## Testing the rules

Each rule ships with fixtures: at least one row that passes and one that fails. The kinds of issues listed in [01](01-existing-data.md) (type conflicts, code case variants, duplicate coupons, missing dates) are fixtures, built from made-up rows.
