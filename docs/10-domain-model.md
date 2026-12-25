# 10 Domain Model and Schema

The data schema: every table, column, and type. This is the lowest layer; every other doc builds on it.

The schema is defined once, in code (`packages/core/src/schema`), and is the single source of truth. From it the build generates TypeScript types, runtime validators, JSON Schemas (for JSON table files and the agent check), SQL table definitions for SQLite, Postgres, and Cloudflare D1, and CSV column lists. No backend stores anything the schema does not define. How backends store and sync these tables is in [12](12-storage-and-sync.md).

## Rules

- **Flat tables.** Every column holds one scalar value. Lists and nested data are child tables. The only exception is `record_history.row`, a full row snapshot kept for undo, which is validated against the schema version it was written with.
- **Everything optional.** Every column is optional except system columns and the parent reference of child tables. A record can be saved with any subset of fields (requirement G4). A missing field creates an "incomplete" notice, never a save error. Each statistic reports how many records it left out (see [24](24-statistics.md)).
- **Raw and normalised.** Where the typed input matters (registration, codes, model), a `…Raw` column keeps the value as entered and the plain column holds the normalised value. Automatic fixes change only the normalised value and record where it came from in `field_provenance`.
- **Date-times.** Every precise time is a full ISO 8601 date-time with the UTC offset in effect at that place and moment, e.g. `2025-03-15T00:12+01:00`. There are no time-only columns, so a takeoff after midnight can never be filed under the previous day (requirement G8). The wall-clock part is the local time at the airport; the offset makes it an exact instant. The offset is computed from the airport's IANA time zone when the value is entered.
- **Dates.** Values that are calendar dates by nature, or where only the day is known, are `YYYY-MM-DD` (`scheduledDate`, `firstFlightDate`, `seenOn`).
- **IDs.** ULIDs, generated on the device.
- **Units.** Distances in kilometres, altitudes in feet, speeds in knots. Display units are a setting.
- **Names.** Logical names are camelCase (TypeScript, JSON keys). SQL column names are the snake_case form, generated (`takeoffAt` → `takeoff_at`).

## Logical types

| Type | Meaning | JSON tables | SQLite / D1 | Postgres |
|------|---------|-------------|-------------|----------|
| `id` | ULID | string | `TEXT PRIMARY KEY` | `text primary key` |
| `text` | string | string | `TEXT` | `text` |
| `integer` | whole number | number | `INTEGER` | `bigint` |
| `real` | decimal number | number | `REAL` | `double precision` |
| `boolean` | true/false | `true`/`false` | `INTEGER` 0/1 with `CHECK` | `boolean` |
| `date` | `YYYY-MM-DD` | string | `TEXT` with format `CHECK` | `date` |
| `datetime` | ISO 8601 with offset | string | `TEXT` + generated `<col>_utc INTEGER` (epoch seconds, indexed) | `text` + generated `<col>_utc timestamptz` (indexed). Never `timestamptz` alone: it drops the local offset. |
| `enum` | one of a fixed list | string | `TEXT` with `CHECK (… IN …)` | `text` with `CHECK` (no native enum types, so migrations stay simple) |
| `ref` | id of a row in another table | string | `TEXT` + foreign key | `text` + foreign key |
| `json` | row snapshot (only `record_history.row`) | object | `TEXT` | `jsonb` |

## System columns

Every user table has these, in addition to its own columns:

| Column | Type | Notes |
|--------|------|-------|
| `id` | id | |
| `rev` | integer | +1 on every change. |
| `updatedAt` | datetime | UTC (`Z`). |
| `updatedBy` | text | Device id. |
| `basedOn` | text | The version (its `updatedAt`, `updatedBy` and `rev`) of another device's row this one was edited from, kept through later edits on the same device; null for a row only this device has edited. Sync uses it for rows last written before `versionVector` existed. |
| `versionVector` | text | For each device, how many of its edits this version includes: `dev_a=3,cli_b=1`, devices in order. Every new version counts one more for the device that makes it, on top of the versions it was made from. A version whose vector includes every count of another's was made on top of it; otherwise the two were made side by side and sync merges them ([12](12-storage-and-sync.md), "Sync algorithm"). No clock is involved. |
| `deleted` | boolean | Tombstone. Kept so deletes sync. |

