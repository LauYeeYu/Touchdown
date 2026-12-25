# 34. The command line

`./touchdown` on the user's computer, for the user and for agents working for them (Claude Code, Codex): a second way to use Touchdown, next to the web app ([31](31-ui.md)). This doc covers the CLI as a whole. Some commands are described where their subject is: spotting sessions and `add` in [21](21-import-export.md), the agent check in [22](22-agent-verification.md), `tracks` in [23](23-tracks-and-maps.md), `airframes` in [13](13-reference-data.md), sign-in in [33](33-accounts-and-sign-in.md).

## Principles

| | |
|---|---|
| Parity | Everything the web app does with the log, the CLI does too: read it, change it, review and import. (Decided) |
| Not the account | The account and the site stay in the web app: password, signed-in sessions, invitations, the Google link, the storage mode and Standard's terms. The CLI's session can reach only sign-in, sign-out and the storage access ([33](33-accounts-and-sign-in.md), "The command line"), so a leaked session file cannot change the password or invite anyone. (Decided) |
| Review first | Every change the CLI makes is written to the inbox as a file. The user reviews it in the web app's Import page, as now, or in the terminal with `touchdown review`. The CLI writes to the log only when a review imports a file. (Decided) |
| One implementation | A change is applied by the same code in both: importing and undoing an import (`packages/core/src/import/pipeline.ts`), and saving and deleting records, suggested fixes, accepting and reopening findings, airframe edits and merges, families and settings (`packages/core/src/edit.ts`). The web app's `AppData` only wraps them. (Decided, built) |
| For agents too | Every command an agent would run takes `--json` and has documented exit statuses, so an agent can run it, read the answer and go on: the reading and changing commands, `add`, `import`, `inbox`, `review`, `backup`, `airframes`, and `storage` and `agent` when they show the settings. `spot`, `check` and `login` are for a person at a terminal (an agent adds records with `add`). `export` prints CSV. Reports never include the log's private fields. (Decided, built) |
| Private fields | Ticket numbers and booking references can be added, changed and removed from the CLI, but it never shows them. (Decided, Q-CLI-PRIVATE) How, below in "Private fields". |

## Language

Decided, built (`packages/cli/src/language.ts`, Q-I18N): the CLI speaks the system's language, as other command-line tools do, not a setting of Touchdown's.

