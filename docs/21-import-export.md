# 21 Import and Export

Getting data in and out: the user's existing sheets, my.flightradar24.com, generic CSV, and full backups (requirements G5, F1, D8, S5).

## Import pipeline

Every import, from any source, goes through the same stages. Nothing is written to the user's data until the commit at the end.

```
1. Read        file or sheet → raw rows (kept in the ImportBatch)
2. Detect      the myFR24 export by its header; any other sheet → column mapping (worked out, editable, remembered)
3. Parse       each row → candidate record: raw values + normalised values
4. Match       compare with existing records → new | identical | update | conflict
5. Resolve     link to airframes (11)
6. Check       deterministic rules (20)
7. Fill        auto-fill suggestions (20)
8. Agent       optional: hand off to the companion CLI, load the result (22)
9. Review      user accepts, edits, or skips rows and suggestions (31)
10. Commit     write records + ImportBatch; batch can be undone
```

Matching keys (stage 4):

| Collection | Key | Notes |
|------------|-----|-------|
| Flights | date + flight number + from | Falls back to date + from + to when the flight number is missing. |
| Sightings | date + registration + location | Several sightings of one aircraft on one day at one place are treated as one unless the user keeps both. |

"Update" rows show a field-by-field diff. Empty incoming fields never overwrite existing values.

Two cases are settled by the importer rather than left as conflicts (the user can still turn each one down in the review):
- A sighting repeated within one file (same registration, place and day) is merged into the first row: empty fields are filled, photo notes are combined, and its phase is added to the sighting's phases, all equal, not the first row's alone (Decided by the owner, built). This follows the rule that one aircraft at one place on one day is one sighting. A later import with a phase the sighting does not have adds it too; one it has is no difference.
- When an existing flight has its takeoff on the scheduled date and the incoming row's boarding time shows the flight left after midnight, the row's takeoff and landing (a day later) are taken, with the reason shown.

Planned flights (Decided, F5; [31](31-ui.md), "Planned flights"), from every source (a sheet, the myFR24 export, an inbox file, `touchdown add`):
- A flight whose departure is still to come when it is imported comes in as planned, marked "Planned" in the review. Its date in the future is no error ([20](20-validation.md), V-DATE-SANE).
- A row that matches a planned flight in the log (stage 4) updates it as any match does. Once the flight's time has passed, that confirms it: the import brings what happened, such as the myFR24 export of the flight once flown.

The web app looks nothing up during an import. Registrations are looked up on the user's computer before a file reaches the inbox (`touchdown spot`, below) or afterwards (`touchdown airframes`, [13](13-reference-data.md), "Airframe facts"), cached and rate-limited there.

## Source: my.flightradar24.com CSV

Format (19 columns):

```
Date,Flight number,From,To,Dep time,Arr time,Duration,Airline,Aircraft,Registration,
Seat number,Seat type,Flight class,Flight reason,Note,Dep_id,Arr_id,Airline_id,Aircraft_id
```

| Column | Example | Parse |
|--------|---------|-------|
| Date | `2024-10-12` | `scheduledDate`. This is the **scheduled** local departure date, not the takeoff date. |
| Flight number | `DL49` | `flightNumber` |
| From, To | `Amsterdam / Schiphol (AMS/EHAM)` | Codes from the last parentheses: IATA before the slash, ICAO after. |
| Dep time, Arr time | `12:10:00` | Clock times only (takeoff and landing, local airport time; verified against FR24 track files, Q-FR24-TIMES). Combined with the date into full date-times `takeoffAt` and `landingAt`; see "Building date-times from clock times" below. |
| Duration | `08:20:00` | Compared with the computed duration. |
| Airline | `Delta Air Lines (DL/DAL)` | Codes from the parentheses. Empty is ` (/)`. |
| Aircraft | `Airbus A330-900neo (A339)` | Type code from the parentheses. The name is a marketing name, not a model designation, so it is kept only in the raw row. Empty is ` ()`. |
| Registration | `N123AB` | `registration` |
| Seat number | `1A` | `seat` |
| Seat type | `1` | 0 none, 1 window, 2 middle, 3 aisle → `seatPosition` |
| Flight class | `1` | 0 none, 1 economy, 2 business, 3 first, 4 economy plus, 5 private → `cabinClass` |
| Flight reason | `1` | 0 none, 1 leisure, 2 business, 3 crew, 4 other → `reason` |
| Note | text | `notes` |
| Dep_id … Aircraft_id | `122` | FR24 internal ids, `0` = not set. Kept in `external_ids` (system `fr24`) for round-trip export. |