Reference tables and `track_points` do not have them (reference data is replaced as a whole; track points are replaced with their track).

## Tables

```
Reference (shipped with the app, read-only)
  families ─< aircraft_types ─< model_patterns
  operators   airports   registration_prefixes

User data
  flights ─────────┐                 ┌─< registration_periods
                   ├──> airframes ───┤
  sightings ───────┘                 └─< operator_periods
  sightings ─< sighting_tags, sighting_phases
  flights / sightings ─< photo_links, photos (25)
  flights ─< tracks ─< track_points
  flights ─ flight_private                       (private/)
  any user row ─< field_provenance, external_ids, record_history, sync_conflicts   (the last two: private/)
  import_batches        issue_acks ─< issue_ack_records
  settings, family_overrides, saved_views ─< saved_view_filters, stamps_seen
  airport_overrides, operator_overrides, aircraft_type_overrides
```

`flights` and `sightings` never point at a registration directly. They store the registration as entered, and the identity resolver ([11](11-aircraft-identity.md)) sets `airframeId`.

### Reference tables

Built by `packages/refdata` from the sources in [13](13-reference-data.md), versioned, and shipped with the app. A user's additions and corrections live in the `*_overrides` user tables, which have the same columns plus the system columns. The app reads the reference table with the overrides applied on top.

**families**

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `id` | text | `A320` | Primary key. |
| `name` | text | `Airbus A320 family` | |
| `manufacturer` | text | `Airbus` | |

**aircraft_types**

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `designator` | text | `A21N` | ICAO type designator. Primary key. |
| `manufacturer` | text | `Airbus` | |
| `name` | text | `A321neo` | |
| `familyId` | ref families | `A320` | Default grouping keeps E170 and E175 as separate families. Users can override it (`family_overrides`). |
| `engineType` | enum | `jet` | `jet`, `turboprop`, `piston`, `electric`, `other` |
| `engineCount` | integer | `2` | |
| `wtc` | enum | `M` | Wake turbulence category: `L`, `M`, `H`, `J` |
| `kind` | enum | `landplane` | ICAO's aircraft description: `landplane`, `seaplane`, `amphibian`, `helicopter`, `gyroplane`, `tiltrotor` |

**model_patterns**

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `designator` | ref aircraft_types | `A21N` | |
| `pattern` | text | `^A321-2\d\dNX?$` | Regex matching manufacturer model designations (standard form) of this type. Used by V-MODEL-TYPE. |
| `example` | text | `A321-271NX` | |

**operators**

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `id` | text | `op_dal` | Primary key. |
| `icao` | text | `DAL` | |
| `iata` | text | `DL` | IATA codes are reused over time; `validFrom`/`validTo` disambiguate. On a date, an operator whose dates cover it wins over one without dates; without a date, the one still operating wins. A few codes are held by two airlines at once in different regions (`sharedIataCodes` in `packages/refdata/src/curated/fixes.ts`, such as RV for Air Canada Rouge and Caspian Airlines): among the operators valid on the date, the one from a country of the record's airports wins. |
| `name` | text | `Delta Air Lines` | |
| `callsign` | text | `DELTA` | |
| `country` | text | `US` | ISO 3166-1 alpha-2. |
| `kind` | enum | `airline` | `airline`, `cargo`, `charter`, `business`, `private`, `government`, `military`, `manufacturer`, `lessor`, `other`. "Private Owner" maps to a generic `private` operator. |
| `validFrom`, `validTo` | date | | |