| | |
|---|---|
| Which | The first of these the interface has: `LANGUAGE`'s list (GNU), then `LC_ALL`, else `LC_MESSAGES`, else `LANG`. On Windows, which has none of them, the system's locale. `zh_TW.UTF-8` and `zh_HK` read as Traditional Chinese, `de_AT` as German. A locale of `C` or `POSIX`, none at all, or a language the interface does not have get UK English. |
| What | Every message, help texts included, in `packages/i18n/messages/<language>/cli*.json`. Commands, flags, field names, the words `spot` reads (`at`, `today`, the phases) and file formats stay in English. A month given to `--where` is read in the interface's language or as a number. |
| Chinese | A space goes between Chinese characters and Latin letters, digits, a command (`./touchdown`) or an option (`--yes`), as the web pages draw it with CSS: a terminal does not. Added to what is printed for people, outside colour codes, never to `--json` output. |
| `--json` | Keys and values as stored, in every language. The words in it (findings' messages, labels) are in the CLI's language. |

## Commands

Every command below is built, but for an airport of the user's own (Open). `REF` names a record: its id, or for a flight `XY123@2025-04-02`, for a sighting `G-ABCD@EGLL@2025-03-15`, for an aircraft its registration (on a date with `@DATE` when it was reused).

### Reading

Built, all of them. What they show is worked out by the code the web app's pages use (`@touchdown/core/view` and the statistics in the core package), so the figures and labels are the same, in the codes, distance unit and model names the log's settings choose. Lists default to all years; `stats` and `airport` open on this year when it has records, else the latest, as the pages do. `flights`, `stats` and `airport` also read the recorded tracks' positions from the storage, so each flight's distance is the one flown along its track, as in the web app ([23](23-tracks-and-maps.md), "Distance"); the other reading commands leave them out, which keeps them quick. Exit status 0 shown, 1 no such record (several are listed with their ids), 2 a wrong option or a log that cannot be read.

| In the web app | Command | Shows |
|---|---|---|
| Home, Statistics | `stats [--year Y \| all] [--by DIM [--cols DIM] [--where DIM=V[,V]]…]`, `stats --view NAME`, `stats views` | The lead sentence's figures, the fact list, the ranked lists and the aircraft's age (oldest first, the first `--top` rows); with `--by`, a pivot ([24](24-statistics.md)), with its column totals and total, narrowed by `--where` as the Custom tab's filters narrow it (a value as stored, as shown, or by code: `--where airline=BA,LH --where month=March`); with `--view`, a view saved on the Custom tab, its filters applied; `stats views` lists them with their filters. |
| Flights | `flights [--year Y] [--airline X] [--airport X] [--type X] [--search TEXT]` | The flight list, with the same filters. |
| A flight | `flight REF` | Every field, the aircraft, its findings, the track's source and its route extension ([23](23-tracks-and-maps.md), "Route extension"; the flight's track is read from the storage for it). A private field shows only whether it is recorded. |
| Spotting | `sightings [filters] [--no-photos \| --photos]`, `sessions [--year Y]` | Sightings, in Spotting's order (each day and place in the order seen, [31](31-ui.md), "Spotting's order"); days out with their counts. Once the log has photos, `sightings` has a column of each one's own photos and `--no-photos` lists those without a photo (none of the user's own and no link to one, [25](25-photos.md), "Missing photos"), and `sessions` a column of each day's sightings without one. |
| Aircraft | `aircraft [REF]` | The list, or one aircraft's facts, registrations and timeline of flights and sightings. |
| An airport | `airport CODE [--year Y]` | The airport page's facts and lists, with its earlier sites (`earlierSites` in JSON, [13](13-reference-data.md), "Airport history"). A flight's airports in every command's JSON are as they were on the flight's day, an earlier site with its last day (`until`). |
| Issues | `issues [--severity S] [--rule ID] [--accepted]` | Fields changed on two devices (values shown except private ones; choosing is on the Issues page for now), then open findings, grouped as on the Issues page, each with its id and suggested fixes; or the accepted ones. |
| Import history | `imports` | The import batches, for `undo`. |
| A record's or an aircraft's photos, the viewer ([25](25-photos.md), "Viewing") | `photos list REF`, `photos show PHOTO`, `photos save PHOTO… [--size full\|2048\|480] [--out DIR]` | A flight's or a sighting's photos in their order (the first is its picture), or an aircraft's, newest first: each one's file name, time taken, the other aircraft on it and its name in the storage. `show` prints a photo's details as the viewer shows them, its aircraft and the camera, lens and exposure read from the export in the storage. `save` copies photos from the storage to this computer to look at (default `data/private/saved-photos/`, readable only by the user, as the export keeps where it was taken). PHOTO is a photo's file name (`20260829-DSC02696.jpg`) or its name in the storage. |
| Statistics, Stamps tab | `stamps [--all]` | The stamps earned, by group, each with its date and the record that earned it, its parts and its level ([24](24-statistics.md), "Stamps"); with `--all`, also those still to earn, with their rules (never the hidden ones). Signed in (`login`), with the stamps the site's owner gave the account, for the log in the chosen storage but not one read with `--log`, which may be anyone's. |
| Maps and the globe | `render flight REF \| aircraft REF \| log [YEAR]` (built, [Videos](#videos)) | A video as Share › Video makes it, longer (up to 10 minutes) or larger (4K). Images are made in the web app ([23](23-tracks-and-maps.md)). |

Planned flights (Decided, F5; [31](31-ui.md), "Planned flights"): `flights` lists a planned flight in its month, marked "planned" while still to come and "to confirm" once its time has passed, and `flights --planned` lists only the planned ones, soonest first, whatever the year. `airport` and `aircraft REF` list them too, marked, and their headings count them apart from the records counted. `flight REF` says which, with the scheduled times at their airports. `stats` and every other figure count as the app does ([24](24-statistics.md)), against the computer's clock.

Diversions ([10](10-domain-model.md), "Diversions"): `flights` marks a flight that landed somewhere other than where it was going after its route, which ends where it landed ("BOS → EWR (diverted)", "(returned)" for one that turned back), `flight REF` names the airport as "Diverted to" or "Turned back to", and its JSON has `divertedTo` and `turnedBack`. A flight that diverted or turned back names its onward flight ("Onward flight"), and the onward flight the flight it flew on after ("Flew on after"), each with its id, as a flight with the same number on the same day can share its REF. The JSON of `flight REF` has their ids as `onward` and `completes`. A flight that turned back without a track has "No track, and no great circle" as its track.

### Changing

Built, all of them. Each writes one inbox file and checks it first, as `add` does: against the log as it is now, with every rule, reporting what each change would do (before and after) and the findings it would bring. With an error among those, nothing is written unless `--keep-errors`; `--dry-run` writes nothing. A change with nothing left to do is reported and left out. The code is `packages/cli/src/change.ts`.

| In the web app | Command |
|---|---|
| Add a flight, a sighting, a session | `add` (built), `spot` (built) |
| Edit a flight or a sighting | `edit REF --set FIELD=VALUE … --clear FIELD …`, or a JSON list of edits (a file, or `-` for stdin): `[{ "ref": "XY123@2025-04-02", "set": { "seat": "14A" }, "clear": ["gate"] }]`. A sighting's `phase` takes every phase it was seen in, comma-separated (`--set phase=landing,taxiing`). |
| A flight page's "Add onward flight", after a flight that diverted or turned back ([10](10-domain-model.md), "Diversions") | `edit REF --again F=V…`: the onward flight, with REF's booking from the airport where it landed and the values given (`takeoff=15:10`, `seat=31F`, never a ticket number or booking reference, which it keeps from the booking), as an `again` change ("Change files", below). Refused for a flight that landed where it was going or whose onward flight the log has. It takes no `--set` or `--clear`. |
| Delete one | `delete REF…` |
| Confirm a planned flight | `edit REF --clear planned`, or any `edit` that updates it once its time has passed. `add` and `import` take a flight still to come as planned ([21](21-import-export.md), "Import pipeline"). |
| (CLI only) Find recorded tracks | `tracks [--only REF,…] [--limit N] [--refresh]`: every flight without a track looked up in adsb.lol's history and written as `track` changes, the flights without one listed with the reason ([23](23-tracks-and-maps.md), "Backfill") |
| Add, replace or remove a flight's recorded track | `track REF FILE` (an FR24 CSV or KML, or a KML or GPX file with times), `track REF --remove`: the file is read, cut to the flight's leg when it runs over more than one flight, and checked against the flight as the flight page does ([23](23-tracks-and-maps.md), "Sources"); a refusal says why and writes nothing |
| Edit an aircraft's facts | `aircraft edit REF --set msn=… --set firstFlight=…`, or `--paste FILE` (or `-`): text copied off the aircraft's page, read and checked as the aircraft page's "Paste from a web page" does (`pastedFactsFor` in core), with the same warning when the page may be about another aircraft |
| Merge two aircraft | `aircraft merge INTO FROM` |
| Add photos on a sighting's page | `photos FILE… --to REF`: the photos go with that record, as from the web app, with no agent, through the inbox and a review as `photos DIR` does. `--to` given again adds more records, the other aircraft on the photos, as the review's Add an aircraft does |
| The photo viewer: Add an aircraft, take one off, Remove, Make it the first photo | `photos link PHOTO REF…` (the photo goes with these records too: the other aircraft on it), `photos unlink PHOTO [REF…]` (taken off these records, or off the one it is with), `photos first PHOTO [REF]`: changes `photoAdd`, `photoRemove`, `photoFirst`, each showing the photo and the aircraft on it before and after |
| The photo viewer's "Make it the aircraft's photo", and a flight page's "Choose the photo" | `photos picture PHOTO [REF]` (REF an aircraft, a flight, or a sighting for its aircraft; without it, the one aircraft on the photo), `photos picture --clear REF` (back to the newest, or for a flight to its aircraft's): change `picture`, showing the photo shown before and after ([25](25-photos.md), "The aircraft's photo"). `photos list REF` names the photo each shows, and why |
| The photo viewer's Share (the phone's or browser's share sheet) | `photos save PHOTO` writes the export to a file to send: the share sheet belongs to the phone or browser |
| Settings › Data › Unused photo files ([25](25-photos.md), "Removing") | `photos unused [--remove] [--yes]`: the photos' files in the storage nothing uses any more, with the space they take, and with `--remove` removed after a yes (or `--yes`). Looked for again just before they are removed |
| A photo's time at its place (no button: photos added now get it as they are added) | `photos times`: each photo in the log whose time a camera on another time zone gave (daylight saving time not set, home time after a flight) given at its record's airport, the same instant ([25](25-photos.md), "The time a photo was taken, at its place"): changes `photoTime`, each showing the time before and after |
| (CLI only) Fill a flown flight from Flightradar24 | `edit REF… --fr24 [--chrome-port N] [--fr24-delay S]`: each flight's row on Flightradar24's page of its flight number (`packages/cli/src/fr24edit.ts`), the row of its day between its airports, read through the user's Chrome as the aircraft pages are ([13](13-reference-data.md), "Flight lookups"), once it has landed or diverted. A row that says "Diverted to DEN" gives the flight that airport as `divertedTo`, its departure airport for a flight that turned back ([10](10-domain-model.md), "Diversions"), and its track is fitted to the airport it landed at. Flightradar24 keeps the timetable's row of a diverted flight beside the one that flew, so of a day's rows between the airports the one that flew with a track is taken. The row gives the registration and type code, the aircraft's page the model, and the row's track file, downloaded (a copy kept in `data/private/tracks/fr24-mine/`), the track and, from the track's own times, the takeoff (the first point above 0 ft) and landing (the first point back at 0 ft), each to the minute, as Flightradar24 times them (`trackGroundTimes` in core). The page's clock times name no time zone, so they are not read. Then the facts lookup gives the aircraft's serial number and transponder address. The file holds, for each flight, the edit, the track and the `facts` change naming the flight ("Change files", below), so one review imports them all. A track that does not fit the flight is another day's or another route's, and nothing of that flight is taken. Without a track the aircraft is still taken, and the times are left as they are. A flight that turned back and flew again that day, from the same airport, has a second row that flew with a track: the row that turned back is the booked flight's, as it flew first, and the other becomes the flight that flew again, a new record with the booking of the one that turned back ([10](10-domain-model.md), "Diversions"), its own aircraft, times and track, and its aircraft's facts, in the same file (an `again` change, "Change files", below). `--again F=V` gives that flight values only the user knows, such as `seat=31F`, given again for more; never a ticket number or booking reference, which it keeps from the booking. Once the log has both, each run on either takes its own row and adds nothing. Several REFs give one file. It takes no `--set` or `--clear`. |
| (CLI only) Look up aircraft facts | `airframes [lookup options]`: serial numbers and first flights from OpenSky (and Flightradar24 with `--fr24`), found on a copy of the log and written as `facts` changes, checked again at the review ([13](13-reference-data.md), "Airframe facts") |
| (CLI only) Add photos | `photos DIR\|FILE… [--agent claude\|codex\|none] [--yes] [--dry-run] [--choose PHOTO=REG[,REG…]] [--at AIRPORT] [--picture PHOTO] [--fr24]`: the photos exported into DIR (from Lightroom or other photo software) matched to their sightings and flights by the registrations the agent reads off each photo when allowed, the photo's subject and the other aircraft whose whole body is on it (the photos are assumed not to name their aircraft), or those the user gives with `--choose` for a photo the agent cannot read, which is then not sent; copies uploaded to the storage's `photos/`, the rows and any new sightings offered, each at the airport the user's flights that day put them at when it was taken, or the one given with `--at` and with its aircraft's serial number and transponder address (from Flightradar24 too with `--fr24`), written as one inbox file for the Import page's review ([25](25-photos.md), "Getting photos in"); at a terminal it asks which photo each aircraft with new photos shows, or takes `--picture PHOTO`, the choices going in the file ([25](25-photos.md), "The aircraft's photo") |
| Issues: "This looks right", Reopen, a suggested fix | `issues accept ID [--note TEXT]`, `issues reopen ID`, `issues fix ID [N]` |
| Import a file (myFR24, any spreadsheet) | `import FILE… [--map "Header=field"]`: each file is read as the Import page reads it (the columns worked out; a layout confirmed before used again; at a terminal, unclear columns asked about and a new layout confirmed and remembered on this computer), checked against the log, and put in the inbox as one file holding its rows and columns ([21](21-import-export.md), "Source: spotting session", version 3). The review reads it as it would read the file itself. A file whose rows are all in the log or waiting in the inbox already is left out. With `--out backup.zip` it builds a backup from the files alone instead, as before. The code is `packages/cli/src/importfile.ts`. |
| Undo an import | `undo BATCH [--force]`: a record changed after the import is left as it is unless `--force`, as the web app asks before undoing it |
| Add or edit an airport of your own | Not in the CLI yet (Open): it would be a new kind of inbox change. The CLI reads the airports, the small airfields and the user's own airports ([13](13-reference-data.md), "Airports"), and `issues fix` takes the fix that links records to an airport known since they were saved. |
| Aircraft families | `families [set TYPE FAMILY \| remove TYPE]` |
| Settings kept in the log | `settings [codes iata\|icao\|both] [distance km\|mi\|nm] [models standard\|compact]` |
| Settings: the space the log takes in its storage | `storage`, its Space line, and `storage --json`'s `space` ([12](12-storage-and-sync.md), "Space used") |
| Save or remove a view on the Statistics page's Custom tab | `stats views save NAME --by DIM [--cols DIM] [--of DATA] [--measure M] [--where DIM=V[,V]]…`, `stats views remove NAME` |
| Download a backup, a table as CSV, a file for myFR24 | `backup [--out FILE.zip] [--photos]` (`--photos` adds each photo's export, written as it is read, [25](25-photos.md), "Backups"), `export flights\|sightings\|aircraft [--out FILE.csv] [--private]`, `export missing-tracks [--out FILE.csv]` (the Flights page's list of flights without a track, [23](23-tracks-and-maps.md), "Helping each other"), `export myfr24 [--new] [--out FILE.csv]` (a file for my.flightradar24.com's import, [21](21-import-export.md), "Exports"; `--new` leaves out the flights already in myFR24, but unlike the web app the CLI does not mark the flights it writes) (these write nothing to the log, so they need no review). The backup holds everything, as the web app's does: every table, private fields and recorded tracks, read from the storage; by default it goes to `data/private/touchdown-backup-DATE.zip`. `export` prints the CSV, or writes it with `--out`; it leaves the private fields out unless `--private`, which needs `--out`. Files are written readable only by the user and replace nothing without `--force`. The code is `packages/cli/src/backup.ts`. |
| Restore a backup over the log | Not in the CLI: it replaces everything, and the web app asks twice. (Decided, Q-CLI-RESTORE) |
| Delete everything, remove this browser's copy | Not in the CLI, for the same reason as restoring. |
| Theme | Not in the CLI: it belongs to each browser. |

Field names in `--set` and in JSON are the ones `add` takes ([21](21-import-export.md), "Source: records from the command line"), read the same way (codes resolved, clock times at their airport's UTC offset on the record's date), and the ones the web app's forms set besides: for a flight `seatPosition`, `cabin`, `bookingClass`, `fare`, `reason` and `terminal`; for a sighting `time`, `spot`, `photos` and `tags`. Only the command line sets a flight's `operatedBy` (the airline that flew it, when another than the one that sold it, by its code: `operatingAirlineId`). `divertedTo` is the airport a flight landed at instead of the one it was going to, by its code, the departure airport for a flight that turned back ([10](10-domain-model.md), "Diversions"), and `--clear divertedTo` takes it off. Once a flight has one, a `landing` clock time is read at that airport. The timetable's `departureScheduled` and `arrivalScheduled` are clock times at each airport, read as takeoff and landing are, and the arrival is the first such time after the departure. A `takeoff` or `landing` may also be a date-time with its offset (`2025-04-03T01:10Z`, as read off a track), kept at its airport's offset: it does not depend on the record's date, so a takeoff delayed past midnight reads right, and a `duration` cannot go with it. A `landing` given as a clock time without a `takeoff` clock time is the first such time at the airport it landed at after the takeoff given as a date-time, else the flight's takeoff, else its timetable departure, else from the start of its date where it leaves, with a note saying so. An aircraft takes `manufacturer`, `msn`, `lineNumber`, `typeCode`, `model`, `firstFlight`, `delivered`, `status` and `notes`. The change records the stored fields this sets (`takeoffAt`, `airlineId`, …), worked out against the log when the command runs (`packages/core/src/import/changes.ts`). Applying it leaves every other field as it is, including a registration, type or model fixed after it was typed (the fix is in the normalised field, the typed value stays in the raw one, [10](10-domain-model.md)) and a sighting's phases. The review shows each field the change sets, before → after; a field it has no line for is shown by its stored name.

### Reviewing

| Command | Does |
|---|---|
| `inbox` (built) | Lists the files waiting, shows one, removes one, sends files saved on this computer, and with `status [NAME…]` says what became of each file named, or of every file in the inbox: waiting, imported, imported with some left, undone, or gone without an import ([21](21-import-export.md), "What became of a file"). |
| `review [NAME]` (built) | Reviews the oldest file waiting, or NAME, in the terminal, then imports it on confirmation. With `--check`, the agent checks the file's rows first, as "Check with an agent" on the Import page ([22](22-agent-verification.md)). A photos file is reviewed as on the Import page ([25](25-photos.md), "The review"): the photos to look at, each with what the agent read and the aircraft chosen, kept with Enter, changed by registration (`+` adds those seen and not chosen), left out (`-`) or left to place later (`?`), or chosen with `--choose PHOTO=REG[,REG…]` and `--leave-out PHOTO`; then those matched with no doubt. `--sure` imports those matched with no doubt alone and leaves the rest in the inbox. The photos are not shown: their exports are on the computer that ran `touchdown photos`. |
| `photos DIR…` (built) | The user's exported photos: the agent reads each registration (when the user allows it), each photo is matched to that day's record, the files go to the storage's `photos/`, and a photos file to the inbox, for the Import page's review ([25](25-photos.md), "`touchdown photos DIR…`"). |
| `check log` (built) | The agent checks the records already in the log that it has not seen, such as sightings added in the web app, against what the lookups say about each aircraft. The suggestions the user takes go to the inbox as one change file of edits naming the agent, for review ([22](22-agent-verification.md), "Records in the log"). |

### Private fields

Ticket numbers and booking references (AGENTS.md, "Data and privacy"):

| | |
|---|---|
| Given | In the JSON that `add` and `edit` read (a file, or stdin), as `ticketNumber` and `bookingRef`; or typed at a prompt that does not echo them, with `--set ticketNumber` and no value (`edit`), or `--ticket` and `--booking` (`add`, for its first flight). Never as a value on the command line, where the shell's history and other users' process lists would keep it. |
| Shown | Never. `flight REF` and its JSON say whether one is recorded (`"private": {"ticketNumber": true}`); `add` reports which were given; a change's review shows "recorded → changed" (or added, removed). Error messages do not quote them. (Built, with a canary test) |
| Stored | In the inbox file with the rest of the change, so in the same storage as the log, and after the import with the import's copy of the file. |
| Not sent | To the agent, ever ([22](22-agent-verification.md), "What is sent"), whatever the command. |
| Removed | `edit REF --clear ticketNumber`; deleting a flight removes them with it. |

An agent that writes the JSON for `add` or `edit` has seen what it writes; giving it a ticket number is the user's choice. The CLI adds nothing to what the agent sees.

### Videos

Decided, built (`packages/cli/src/render.ts`, `apps/web/src/render/main.ts`, `@touchdown/core/render`): `touchdown render flight REF | aircraft REF | log [YEAR]` makes the web app's video ([23](23-tracks-and-maps.md), "Export: video") of a flight, an aircraft's flights, or the log or a year of it with its sightings as Home shows it, with the same words, drawing and encoder, so it reads as one made in the app.

| Choice | Values |
|---|---|
| `--size` | landscape (to start with), square or portrait, the app's sizes |
| `--4k` | twice as wide and high: 3,840 × 2,160, 2,160 × 2,160 or 2,160 × 3,840 |
| `--seconds` | 10 to 600. Without it, the length the app chooses. |
| `--fps`, `--theme`, `--view`, `--codes` | As in the dialog: 60 or 30, light or dark, the whole route or following the aircraft, airport codes on a busy map |
| `--out FILE`, `--force` | Where to write it. Without it, `data/private/videos/`, named as the app names its file. |
| `--chrome PATH` | The Chrome to use, else where Chrome is usually installed, or `TOUCHDOWN_CHROME` |

- **How.** The command builds the web app's render page with Vite (`apps/web/vite.render.config.ts`, into `data/private/cache/render/`), serves it and the job on 127.0.0.1 under a one-time path, and opens it in a headless Chrome with a profile of its own. The page asks for the job (the subject, the choices, the log's tables but the private ones, with the recorded positions the video draws), sets the log up as the app does (its language, else the command line's, date format and codes), makes the video with `encodeVideo` and posts each encoded frame. Nothing leaves the computer.
- **Memory.** Each frame goes to a file as it comes. At the end the page sends the MP4's head (`mp4Head`, the index before the frames) and the command writes it, then the frames. A long or 4K video needs no more memory than a short one. Past 4 GB the index takes its 64-bit forms.
- **Not the site.** The render page is never part of the site's build or deploy.
- **Codecs.** H.264 where the Chrome can encode it (on a Mac, Chrome encodes H.264 in its hardware), else VP9, said so. A size and rate it cannot encode is refused with a message.
- **Exit status.** 0 written, 1 REF not found, 2 a problem with the options, Chrome or the log. Ctrl-C stops Chrome and leaves no file.

## Change files

Decided, built. The inbox file has a version 3 (versions 1 and 2 are still read) with a list of changes next to the flights and sightings:

```json
{
  "schema": "touchdown-inbox", "version": 3, "createdAt": "2026-10-24T14:30:00Z", "checker": null,
  "sightings": [], "flights": [],
  "changes": [
    { "op": "edit", "table": "flights", "id": "01J…", "rev": 4, "set": { "seat": "14A" }, "clear": ["departureGate"] },
    { "op": "delete", "table": "sightings", "id": "01J…", "rev": 2 },
    { "op": "again", "from": "01J…", "id": "01J…", "set": { "seat": "31F", "registration": "N1002X", "takeoffAt": "…" } },
    { "op": "airframe", "id": "01J…", "rev": 1, "set": { "msn": "1234" }, "clear": [] },
    { "op": "merge", "into": "01J…", "from": "01J…" },
    { "op": "accept", "ruleId": "C-FLIGHT-OVERLAP", "fingerprint": "…", "note": null },
    { "op": "reopen", "ackId": "01J…" },
    { "op": "fix", "ruleId": "V-TYPE-KNOWN", "fingerprint": "…", "fix": 0 },
    { "op": "undo", "batchId": "01J…" },
    { "op": "family", "designator": "E75L", "familyId": "E170" },
    { "op": "settings", "set": { "codeDisplay": "icao" } },
    { "op": "facts", "flightId": "01J…", "facts": { "provider": "fr24", "registration": "N1001X", "msn": "99001", … } },
    { "op": "track", "flightId": "01J…", "provider": "fr24_csv", "attribution": "Track data: …", "coverage": "complete", "distanceKm": 5541.2, "points": [[1741600000, 51.47, -0.46, 0, 12, 270], …] },
    { "op": "removeTrack", "flightId": "01J…" }
  ]
}
```

- `set` and `clear` name stored fields; a sighting's edit may carry `tags`, its full list. An edit `touchdown check log` writes carries `agent` (`claude` or `codex`): the review labels it as the agent's suggestion, and imported, each field it sets is recorded with the agent as its source and the batch with the agent that checked it ([22](22-agent-verification.md), "Records in the log").
- An `again` change adds the onward flight after the flight `from` diverted or turned back ([10](10-domain-model.md), "Diversions"), with the id given, so a `track` or `facts` change after it can name it. It keeps `from`'s booking from the airport `from` landed at (core `onwardBooking`), copied when the change is applied, so a ticket number or booking reference never travels in it. `set` gives the rest, as an edit's does. The review shows it as Onward flight, named as the flight it follows until the log has it, then as itself, with each of its values. It is done once the log has a flight with its id.
- A `track` change carries the whole track, at most 2,000 points, each `[unix seconds, lat, lon, altitude ft, ground speed kt, heading]` (the last three may be null), and its distance along every point of the file. It replaces the flight's track; one the flight has already is done.
- A `facts` change names its aircraft by `id`, or by `flightId`, a flight it flew: the aircraft that flight has when the change is applied. Changes apply in order, so an edit before it in the same file can give the flight the aircraft first, as `edit --fr24` writes them ("Changing", above). Without that edit, a flight with no aircraft leaves the facts out.
- `rev` is the record's version the change was made against. If the record changed after that (in the web app, or by another import), the review says so and leaves the record alone unless the user takes the change; taken, it changes only the fields it names. A change whose values the log has already is done, and a file whose changes are all done leaves the inbox.
- A private field travels in the file only when the user gave one ("Private fields", above).
- A finding is named by its rule and fingerprint, so a change file about a finding that has gone away (fixed meanwhile) is reported as such, not applied to something else.
- File names say what made them: `edit-<date>-<time>.json`, `delete-…`, `track-…`, `aircraft-…`, `issues-…`, `undo-…`, `families-…`, `settings-…`, `check-…`, as `add-…` and `spot-…` do.
- Imported, the changes are one import batch (`mappingPreset` `touchdown_changes`). Every row they touch, the airframe links worked out again included, gets a history row with its version before (none for a row they create), so undoing the import puts each back, a deleted row included. A track's points have no versions of their own: the points each track had before go into one history row for that track, so undoing a `track` or `removeTrack` change puts the old track back whole. Undoing an import whose records were changed since, by an edit or by a later import, asks first.

## The review

The same steps in both places, from the same core code:

1. Read the file and the log as they are now.
2. Show each record it adds, fills or changes (before → after), each deletion, merge, accepted finding and undo, and the findings the file brings. In the terminal a private field shows as added, changed or removed, never its value; the web app shows it as its flight page does.
3. The user decides what the Import page lets them decide now: leave a record out, take or keep each differing value, keep or reject a time moved past midnight, take the change to a record edited since.
4. Import: one import batch, recorded in the log's history, so it can be undone like any import. The file is then moved to `attachments/imports/<batchId>/`, as the web app does.

In the terminal (built, `packages/cli/src/review.ts`), `review` shows each row as new, filling in a record or differing from one, with its findings, and each change before and after, then asks one question at a time with the safe answer as the default: take the file's value where it differs (no), keep a takeoff moved past midnight (yes), make a change to a record edited since (no), and import (no). `--yes` imports with every default without asking; `--json` prints the review without importing, for an agent to read, and with `--yes` imports and prints the result. Private values print only as "(private)" or as given. A file with nothing left to do leaves the inbox, as the web app removes it. Exit status 0 imported or nothing to import, 1 not imported, 2 the storage or the file could not be read.

In the web app (built, `apps/web/src/components/ChangeReview.tsx`), a change file opens on the Import page from the inbox list or the "Review and import" bar, or when chosen as a file. Each change is a tonal box with a checkbox: what it is (Edit, Delete, Aircraft facts, …) and what it is about, a note when it has nothing left to do or its record was changed since (that one starts unticked), and its values as before → after lines, as the agent's suggestions show theirs. Below come the findings the changes taken would bring, without their fixes, and "Import N changes" with "Discard this file". The import history names such an import "N changes made", and Undo puts them back.

## Writing the log from the command line

Apart from `review`, the CLI reads the log and never writes it ([21](21-import-export.md), "With the user's storage"). `review` writes as the web app does (Decided, built, `packages/cli/src/write.ts`):

- It reads the whole log from the storage (a few MB; a few seconds on Google Drive), settles what two devices made side by side as the web app does ([12](12-storage-and-sync.md), "Settling what two devices made"), applies the import in memory, and sends the changed rows with the sync engine ([12](12-storage-and-sync.md), "Sync algorithm"), so a change made at the same time in the web app is merged field by field, and a field edited on both is listed on the Issues page. The reading commands settle the same in the copy they read, so they show what the web app shows.
- Just before it imports, it reads the log again and looks for the file in the inbox again. A file imported or discarded elsewhere while it was reviewed, or a log the review no longer fits, imports nothing and says so ([21](21-import-export.md), "One file in two places").
- Its device id (each row records which device last edited it) is made once per computer and kept in `data/private/touchdown-cli.json`.
- One `review` at a time writes from a computer (Decided, built, `packages/cli/src/writeLock.ts`). Two runs at once would edit with the same device id, so each could make a version of a row with the same name and different values, which sync takes for one version, and both would write `data/private/cli-sync.json`. A second run waits, and says so, until the first exits. The lock is `data/private/cli-write.lock`, holding the process id. A lock left by a process that has gone is taken over.
- It starts from an empty copy each run, so it reads every table file, those in `private/` included (the history an undo restores from, flights' private rows, the changes made on two devices), not only those changed since its last position.
- After sending, it reads the storage again: rows the storage shows are confirmed. Rows not yet shown back are kept, with their values, in `data/private/cli-sync.json` (readable only by the user, as they may hold private fields) and sent again by the next `review`, as the browser keeps its queue in IndexedDB. A review that stops halfway (offline, the laptop closed) is finished by the next run, with nothing lost or written twice (scripted test).
- It still never creates the Touchdown folder or a log, and never upgrades one. It writes only to a log at its own schema version: an older log asks the user to open the web app once (which upgrades it); a newer one asks them to update the CLI.
- In Local mode there is no storage it can reach, so `review` is not available; files are reviewed in the web app.