Confirmed against a real export. The file starts with an empty line before the header; the parser must skip leading blank lines.

## Source: any spreadsheet

Decided, built. Every spreadsheet other than the myFR24 export is read through a column mapping: which column holds which field. Nothing is fixed to one person's layout. The owner's two sheets were read by fixed readers until this reader gave the same result on both, field for field; they are now ordinary layouts like anyone's.

**Working out the columns** (`guessMapping`, core `import/mapping.ts`):
- A header the reader knows decides, when the values agree. Header names are compared lower case with punctuation removed, and each field has several ("Registration", "Reg", "Tail number"; "Location", "Airport", "Place"; "Misc", "Other", "Remarks" for notes or free text, …).
- A column without a known header is placed by its values when most of them fit one field: registrations, type designators, flight numbers, models, phases, seats, dates, durations, clock times, airport codes, airline codes. Type designators are tried before flight numbers ("A21N" would pass for both).
- A header the values contradict ("Aircraft type" holding type designators), a second column for a field that only one column can hold, a field of the other kind (a gate in a file of sightings), and a column nothing explains are marked **unclear** and not used until someone says what they are.
- Whether the rows are flights or sightings follows from the columns placed with some confidence: a flight number, airports from and to, times, a seat or a class make flights.
- Rows can be read when sightings have a registration column, and flights a date and a flight number (or both airports).

**Settling unclear columns:**

| Where | How |
|-------|-----|
| Import page | A column step lists every column with three of its values and what it was read as; unclear ones are marked with the reason. The user changes any of them, says whether the rows are sightings or flights, and reads the rows. Shown only when something is unclear or rows cannot be read; otherwise the review says how the columns were read, with "Change the columns". |
| Terminal (`spot`, `check`, `import`) | The columns are printed. `--map "Header=field"` (or a column number) sets one. At a terminal, each unclear column is asked about. If the user has chosen an agent, it is asked first about the unclear columns only ([22](22-agent-verification.md), "Column help"); its readings are proposals the user confirms. `import --out` (building a backup) and `import --json` ask nothing: unclear columns are not used. |
| Remembered | A layout the user confirms is kept by its headers: in the browser for the Import page, in `data/private/touchdown-cli.json` for the terminal. The same layout is then read without asking. |

**Reading rows**, per field, whatever the column is called:

| Field | Rule |
|-------|------|
| Date | A date, a spreadsheet serial number, `15/03/2025` (day first) or `15-Mar-2025`. For flights, the scheduled date. |
| Class or fare (flights) | One or two letters (`T`, `XN`) → `bookingClass`. Text → `fareBrand`. One or two letters in parentheses inside text (`Main Classic (T)`) → both. |
| Boarding, takeoff, landing times (flights) | Clock times only (or Excel day fractions). Combined with the date into full date-times `boardingAt`, `takeoffAt`, `landingAt`; see "Building date-times from clock times". Takeoff and landing mean wheels off and touchdown, as in Flightradar24. |
| Scheduled departure and arrival (flights) | The timetable's gate times, as on a ticket ("Scheduled departure", "STD", "Scheduled arrival", "STA", …). Clock times (or Excel day fractions), combined into `departureScheduledAt` and `arrivalScheduledAt`: the departure on the row's date at the departure airport, the arrival the first such clock time at the arrival airport after it (else after the takeoff), as a landing without a duration is. A planned flight has these before it flies. |
| Model (both) | Parsed from the compact or standard style into the standard form (D4). |
| Phase (sightings) | Touching-down → `landing`, Taking-off → `taking_off`, other known words; anything else is stored as `other` with a note. |
| Notes and other text | Flights: copied to `notes`. Sightings: split into photo tags ("Partial body", "Too far", "Night", "Backlit", "Blurry"), a livery (a part ending in "Livery" while there is no special livery: a regular variant, such as an airline's alternate standard scheme) and notes. In `spot`, the agent also sorts it into fields. |
| Registration country (sightings) | Not stored; it is the registration country. Compared with the country of the registration prefix; differences are flagged. |
| Distance (flights) | Not stored; compared with the great-circle distance. |
| Diverted to (flights) | The airport a flight landed at instead of the one it was going to ("Diverted to", "Diversion", "Landed at"), the departure airport for a flight that turned back ([10](10-domain-model.md), "Diversions") → `divertedToAirportId`. A code the airports do not have is an error on the row: the code is not kept, so the airport is added first. The landing is read at that airport's time, and the scheduled arrival at the airport it was going to. |
| Aircraft's first flight (flights) | Goes to the airframe as a fact the user supplied, not to the flight. |
| Ticket number, booking reference (flights) | Private fields: stored, never shown in samples, never sent to an agent. |
| Not used | Manufacturer and family (derived from the type), route (derived from the airports), photo links. |

From Google Sheets (Proposed, not built): the user would pick each sheet with the Google Picker, which grants access to that file only (`drive.file`), and it would be read with the Sheets API as unformatted values, so dates arrive as serial numbers and are converted exactly. Until then, export the sheet as CSV or `.xlsx`.

## Building date-times from clock times

Spreadsheets and the myFR24 export store a date and separate clock times. Touchdown stores only full date-times ([10](10-domain-model.md)), so the importer combines them:

1. Start from the row's date, which is the **scheduled** departure date (`scheduledDate`).
2. Takeoff: date + takeoff clock time in the origin airport's time zone.
   - If a boarding or scheduled departure time is known and the takeoff clock time is earlier than it, the takeoff was after midnight: add one day. Example: boarding 23:20, takeoff 00:12 → takeoff `<date + 1>T00:12`.
   - If a recorded track or a flight lookup gives the exact takeoff instant, use that instead.
   - If none of these is available and the takeoff clock time is between 00:00 and 03:59, keep the same day and raise V-DAY-ROLLOVER as a question for the user.
3. Landing: takeoff instant + Duration, expressed in the destination's time zone. Its clock time must match the row's landing time within 2 minutes; otherwise the row is a conflict.
4. Boarding and other times: date + clock time in the relevant airport's zone, moved by a day if needed to keep V-TIMES-ORDER true.
5. An airport Touchdown does not know has no zone, so its clock times cannot become date-times. They are left out, never stored without an offset, and the row says so (a warning: "2 times are left out because Touchdown does not know XFRM. Add it as an airport, then read the file again."). A landing or a scheduled arrival waits for the departure airport too, since it is worked out from the takeoff or the scheduled departure. The Import page names the file's unknown airports above the rows, each with "Add … as an airport…", and reads the file again once one is added, so its times are built (Decided, built). A file from the inbox is read again the same way.

When matching rows against other sources (tracks, FR24 lists, the other spreadsheet), compare instants, and allow the scheduled date to differ from the takeoff date by one day.

### Time zones and daylight saving

Decided:

| Case | Rule |
|---|---|
| Offset | Each airport has an IANA time zone (`Europe/London`, not `+01:00`). A clock time gets the offset in force there on that date, so summer time and past changes to a zone's rules (Moscow in 2014, Brazil in 2019, Mexico in 2022) come out right. Zone rules come from the runtime's time-zone data (`Intl`); none is shipped. |
| Duration | Always the difference between instants. A flight that crosses a clock change has a duration that differs from the clock difference by the change. |
| Repeated hour (clocks go back) | A clock time in that hour happens twice. Takeoff: the one that makes takeoff plus duration land at the row's landing time; otherwise the earlier. Landing without a duration: the first one after takeoff. Boarding: the latest one not after takeoff. |
| Skipped hour (clocks go forward) | The time does not exist; it is moved forward by the change (02:30 → 03:30), as Temporal's "compatible" rule does. |
| Date line | A landing without a duration is the first such clock time after takeoff, counted from the date at the arrival airport: a flight west over the date line lands on an earlier date than it took off (Tokyo 00:30 on the 14th to Honolulu 12:40 on the 13th). |
| A day later | Moving a time to the next day (after-midnight corrections, the V-TIMES-ORDER fix) keeps the clock time and takes the offset in force on the new day. |
| Diversions | Landing and actual arrival use the zone of the airport the flight landed at; scheduled arrival uses the planned destination's zone. |

## Reconciling FR24 and the flight log spreadsheet

The same flights are in both the FR24 export and the flight log spreadsheet. The first import of the second source matches every row against the first (stage 4) and merges:
- The sheet has gate, boarding time, ticket number, first flight date, special livery, notes.
- FR24 has seat type, flight class, flight reason, notes, and FR24 ids.
- Where both have a value and they differ (times, registration, type), the row is a conflict and the user picks.

Both give local takeoff and touchdown times (Q-FR24-TIMES).

## Source: spotting session (`touchdown spot`)

Decided, built (CLI). Instead of typing a row into the spotting spreadsheet and looking each registration up by hand, the user types what they saw and the CLI fills in the rest. The agent is the one the user chose ([22](22-agent-verification.md), "Choosing the agent").

```
./touchdown spot [--at EGLL] [--on 2025-03-15] [--fr24] [--agent codex|none]
```

| Step | What happens |
|------|--------------|
| Type | One aircraft per line: the registration and anything else known, in any order (`G-ABCD landing`, `D-ABCD at EDDF DLH A20N "Retro livery"`). A line with only a place, date or phase sets it for the lines after it; `no phase` clears the phase. Lines can also be given as arguments or piped in. |
| Read | Recognised: registrations (with or without the dash; without it only in capitals, so words are not read as registrations), airports (ICAO, or IATA after "at"), dates (`today`, `yesterday`, `2025-03-15`, `15/03/2025`), phases, airline codes (ICAO, or IATA in capitals), type designators and models. The rest is kept as text. |
| Look up | Per registration: the user's log (from the storage chosen with `touchdown storage`; without one, a backup: `data/private/touchdown-backup.zip` by default, `--log FILE` for another), the OpenSky snapshot (downloaded once), adsbdb (answers cached for 90 days) and, with `--fr24`, Flightradar24 through the user's Chrome (Q-FR24-BROWSER). |
| Fill | What the user typed is kept. An empty type code or model takes the value from the source kept most up to date (Flightradar24, adsbdb, OpenSky, then the user's log). An empty airline takes the value from the source whose date is nearest the sighting's, since aircraft change hands. A model is kept only when it fits the type (the model patterns in [13](13-reference-data.md)). The user's log never vouches for the sighting itself (the same aircraft, day and place). |
| Compare | A source that says something else is listed, except where it is no real difference: a model given only as its series (`777-300(ER)` for a `777-31H(ER)`), under its type certificate's name (`BD-500-1A11` for an `A220-300`) or without a suffix (`(ER)`, `(BDSF)`, `SF`, `E`); and an airline from OpenSky or adsbdb against one the user typed, since those give the company that operates the aircraft, not the airline whose colours it wears (Q-SPOT-AIRLINE). A source whose type is of another family is flagged as probably another aircraft with the same registration (or a mistyped type); its model, airline and serial number are not used. |
| Check | The agent ([22](22-agent-verification.md)) gets the batch with each source's answer and the words Touchdown could not place. It sorts those words into fields (special livery, livery, phase, …) and the rest into notes. It picks between sources that disagree, and notes anything doubtful, such as an aircraft retired before the date. |
| Use or ask | Used straight away: values a source gave, words sorted into fields, and fixes from the reference data the agent is sure of. Asked about: a change to anything the user typed, anything from the agent's own knowledge, and wanted fields that are still empty (date, place, type code, airline, phase). The user can type a doubted line again to correct it. Without a terminal, these are listed instead of asked. |
| Special livery | When the user's log has the aircraft in a special livery and none was typed, the user is asked whether it still wore the one recorded nearest the date (Q-SPOT-LIVERY). It is never filled in unasked: special liveries are painted over. The web app's quick add and session add ask the same. |
| Correct | ↑ and ↓ bring back earlier lines, also from earlier sessions (kept in `data/private/cache/spot-history.txt`). A line brought back and changed replaces the aircraft it came from; when the registration changed, the user is asked first. `edit N` brings back line N, `drop N` removes it, `list` shows the session's aircraft. The same aircraft typed again for the same place and day replaces the earlier line (one sighting, Q-SIGHTING-UNIT). Tab completes commands, phases, registrations from the log and airport codes after "at". |
| Save | An empty line checks the lines typed so far and saves them to the session's inbox file, `spot-<date>-<time>.json`: in the inbox of the chosen storage, else in `data/private/inbox/` (or `--out`). A file the storage does not take (offline) stays in `data/private/inbox/` for `touchdown inbox send`. |
| A spreadsheet | `spot FILE.xlsx` (or `.csv`) reads a sheet of sightings in any layout ("Source: any spreadsheet") and treats each row as a typed line: lookups (adsbdb only for aircraft OpenSky does not know), the agent's check, no questions per row. Before an agent check of more than 50 rows it says how many calls that is and lets the user go on without the agent. Everything still open goes to the review in the web app. The inbox file is `sheet-<date>-<time>-<file name>.json`. |

The inbox file (`touchdown-inbox`, version 3; versions 1 and 2 are still read) has, per sighting:
- the values, named as in the agent check;
- where each value came from: `you`, `your_log`, `opensky`, `adsbdb`, `fr24`, `derived` (the type from a typed model), `claude` or `codex`;
- what is still open, in words, and which fields the user left empty;
- the airframe facts a lookup gave: serial number, maker, line number, first flight.

Version 2 adds flights (from `touchdown add`, below): per flight, the values named as in the column mapping (`date`, `flightNumber`, `airline`, `from`, `to`, `divertedTo`, `registration`, `typeCode`, `model`, `livery`, `specialLivery`, `seat`, `class`, `gate`, `boarding`, `departureScheduled`, `takeoff`, `landing`, `arrivalScheduled`, `duration`, `firstFlight`, `notes`), where values came from, and what is open. A flight is read as a spreadsheet row with those columns would be, so clock times become date-times with the airport's UTC offset.

Version 3 adds a flight's `ticketNumber` and `bookingRef`, only when the user gave them to `touchdown add` (never printed on the command line; [34](34-command-line.md), "Private fields"), and changes to records already in the log, from `touchdown edit` and the other changing commands ([34](34-command-line.md), "Change files").

Version 3 also lets a file hold a spreadsheet instead of records, from `touchdown import FILE` ([34](34-command-line.md), "Changing"): `sheet` with the file's name, the sheet (tab) read, its header, its rows and the row number of the first, and the columns as the user settled them (`mapping`: rows of flights or sightings, and a field per column), or none for the my.flightradar24.com export, which has its own reader. Only the columns used are kept. The review reads it with the same readers as the file itself, so the import is the same whether the file was chosen on the Import page or put in the inbox from the terminal. Such a file is named `import-<date>-<time>-<file name>.json`.

### Getting a session to the web app

A session's sightings are not in the log until the user reviews and imports them in the web app, or in the terminal with `touchdown review` ([34](34-command-line.md), "The review") (Decided: review first, Q-SPOT-ARRIVAL). The CLI says so after every save and when the session ends.

**The inbox is a queue.** Each session is one file, rewritten on every save and written only by its session; a session that saves nothing writes no file. A file leaves the inbox once it is imported (kept with the import in the storage, or in `imported/` for 30 days in development), when the user discards it, or when all its records are in the log already (imported some other way). So the inbox holds only the sessions not dealt with yet. A session that goes on saving after its file was imported writes the file again; matching (stage 4) skips the sightings already in the log.

**In development (Decided, built).** The dev server reads `data/private/inbox/` (`/__local/inbox`, requests from this computer carrying the app's header only). The web app looks at it when it opens, when its tab comes back into view, and every 30 seconds:
- a bar under the masthead says how many sightings are waiting, with "Review and import" (opens the file's review on the Import page when one file is waiting, and the list "Waiting to be imported" when several are, each with a review of its own) and "Not now" (hides it in this tab until the session saves more);
- the Import page lists the waiting sessions, each with Review and Discard;
- the CLI checks whether the dev server is running and says where to go.

**With the user's storage (Decided, built).** The inbox is the `inbox` area of the user's storage, whatever the backend (S7, [12](12-storage-and-sync.md)). The CLI reaches that storage through the same backend interface as the web app, after `touchdown storage` chose it once on that computer (kept in `data/private/touchdown-cli.json`):

| Storage | How the CLI reaches it |
|---------|------------------------|
| Google Drive | `touchdown login` signs the CLI in to the user's Touchdown site once, as a browser is signed in; `touchdown storage drive` then uses the access the web app uses ([33](33-accounts-and-sign-in.md), "The command line"): in Standard mode the site gives it, in Private mode the user's browser hands it over on the same computer. Both come from the web app's own Google client, so the CLI reaches the same Touchdown folder. Writing into a Google Drive for Desktop folder would not do, because the web app's `drive.file` access does not reach files another app created. |
| Local folder | `touchdown storage folder PATH`: the folder the web app syncs with (or the folder holding its `Touchdown` folder). |
| Local mode (this browser only) | There is no shared place. `spot` saves the session file in `data/private/inbox/` and the user opens it on the Import page. |
| Server backends (later) | The CLI signs in to the backend and writes to its `inbox` area. (Proposed) |

The CLI reads the log and writes only to the inbox; the one exception is `touchdown review`, which imports a file the user has reviewed ([34](34-command-line.md), "Writing the log from the command line"). It never creates the Touchdown folder or a log, and never upgrades one: without a log it can see, `touchdown storage` says so and changes nothing, and a log with a newer schema stops it with a message to update.

1. `spot` writes its session file to the inbox on every save, and reads the user's log from the same storage for its "your log" lookups instead of the backup file. When the storage cannot be reached, the session is saved in `data/private/inbox/`, and `touchdown inbox send` sends it later.
2. `touchdown add` (below) writes its file to the same inbox.
3. The web app, on any device, reads the inbox after each sync and counts its files again whenever the log changes. It shows the same bar and list. After an import it copies the file to `attachments/imports/<batchId>/` and deletes it from the inbox; a file saved again since it was read stays, for the records added to it. If a session saves again after its file was imported, the CLI writes a new one.
4. `touchdown inbox` lists the files waiting (with how many records are not in the log yet, and how many changes are still to make), shows one (a private value only as given, changes as their review shows them), or removes one.

**Importing.** The Import page reads the inbox like any other file (stages 4–10). What is still open shows as a warning on the row. The agent check panel is not shown, because the session already ran the check. On commit:
- the records get `sourceKind` `manual`;
- each value that came from somewhere other than the user's typing gets a `field_provenance` row:

  | Came from | `source` | `detail` |
  |-----------|----------|----------|
  | A lookup | `lookup` | the provider |
  | The user's log | `derived` | `your log` |
  | The agent | `agent` | `claude` or `codex` |
- the airframe facts are checked against the user's records and stored on the airframe, as in [13](13-reference-data.md), "Airframe facts";
- the batch records the agent (`agentChecker`) and how many rows the agent changed (`rowsEdited`).

**One file in two places (Decided, built).** A file can be under review in two places at once: the Import page on two devices, or the Import page and `touchdown review`. A review reads the log and the file when it opens, so without a check an import made elsewhere meanwhile would go in a second time. Before it imports, a review therefore syncs the log, so that what was imported elsewhere is in it, and looks for the file in the inbox again (`beforeImport` in the web app, `catchUp` in the CLI):

| Found | What happens |
|-------|--------------|
| The file is no longer in the inbox | It was imported or discarded elsewhere. Nothing is imported, and the review says so. |
| The log no longer fits the review: a row matches differently (core `sameMatches`), or a change's state moved | The Import page shows the review again against the log as it is, with a note, and imports nothing until the user presses Import again. `touchdown review` imports nothing and says to run it again. |
| A photos file written again since the review read it, or some of its photos in the log now | The same, on the file as it is now. The choices made so far are kept. |
| A records file saved again (a session still saving) | The review imports what it showed, as before. The records added wait in the file. |
| Discard pressed for a file under review elsewhere | The same check first: a file saved again since it was read, or gone, is left as it is and the page says so, so the photos another device imported from it keep their files. |

The sync takes a few seconds. Meanwhile the review stays in sight, faded, and takes no clicks, the Import button shows the loader and "Importing into your log…", and the reminder to confirm planned flights waits for the import, which may confirm them ([31](31-ui.md), "Planned flights").

The inbox also drops a file whose records are all in the log by itself. It reads the file again first, and leaves one saved again since it was looked at.

The photos import also leaves out any photo the log has already, before it makes a sighting for it (core `importPhotos`). Two imports pressed within the same few seconds on two devices can still both go in, because the storage offers no lock. Sync keeps both, and the Import page's list of imports can undo one.

### What became of a file

Built. `touchdown inbox status NAME…` says what became of each file named (core `inboxFileState`), and without names, of every file in the inbox, each waiting or imported with some left, so the user, or an agent the user said they reviewed a file to, can check it was brought in before going on. It reads the inbox and the imports the log records by file name (`import_batches.fileName`), as the Import page's history lists them:

| Status | When |
|---|---|
| Waiting | In the inbox, never imported, with how many of its items are not in the log yet. |
| Imported, some left | Imported, and still in the inbox with what the review left, such as photos still to place. |
| Imported | Imported, and gone from the inbox: when, how many rows, and the import's id. |
| Undone | Imported, and every import of it undone since. |
| Gone | Not in the inbox, and no import of it: discarded at the review, removed, or never in this inbox. |

`--json` gives each file's status, whether it is in the inbox, what of it waits, and its imports, the latest first.

Not planned (Decided): typing a session in the web app with lookups, which would need the local bridge or the lookup service. Sightings are added mostly on a computer, so the terminal's session stays the way to type them with lookups.

## Source: records from the command line (`touchdown add`)

Decided, built (CLI). Flights and sightings given as JSON, by the user or by an agent working for them (Claude Code, Codex), checked as the Import page would check them and put in the inbox for review. Nothing reaches the log without that review (Q-SPOT-ARRIVAL). It lets an agent add records in a loop: run it, read the report, fix what it says, run it again.

```
./touchdown add [FILE.json | -] [--dry-run] [--json] [--keep-errors] [--ticket] [--booking] [--log FILE]
```

```json
{
  "flights":   [{ "date": "2026-10-18", "flightNumber": "XY123", "from": "EGLL", "to": "KJFK", "takeoff": "11:40", "landing": "14:35" }],
  "sightings": [{ "date": "2026-10-20", "registration": "G-ABCD", "airport": "EGLL", "airline": "BAW", "phase": "landing" }]
}
```

| Step | What happens |
|------|--------------|
| Read | Flight fields as in the inbox file's flights (above). Sighting fields: `date`, `registration`, `airport`, `airline`, `typeCode`, `model`, `phase`, `livery`, `specialLivery`, `notes`. Dates are `YYYY-MM-DD`; times are local clock times at their airport. A record may name where values came from (`"sources": {"typeCode": "claude"}`), which becomes their provenance on import. An unknown field, another date form or an unknown phase stops it with a message. |
| Private fields | A flight's `ticketNumber` and `bookingRef` go into the file with it: given in the JSON, or typed for the first flight at a prompt that does not show them (`--ticket`, `--booking`; a terminal and an input file are needed). They are never printed: the report says which were given ([34](34-command-line.md), "Private fields"). |
| Check | Against the log as it is now (the chosen storage, else the backup, or `--log FILE`): the row checks, matching (stage 4), and every rule ([20](20-validation.md)) over the log with the records added, so cross-record findings such as overlapping flights show. Only findings the records bring are reported, not the log's own. |
| Leave out | Records already in the log, and records already waiting in the inbox. |
| Write | With an error in any record, nothing is written unless `--keep-errors`. Otherwise the file goes to the inbox as `add-<date>-<time>.json`, is read back, compared with what was written, and read again as the web app reads it. `--dry-run` writes nothing. |
| Report | Per record: its status (new, fills a record, differs from one, already in the log, already waiting), the values as Touchdown read them (codes resolved, times with their UTC offsets) and the findings. `--json` prints it as JSON. Exit status 0 written or nothing new, 1 errors and nothing written, 2 the input, the log or the storage could not be read. |

On the Import page the file reads like a spotting session's, with "Checked against your log by ./touchdown add" in place of the agent's line.

## Source: Touchdown backup

A `.zip` of the user's Touchdown folder from [12](12-storage-and-sync.md) (JSON tables, plus tracks and attachments). Restores everything exactly. Used for moving between storage backends and for the manual-file adapter.

The companion CLI writes the same file: `touchdown backup` downloads the log from the user's storage as the web app's "Export a backup" does, and `touchdown import FILES --out backup.zip` builds one from files alone, to load into the web app with Restore in Settings. The CLI does not restore (Q-CLI-RESTORE).

## Exports

| Export | Content | Notes |
|--------|---------|-------|
| Backup (`.zip`) | All tables, tracks, attachments, as JSON tables | Full fidelity. Private fields included. Restores into any backend. |
| CSV per table | Flights, sightings, airframes | Flattened; lists joined with ` \| `. A planned flight is there with its `planned` column. Private fields only with "include private fields" (`touchdown export TABLE --private`, to a file only). Cells starting with `= + - @`, tab, or CR are prefixed with `'`. |
| Google Sheets | Flights, sightings and aircraft as one Google Sheet, a tab each, with the CSV's columns and the same choice of private fields | Built (Settings, Data). The tables are written as one `.xlsx` workbook in the browser (`writeXlsx` in core: text as text, numbers as numbers, the header row frozen, no formulas) and uploaded to the top of My Drive, where Drive turns it into a Google Sheet named "Touchdown DATE". The access is `drive.file`, which lets the app create the file: from the server in Standard, from the browser's Google sign-in in Private with Google Drive, and from Google's popup for this one export in Private with a folder and in Local. Settings links to the new sheet. |
| myFR24 import CSV | The 19 columns of myFR24's own export, laid out as that export is: a blank first line, LF line ends, a value with a space in quotes | Built (Settings, Data, and `touchdown export myfr24`; `myFr24Csv` in core). Date = `scheduledDate` (or the local takeoff date if unknown); Dep/Arr time = local clock time of takeoff/landing; Duration = landing − takeoff. Airports as myFR24 writes them, "London / Heathrow (LHR/EGLL)", the landing airport for a diversion; airline "Delta Air Lines (DL/DAL)"; aircraft "Boeing 777-300ER (B77W)"; seat type, class and reason as myFR24's numbers; myFR24's own ids from `external_ids` where known, else `0`. The web app lets the user choose the flights (Decided), in a dialog opened from Settings: a list of every flight, newest first, each marked "From myFR24" or "Sent" with the day, with the flights not in myFR24 yet chosen to start with (not imported from its export, not in an earlier file). A click chooses one flight, Ctrl-click (⌘ on a Mac) or a click on its box adds or removes one, Shift-click chooses a range, and a tap adds or removes on a touch screen. The CLI's `--new` keeps only the flights not in myFR24 yet. The web app marks each flight in a file it makes (`external_ids`, system `fr24`, key `exportedAt`, the time of its first file), synced like any change. The CLI writes nothing to the log, so `--new` reads those marks but a file it makes is not remembered. myFR24's import is at my.flightradar24.com, Settings › Import. Read back through Touchdown's own myFR24 reader, the file gives the flights it came from. Whether myFR24 accepts airline and airport names other than its own (one user reported having to write "Qantas Airways" for "Qantas") is unverified (Q-FR24-IMPORT); test with a small file first. Planned flights are left out, still to come or not yet confirmed: myFR24 would take them as flown. Each goes once the user confirms it. |
| Stats | Any chart as PNG/SVG | The Statistics page's tables are not exported (Decided): their figures come from the flights and sightings, which the CSV per table and Google Sheets carry. |
| Map figure / video | See [23](23-tracks-and-maps.md) | |

myFR24 has no API. Both directions are manual file transfers.

## Undo

Each ImportBatch stores the ids of records it created and the previous version of records it updated. Undo restores those versions and deletes created records (as tombstones). Undo is refused for records edited after the import, unless the user confirms.