**airports**, and **airfields** with the same columns (small airfields with an ICAO code, loaded only when a record needs one: [13](13-reference-data.md), "Airports")

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `id` | text | `ap_egll` | Primary key. |
| `icao` | text | `EGLL` | Some small fields have none. |
| `iata` | text | `LHR` | |
| `name` | text | `London Heathrow` | |
| `city` | text | `London` | |
| `country` | text | `GB` | |
| `lat`, `lon` | real | `51.4706`, `-0.4619` | Needed for distance and maps. |
| `elevationFt` | integer | `83` | |
| `tz` | text | `Europe/London` | IANA time zone. Needed for every date-time at this airport. |

**airport_history**: airports as they were until a day ([13](13-reference-data.md), "Airport history"): the earlier sites of airports whose code moved to a new airport, the codes airports had before their code moved to another, and closed airports in no other table. A record keeps its airport's id, and is shown where the airport was on its day, with its codes then: a flight by its flight day, through `RefIndex.airportOn` and `flightAirport`. A code is read as it was on a record's day (`RefIndex.airportByCode`).

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `airportId` | ref airports | `ap_vhhh` | The airport as the tables have it now, or a closed airport's own id (`ap_eddt`) when `closed`. |
| `until` | date | `1998-07-05` | The last day (local) as this row has it. A day on or before it is this row's. |
| `icao`, `iata`, `name`, `city`, `country`, `lat`, `lon`, `elevationFt`, `tz` | | `Kai Tak Airport`, `22.31788`, `114.20211` | As the airport was until then: at an earlier site, or under an earlier code (`ap_vtbd`, `BKK`). |
| `wikidata` | text | `Q673202` | The old airport's item, for its names in other languages. |
| `ourairports` | text | `HK-0099` | The old airport's ident at OurAirports, a closed airport there, for its runways. |
| `closed` | boolean | `false` | A closed airport in no other table: this, its last row, stands for it after its last day too. |

**registration_prefixes**

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `prefix` | text | `N`, `B-`, `JA`, `D-` | Primary key. |
| `country` | text | `US` | Some prefixes split by sub-range (`B-` mainland China / Taiwan, `B-H` Hong Kong, `B-M` Macau). |
| `pattern` | text | `^N[1-9][0-9A-Z]{0,4}$` | For format checks and for adding/removing the dash. |

### flights

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `scheduledDate` | date | `2025-03-14` | Scheduled local departure date, as on the ticket. With the flight number it identifies the flight. A label, not a precise time: the actual takeoff can be on the next day. |
| `flightNumber` | text | `XY123` | Marketing flight number. |
| `airlineId` | ref operators | | Marketing carrier. |
| `airlineRaw` | text | `XY` | IATA or ICAO code as entered. |
| `operatingAirlineId` | ref operators | | For codeshares and regional flights. |
| `fromAirportId`, `toAirportId` | ref airports | | |
| `fromRaw`, `toRaw` | text | `LHR`, `KJFK` | Codes as entered (IATA or ICAO). |
| `divertedToAirportId` | ref airports | | Where the flight landed when it did not land at `toAirportId`. The departure airport itself for a flight that turned back. Below, "Diversions". |
| `boardingAt` | datetime | `2025-03-14T23:20+01:00` | |
| `departureScheduledAt` | datetime | `2025-03-14T23:45+01:00` | Gate departure, scheduled: the ticket's time, which a planned flight has before it flies. |
| `takeoffAt` | datetime | `2025-03-15T00:12+01:00` | Wheels off. What Flightradar24 calls departure time. |
| `landingAt` | datetime | `2025-03-15T03:05+00:00` | Wheels on, local time at the landing airport. |
| `arrivalScheduledAt` | datetime | | Gate arrival, scheduled. |
| `departureTerminal`, `departureGate` | text | `1`, `A12` | |
| `seat` | text | `14A` | |
| `seatPosition` | enum | `window` | `window`, `middle`, `aisle`. When empty, a guess from the seat letter is shown as derived. |
| `cabinClass` | enum | `economy` | `economy`, `premium_economy`, `business`, `first`, `private` |
| `bookingClass` | text | `T` | One or two letters (`XN` at United). |
| `fareBrand` | text | `Basic` | |
| `reason` | enum | `leisure` | `leisure`, `business`, `crew`, `other` (same set as FR24). |
| `ticketNumber` | text | | **Private.** Input only: writing the flight moves it into `flight_private`, and it stays empty here ([32](32-modes-and-sharing.md), "Private data"). |
| `bookingRef` | text | | **Private.** PNR. Input only, as `ticketNumber`. |
| `registration`, `registrationRaw` | text | `D-ABCD`, `dabcd` | Normalised and as entered. |
| `typeCode`, `typeCodeRaw` | text | `A359` | |
| `model`, `modelRaw` | text | `A350-941`, `A350941` | Standard form (manufacturer designation) and as entered (any style; requirement D4). |
| `airframeId` | ref airframes | | Set by the identity resolver. |
| `livery` | text | | Regular livery variant (not special). |
| `specialLivery` | text | `Anniversary Livery` | Special livery or sticker. |
| `picture` | text | | Decided. The `file` of the photo shown for the flight in place of its aircraft's, one of its aircraft's photos from any of its records, such as one in the special livery it flew in ([25](25-photos.md), "The aircraft's photo"). Empty: its own first photo, else its aircraft's. |
| `distanceKmOverride` | real | | Empty = use the derived great-circle distance. |
| `durationMinOverride` | integer | | Empty = use landing − takeoff. |
| `notes` | text | | Free text for the user, including URLs. |
| `planned` | boolean | `true` | Decided. Added before it was flown, and not confirmed since ([31](31-ui.md), "Planned flights"). Set when the flight is saved or imported with its departure still to come, cleared when the user confirms it. Empty for a flown flight. |
| `remindAt` | datetime | `2026-12-16T09:40Z` | Decided. A planned flight's next reminder, in UTC, when the user put the reminder to confirm it off ("Remind me later"). Empty: remind as soon as the flight's time has passed. Never on a share link, like the import bookkeeping below. |
| `sourceKind` | enum | `fr24_csv` | `manual`, `fr24_csv`, `sheet`, `csv`, `api` |
| `sourceBatchId` | ref import_batches | | |
| `sourceRow` | integer | | Row number in the source file. |

**flight_private**: a flight's private data, kept in the `private/` folder apart from the tables a share link reads ([32](32-modes-and-sharing.md), "Private data"). One row per flight, its id the flight's id. `flightId` (ref flights), `ticketNumber` (text; 13 digits + `/coupon`), `bookingRef` (text; PNR). Both private.

Derived, not stored: manufacturer and family (from type), route, distance (unless overridden: the distance flown along the recorded track when its positions are here, else the great circle; [23](23-tracks-and-maps.md), "Distance"), duration (unless overridden), and the **flight day** (local date of `takeoffAt`, else `scheduledDate`; used for stats, calendars, and ordering).

**A flight's status** (Decided, derived, not stored). Worked out against the clock wherever the flight is shown, so a planned flight changes status on its own when its time passes, on every device and on a share link, without anything being written:

| Status | When | Counted in statistics |
|---|---|---|
| Upcoming | `planned`, and its time has not passed | No |
| Due | `planned`, and its time has passed: flown, as far as the app knows, but not confirmed by the user | Yes |
| Flown | Not `planned` | Yes |

- **Still to come**, when a flight is saved: its departure (`departureScheduledAt`, else `takeoffAt`) is after now. With only a date, the date is after today at the departure airport. A flight with a date of today and no time is taken as flown, as before.
- **Its time has passed**: after its arrival (`arrivalScheduledAt`, else `landingAt`). Without one, after its departure and the time the flight should take (the great circle at 800 km/h and 30 minutes, or an hour when the arrival airport is not known). With only a date, at the end of that date at the departure airport, or, when the airport's time zone is not known, at the end of that date at UTC−12, the last place where it ends.
- **Time zones.** Every comparison is between instants (UTC). A stored date-time carries its offset, so it is one instant wherever it is read. A date alone is read in the departure airport's time zone, never the viewer's: a flight from Tokyo on 24 November is still to come in London on the evening of the 23rd only until midnight in Tokyo.

**Diversions** (Decided, built). A flight that landed somewhere other than where it was going diverted: `toAirportId` stays the airport it was going to, and `divertedToAirportId` is the one it landed at. Its landing is at that airport's time and checked against it ([20](20-validation.md), V-TIME-OFFSET). Distance, maps, the airports a flight touched and the stamps use where it landed.

A flight that took off and came back to the airport it left (an air turnback, `divertedToAirportId` equal to `fromAirportId`) turned back (core `turnedBack`). It is a flight: it took off and landed, on an aircraft, with time in the air, so it counts as one wherever flights are counted, and it earns Back to square one, not Plan B, which is for a diversion to another airport ([24](24-statistics.md), "Stamps"). It has no great circle: its distance is the one flown along its recorded track, else unknown (not 0), and it is left out of the route extension ([24](24-statistics.md)).

A flight's route is the one it was booked for, from `fromAirportId` to `toAirportId`, wherever it landed (core `routeKey`). The flight that later took the user where they were going, the onward flight, is a record of its own. It keeps the booking of the flight before it from the airport that flight landed at (core `onwardBooking`: the airline, flight number, airports, timetable, cabin, fare, reason, ticket number and booking reference of `BOOKING_FIELDS`, the timetable's departure left out after a diversion, as it is a time at another airport), with its own aircraft, times, seat and track, so its delay is measured against the timetable the user booked. A flight completes one that diverted or turned back when it is the user's next flight after it, leaves from where that flight landed and goes where it was going (core `completingFlights`). The next flight is the first known to leave after it, or one of that day whose order with it is not known because neither has a time. An onward flight that diverts in its turn is completed the same way, and the flight after it completes both. The pair is never stored: it is worked out again from the flights each time the log is read, so an edit or a deletion of either changes it, and Routes count the pair once, on the first flight's route ([24](24-statistics.md)). A planned connection is two routes, as its two flights each reach the airport they were going to. A flight rebooked to the destination from elsewhere is a route of its own.

The flight page of a flight that diverted or turned back has "Add onward flight" until the log has its onward flight, a form filled in with the onward booking, and each flight of a pair names the other ([31](31-ui.md)). `edit REF --again F=V` writes the same flight to the inbox, and `edit --fr24` adds it when Flightradar24 shows a flight that turned back flew again that day ([34](34-command-line.md)). A return to the gate before takeoff is not a flight: the record keeps its later times if it left after all, and a flight that was cancelled is deleted, as any flight that did not happen.

### sightings

One sighting = one aircraft seen at one place on one day. Several photos of it in that session are one sighting.

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `seenOn` | date | `2025-06-21` | Local date. Always set when the day is known. |
| `seenAt` | datetime | `2025-06-21T14:05-04:00` | Set when the time is known. Its local date must equal `seenOn`. |
| `airportId` | ref airports | | |
| `airportRaw` | text | `KAAA` | |
| `spotName` | text | | Spotting location name. |
| `lat`, `lon` | real | | Spotting position, if recorded. |
| `registration`, `registrationRaw` | text | `N123AB` | |
| `operatorId` | ref operators | | Operator as seen. |
| `operatorRaw` | text | `XYZ` | |
| `typeCode`, `typeCodeRaw` | text | `B77W` | |
| `model`, `modelRaw` | text | `777-322(ER)` | |
| `airframeId` | ref airframes | | Set by the identity resolver. |
| `phase` | enum | `approaching` | `approaching`, `landing`, `taking_off`, `taxiing`, `parked`, `towing`, `overflight`, `other`. A status as it arrives (an import row, a spotting line, an edit); writing the record moves it into `sighting_phases`, so it is null in the log. |
| `livery` | text | `Blue Tail` | Regular livery variant (not special). |
| `specialLivery` | text | `Sports Team Livery` | Special livery or sticker. |
| `photoCount` | integer | | |
| `notes` | text | | |
| `sourceKind`, `sourceBatchId`, `sourceRow` | | | As in flights. |

**sighting_tags**: `sightingId` (ref sightings), `tag` (text; suggested values `partial_body`, `too_far`, `night`, `backlit`, `blurry`).

**sighting_phases**: every status a sighting was seen in, all equal (an aircraft seen landing, then taxiing, is one sighting with both). `sightingId` (ref sightings), `phase` (enum, as `sightings.phase`). Shown and counted in the fixed order of the enum, never by which came first; statistics count a sighting once under each of its statuses. Decided, built.

**photo_links**: `ownerTable` (enum `flights`, `sightings`), `ownerId` (id), `url` (text; e.g. a Google Photos share link), `label` (text). A link to a photo kept elsewhere.
**photos**: the user's own photos, kept in the storage's `photos/` ([25](25-photos.md), "In the log"). `ownerTable` (enum `flights`, `sightings`), `ownerId` (id), `file` (text: the start of a hash of the export, naming its three files), `width`, `height` (integer: the export, upright), `bytes` (integer: its files together), `takenAt` (datetime), `source` (text: the export's file name), `preview` (text: a blurred copy of a few hundred bytes, as a data URL), `position` (integer: the order on its record, the first being its picture). Removed with its record.

**photos** (Proposed, [25](25-photos.md), "In the log"): copies of the user's own photos, kept in the storage's `photos/` directory. `ownerTable` (enum `flights`, `sightings`), `ownerId` (id), `file` (text), `width`, `height`, `bytes` (integer), `takenAt` (datetime), `preview` (text; a blurred preview as a data URL), `position` (integer).

### airframes

The physical aircraft. Facts come from shared lookups and can be refreshed; user corrections are recorded in `field_provenance` with source `user` and win over lookups.

| Column | Type | Example | Notes |
|--------|------|---------|-------|
| `identityKey` | text | `msn:airbus-a320:10741`, `msn:boeing:28470` or `prov:N123AB:2025-03-14` | Unique. See [11](11-aircraft-identity.md). |
| `provisional` | boolean | | `true` until the MSN is known. |
| `manufacturer` | text | `Airbus` | |
| `msn` | text | `10741` | Manufacturer serial number. |
| `lineNumber` | text | | |
| `typeCode` | text | `A21N` | |
| `model` | text | `A321-271NX` | |
| `firstFlightDate` | date | | |
| `deliveryDate` | date | | |
| `status` | enum | `active` | `active`, `stored`, `retired`, `written_off`, `unknown` |
| `factsProvider` | text | `opensky-2025-08` | |
| `factsFetchedAt` | datetime | | |
| `notes` | text | | |
| `picture` | text | | Decided. The `file` of the photo chosen as the aircraft's picture, shown on its page and for its flights and sightings without their own ([25](25-photos.md), "The aircraft's photo"). Empty, or a photo no longer of its records: its newest. |

**registration_periods**: `airframeId` (ref), `registration` (text, normalised), `validFrom` (date), `validTo` (date; empty = current), `icaoHex` (text; changes with the registration, so it lives here), `source` (text).

**operator_periods**: `airframeId` (ref), `operatorId` (ref operators), `validFrom`, `validTo` (date), `source` (text).

### tracks

| Column | Type | Notes |
|--------|------|-------|
| `flightId` | ref flights | One recorded track per flight; great circles are computed, not stored. |
| `provider` | enum | `fr24_csv`, `fr24_kml`, `adsblol`, `aeroapi`, `gpx`, `other` |
| `coverage` | enum | `complete`, `partial` |
| `pointCount` | integer | |
| `firstPointAt`, `lastPointAt` | datetime | UTC. |
| `distanceKm` | real | Along the track. |
| `attribution` | text | E.g. `Track data: adsb.lol (ODbL)`. |
| `importedAt` | datetime | |

**track_points** (no system columns; replaced together with the track): `trackId` (ref), `seq` (integer), `t` (integer, Unix seconds UTC), `lat`, `lon` (real), `altitudeFt` (integer), `groundSpeedKt` (integer), `headingDeg` (integer). Simplified to at most 2,000 points per track ([23](23-tracks-and-maps.md)).

### Provenance and external ids

**field_provenance**: where a value came from. `ownerTable` (text), `ownerId` (id), `field` (text), `source` (enum `user`, `import`, `lookup`, `agent`, `derived`), `detail` (text; provider or agent name, e.g. `adsbdb`, `claude`), `recordedAt` (datetime). A `user` row on an airframe field is a user override.

**external_ids**: ids and markers from other systems. `ownerTable`, `ownerId`, `system` (text, e.g. `fr24`), `key` (text, e.g. `flightId`, `depId`, `exportedAt`), `value` (text).

### History, imports, accepted warnings

**record_history**: previous versions of rows, for undo and conflict review. `tableName` (text), `recordId` (id), `recordRev` (integer; the version of the row that was replaced, named so it does not clash with the system column `rev`), `row` (json), `changedAt` (datetime), `batchId` (ref import_batches, optional), `reason` (enum `edit`, `import`, `sync_conflict`, `migration`). A user's own edits write a row with reason `edit`; undoing an import uses this to leave records edited since alone.

**sync_conflicts**: one field changed on two devices before either saw the other's change ([12](12-storage-and-sync.md), "Sync algorithm"). Sync keeps one value, the later version's, and lists the other here until the user chooses on the Issues page. `tableName` (text), `recordId` (text: the row's key, an id or a fixed key such as `settings`), `field` (text: a column, or `deleted` for an entry deleted on one device and changed on the other), `keptValue` and `otherValue` (text: the values as JSON, `"12A"`, `null`), `keptBy`, `otherBy` (text: device ids), `keptAt`, `otherAt` (datetime: when each version was made), `detectedAt` (datetime), `resolvedAt` (datetime, null while open), `resolution` (enum `kept`, `other`). Both devices may find the same conflict; its id is made from the two versions, so it is listed once.

**import_batches**: `createdAt` (datetime), `sourceKind` (enum), `fileName` (text), `fileHash` (text), `mappingPreset` (text), `rowsRead`, `rowsAccepted`, `rowsEdited`, `rowsRejected` (integer), `agentChecker` (enum `claude`, `codex`, `none`), `status` (enum `committed`, `undone`). The original source file is kept next to the data as an attachment ([12](12-storage-and-sync.md)).

**issue_acks**: a warning the user accepted ([20](20-validation.md)). `ruleId` (text), `fingerprint` (text; hash of the values that triggered it; if they change, the warning returns), `note` (text).
**issue_ack_records**: `ackId` (ref issue_acks), `tableName` (text), `recordId` (id).

### Settings

**settings** (one row, `id = "settings"`):

| Column | Type | Notes |
|--------|------|-------|
| `distanceUnit` | enum | `km`, `mi`, `nm` |
| `theme` | enum | `system` (follow the device), `light`, `dark` |
| `codeDisplay` | enum | `iata`, `icao`, `both` |
| `modelNaming` | enum | `standard` (`Boeing 777-322(ER)`) or `compact` (`B777-322ER`). Display only (D4). |
| `language` | text | The interface's language, a BCP 47 tag (`en-GB`), for every device ([31](31-ui.md), "Language"). Empty: each browser's own languages. Text, so a language added later is not a schema change. |
| `dateFormat` | text | How dates are written: another regional way of the language (`en-US`) or `iso`. Empty: the language's own way. |
| `homeAirportId` | ref airports | Used for defaults. |
| `dataMode` | enum | `standard`, `private`, `local` ([32](32-modes-and-sharing.md)). |
| `storageBackend` | enum | `json_tables`, `sqlite_file` (later: `sqlite_local`, `postgres`, `d1`) |
| `storageAdapter` | enum | `gdrive`, `localfs`, `manual` (file backends only; later `dropbox`, `onedrive`). `manual` is Local mode. |
| `storageLocation` | text | Folder id or path. Never a token or key. |
| `storageAccount` | text | The storage account the log is in (for Google Drive, the account's email), so signing in to another account is noticed. Never a token or key. |

The values of `storageBackend` and `storageAdapter` come from one registry in core; a new value is a schema change ([32](32-modes-and-sharing.md), "Recording the backend").

**family_overrides**: `designator` (ref aircraft_types), `familyId` (ref families).
**saved_views**: `name` (text), `dataset` (enum `flights`, `sightings`, `both`), `rowDimension`, `columnDimension`, `measure` (text, from the lists in [24](24-statistics.md)).
**saved_view_filters**: `viewId` (ref saved_views), `dimension` (text), `operator` (enum `eq`, `in`, `between`), `value` (text). One row a value, written with `in`: the rows of one dimension keep a record with any of their values, and the dimensions all hold ([24](24-statistics.md), "Custom view"). `eq` is read the same way; `between` is not used yet.

**stamps_seen**: a hidden stamp whose first press has played ([31](31-ui.md), "Stamps"), so it plays once on any device. `stampId` (text: the stamp's id, `supersonic`), `seenAt` (datetime). One row a stamp: two devices that show it before either hears of the other each add one, and the first is kept ([12](12-storage-and-sync.md), "Settling what two devices made").

**airport_overrides**, **operator_overrides**, **aircraft_type_overrides**: the same columns as the reference tables, plus system columns.

An **airport_overrides** row is an airport of the user's own ([31](31-ui.md), "Airports of your own"): its id is a ULID, its code is in `icao` (four letters or digits) or `iata` (three), and it is used only with a position and a time zone. It comes before the reference tables, with the same code too. One code is one row: adding a code the user has an airport for changes that one, and two devices that add the same code end with one ([12](12-storage-and-sync.md), "Settling what two devices made").

## Schema versions

The schema has a single version number. Every change (new column, rename, new table, type change) bumps it and comes with a migration step defined once in core. Each backend applies the step in its own way ([12](12-storage-and-sync.md)).

| Version | Change |
|---------|--------|
| 1 | First version. |
| 2 | `basedOn` system column. |
| 3 | `settings.dataMode` and `settings.storageAccount`. |
| 4 | `settings.agentChecker`, `settings.sendNotesToAgent` and the `agent_rules` table removed: the agent check's settings belong to the CLI on each computer ([22](22-agent-verification.md)). Older files have the columns dropped when read; an `agent_rules` file is not read. |
| 5 | `versionVector` system column and the `sync_conflicts` table, for merging edits field by field ([12](12-storage-and-sync.md)). Older rows have no vector until they are next changed. |
| 6 | `sighting_phases` table: a sighting holds every status it was seen in. Opening the log moves each sighting's `phase`, and statuses an older import wrote into the notes ("Also taxiing"), into it. |
| 7 | `flight_private` table, and the `private/` folder for it, `record_history` and `sync_conflicts` ([32](32-modes-and-sharing.md), "Private data"). Opening the log moves each flight's `ticketNumber` and `bookingRef` into `flight_private`; the JSON tables backend moves the history and conflict files from `tables/` to `private/`. |
| 8 | `settings.language` and `settings.dateFormat`, kept in each browser before. |
| 9 | `flights.planned` and `flights.remindAt`, for planned flights. Older rows have neither: they are flown flights. |
| 10 | `stamps_seen` table: the hidden stamps whose first press has played. It starts empty, so each hidden stamp already earned plays once. |
| 11 | `photos` table: the user's own photos ([25](25-photos.md)). It starts empty: a log without photos is unchanged. |
| 12 | `flights.departureAt`, `flights.arrivalAt` (the actual gate times), `flights.arrivalTerminal` and `flights.arrivalGate` removed. No form, import column, command or lookup set them (Flightradar24's departure and arrival times are takeoff and landing), so they were empty. A flight keeps boarding, takeoff and landing, the ticket's scheduled departure and arrival, and the departure terminal and gate. Older files have the columns dropped when read. |
| 13 | `airframes.picture` and `flights.picture`: the photo chosen as an aircraft's picture, and the one shown for a flight in place of its aircraft's ([25](25-photos.md), "The aircraft's photo"). Older rows have neither, and show the newest photo as before. |
