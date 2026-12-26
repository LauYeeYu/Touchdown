# 13 Reference Data and External Sources

Where facts about airports, airlines, aircraft types, airframes, flights, and tracks come from (requirements D3, D5, D6, F2). Prices and terms change; recheck them before relying on a paid source.

## Summary

| Need | Default source (free) | Paid option | Gap |
|------|-----------------------|-------------|-----|
| Airports + time zones | OurAirports + airportsdata | none needed | none |
| Airlines (IATA + ICAO + validity) | Wikidata, VRS airlines, Mictronics operators | none needed | small airlines, renames |
| Aircraft types | VRS standing-data model-type | none needed | family table is ours to maintain |
| Registration → type, hex, operator | Mictronics / tar1090-db, adsbdb, hexdb | — | registration history outside the US |
| Registration → MSN, first flight | OpenSky aircraft DB (2025-08 snapshot); Flightradar24 through the user's own browser (opt-in); text pasted from an airframe page | — | aircraft registered after 2025-08; exact first flight dates (see "Airframe facts") |
| Flight number + date → aircraft, times | none for past flights without an account; OpenSky's flights endpoints with the user's own OpenSky API client (see "Flight lookups") | FlightAware AeroAPI Personal (last 10 days) | flights older than 10 days where OpenSky has no receivers (China, the Gulf in part) |
| Recorded track | A track file the user adds: a Flightradar24 download (the most complete, oceans and China included), or a KML or GPX file | adsb.lol trace history, only when the user asks (`touchdown tracks`, to fill gaps; from 2023-02-16, thin until March 2023); AeroAPI (last 10 days) | flights nobody has a file for; for adsb.lol, areas with poor receiver coverage |

## Static reference datasets

Built by `packages/refdata` and shipped with the web app as versioned JSON. Rebuilt by hand (`npm run build-data -w @touchdown/refdata` and the commands after it) and committed, so the next deploy ships it.

| Dataset | Source | Licence | Fields used | Notes |
|---------|--------|---------|-------------|-------|
| Airports | [OurAirports](https://ourairports.com/data/) `airports.csv` | Public domain | ident, type, name, lat/lon, elevation, iso_country, municipality, icao_code, iata_code | Two tables (below, "Airports"): `airports` (`large_airport`, `medium_airport`, and any airport with an IATA code) and `airfields` (the other open airfields, seaplane bases, heliports and balloon ports with an ICAO code). |
| Airport history | [Wikidata](https://www.wikidata.org/) (P1365 replaces, P1366 replaced by, P1619 opening, P3999 closing, P576 dissolved, P625 position, P238 IATA code with P580 start and P582 end, P17 country), OurAirports' closed airports, and our own rows | CC0; public domain; ours | the old airport, its position, label, codes, country and English Wikipedia article, the new airport's ICAO code and opening day, the days codes started and ended | One table, `airport_history` (below, "Airport history"): the earlier sites of airports whose code moved to a new airport, the codes airports had before their code moved to another, and closed airports in no other table. |
| Runways | [OurAirports](https://ourairports.com/data/) `runways.csv` | Public domain | airport_ref, le_ident, he_ident, both ends' lat/lon, width_ft, closed | One table, `runways` (below, "Runways"), for a flight's globe zoomed in on an airport. |
| Airport maps | [OpenStreetMap](https://www.openstreetmap.org/) through the Overpass API | ODbL | aeroway=aerodrome (icao, iata), apron, terminal (ref, short_name, loc_name, name), taxiway and taxilane (ref, width), gate (ref) | Files by cells of 4° (below, "Airport maps"), for a flight's globe zoomed in on an airport. Credited on the globe while shown and in the footer. |
| Airport time zones | [airportsdata](https://github.com/mborsetti/airportsdata) | MIT | icao, iata, lid, tz | Joined to OurAirports by ICAO, then IATA, then the FAA identifier, within 100 km; else the country's zone where it has one. An airfield with neither takes the zone of the nearest airport in its country that has one, within 100 km, and is left out beyond. |
| Airlines | [Wikidata](https://www.wikidata.org/) (P230 ICAO, P229 IATA, P576 dissolved) | CC0 | codes, name, country, dissolved date | Best open source for validity dates. |
| Airlines (fill gaps) | [VRS standing-data](https://github.com/vradarserver/standing-data) airlines; [Mictronics](https://github.com/Mictronics/aircraft-database) operators.json | CC0; ODC-By | name, ICAO, IATA, callsign, country | |
| Aircraft types | VRS standing-data `model-type` | CC0 | ICAO designator, manufacturer, model, engines, wake category | ICAO's own Doc 8643 data is copyrighted and paid; not used. A designator's manufacturer is its curated family's, else a curated original maker where licence builders tie with it or outnumber it (`typeMakers`: Ilyushin for the Il-14, not Avia), else the one with the most rows. |
| Families | Our own table (~150 rows) in `packages/refdata` | Ours | designator → family | No open dataset exists. Starts from the families listed in [01](01-existing-data.md). |
| Model patterns | Our own table | Ours | designator → regex for manufacturer model designations | For V-MODEL-TYPE. |
| Registration prefixes | Our own table, from ICAO nationality marks | Ours | prefix, country, pattern | |

Attribution for ODC-By and ODbL sources is shown under "Data and credits" in the footer of the app and of the share page (`components/FootCredits.tsx`).

### Airports

Built. Private flights, lessons and pleasure flights use small airfields, which most airport lists leave out. The airports are two tables, built from the same sources by `scripts/airports.ts`:

| Table | Rows | In the app |
|---|---|---|
| `airports` | Large and medium airports, and any airport with an IATA code (about 9,000). | Shipped with the app and loaded with it. |
| `airfields` | The other open airfields, seaplane bases, heliports and balloon ports that have an ICAO code (OurAirports' `icao_code`, or a `gps_code` of four letters) and no IATA code, and whose id and code no airport has (about 13,000, 1.4 MB). Their id is `ap_<icao>`, as an airport's. | Loaded only when needed (`@touchdown/refdata/airfields`): when the log has a record whose airport code or id the airports do not have, when a code or a name typed in an airport field matches none of them, and before a file is read on the Import page or from the inbox. Then kept for the session. The share page loads them when a link's records need them. The CLI always reads both. |

An airfield's zone, where no source gives one, is the nearest airport's in its country (`MAX_NEAREST_ZONE_KM`): checked against airfields whose zone is known, it gives the right UTC offsets for 98% of them (99% within 25 km). A wrong one can be put right with an airport of the user's own under the same code, which comes first. Airfields have no names in other languages.

An airport in neither table is added by the user (`airport_overrides`, [10](10-domain-model.md); [31](31-ui.md), "Airports of your own"): a code, a name, a place, a country, a position and a time zone. It comes before the reference data, with the same code too. Records saved before their airport was known (an import from before the airfields, or a code added later) are linked by a fix ([20](20-validation.md), V-AIRPORT-KNOWN).

### Airport history

Built. A code that moves to a new airport keeps its id in the tables (`ap_<icao>`), so a record saved before the move would be shown at the new airport: its route drawn there, its distance measured from there, a recorded track ending tens of kilometres away and counted as incomplete. The tables keep each airport's earlier sites, and a flight is placed by its day (`flightDay`): `RefIndex.airportOn(id, day)` gives the airport as it was then, and everything that places, names or measures a flight's airports asks it, through `flightAirport` (core): the route on the globe and the maps, the great circle and the distance, the route extension, the checks of a track against its airports, the flight's page, the stamps, videos, the myFR24 export and the CLI's records. Records are not changed: the id still names the airport, and the day says where it was.

A code can also move to an airport with an ICAO code of its own, while the old airport stays in the tables under another code: Bangkok's BKK went from Don Mueang (VTBD, now DMK) to Suvarnabhumi (VTBS) on 28 September 2006, and Istanbul's IST from Atatürk (LTBA, now ISL) to Istanbul Airport (LTFM) on 6 April 2019. The id stays with the ICAO code, and the IATA code is a label that moved: the table keeps the code each such airport had until its last day with it, so a code typed for a record is read as it was on the record's day, and a record linked by the code as it is now is offered the other airport. A closed airport in no other table, such as Berlin Tegel, has a row of its own that stands for it. `build-data` writes `data/airport_history.json` (`scripts/airport-history.ts`):

| Part | Rule |
|---|---|
| Rows | `airportId`, `until` (the last day, local), the codes, name, place and time zone the airport had then, its position and elevation, the old airport's Wikidata item (for its names in other languages), its OurAirports ident (for its runways), and `closed`. Three kinds: an earlier site of an airport in the tables (Stapleton for Denver, Kai Tak for Hong Kong, Wujiaba for Kunming, Baita for Hohhot), a code an airport in the tables had before (Atatürk's IST, Don Mueang's BKK), and a closed airport in no other table (Berlin Tegel, `closed`). About 60 rows. |
| From "replaces" | A pair of airports linked by Wikidata's "replaces" or "replaced by", the new one in the tables by its ICAO code, the old one with no ICAO code of its own on Wikidata, or the same one: the old one is an earlier site. An old airport with another code is another airport (Doha's, Don Mueang), and is left to the codes below. |
| The day of a move | The new airport's opening, known to the day: the earlier site's last day is the day before. Where Wikidata knows the opening only to the month or the year, the day the old airport closed stands for it when it falls in that month or year. An old airport that closed on another day closed for another reason (Berlin Tempelhof, years before), and a pair without the new airport's opening is left out: a wrong site would misplace every flight before it, and a missing one only shows them where the airport is now (Nanjing: Lukou's opening is known only to the year, and Dajiaochang closed for good years later). |
| From codes that ended | Wikidata's IATA codes (P238) with an end (P582) known to the day and no start (P580). An airport in the tables that has another code now (or none), at the place Wikidata gives (within 10 km, an airport's grounds), had the code until its last day: a code row, with the airport's own name and position. A closed airport not in the tables, whose code an airport in the same country has now, is that airport's earlier site, its ICAO code kept for lookups (Athens Ellinikon's LGAT, Hangzhou Jianqiao, Quito's old airport). |
| The day of a switch | Wikidata writes a code's end as its last day or as the day of the switch, so the end stands only where something took the code over on that day or the next: the airport that has it now opened or took it, or, for an airport in the tables, it closed or its new code started. That day is the switch, and the code's last day is the day before. A code without such a day is left out (Doha's DOH ends on 26 May 2014, but Hamad's own DOH starts with its soft opening on 30 April). A code an airport had only for a while after it opened (Istanbul Airport's ISL until April 2019) is left out: the table says until when an airport had a code, not since when, so such a row would claim the code for the years before the airport. |
| Name | An earlier site: the old airport's English label, without the years that tell it apart ("Guangzhou Baiyun International Airport (1933–2004)"). Its names in other languages are the old item's labels, under `<id>@<until>` in the names files (below, "Names in other languages"); its place is the airport's. A code row: the airport's own name, and its names in other languages are the airport's. A closed airport: its names are its item's labels, and its place an airport's in the same city. |
| Two for one move | When two old airports claim one move, the one that closed as the new one opened; else neither, and the build lists them for curating. A row from a code for a move "replaces" gave already (the same old item, or a day apart) is left out. |
| Curated | `src/curated/airport-history.ts`, checked against news and the airports' own accounts, in place of Wikidata's row for the same move or code (on that day or the next): moves Wikidata does not link yet or knows only to the month (Hohhot Baita, closed as Shengle opened on 26 November 2026, Athens Ellinikon), codes it gives no day for (Don Mueang's BKK, Doha International's DOH, Begumpet's HYD), and closed airports in no other table, with their own id `ap_<icao>`, codes, place, country, position and time zone (Berlin Tegel, TXL until 8 November 2020). |
| Codes | `airportByCode(code, day)` finds the airport that had a code on a day, as it was then: an earlier site's own code (Berlin Schönefeld's SXF) finds its airport, a code that moved finds the airport that had it (BKK on 1 May 2005 is Don Mueang), a closed airport's code finds it (TXL), and a code no airport has now finds the one that had it last. The code an airport has now still finds it for an earlier day when no other airport had it then (Atatürk's ISL, as a source written later gives it). The user's own airport with the code comes first. Imports, the forms, change files and the agent check's suggestions read a code by the record's date. |
| Records saved before | A record linked to the airport that has its code now, when another airport had the code on the record's day, has a finding with one fix, which links the airport that had it, on that record only ([20](20-validation.md), V-AIRPORT-DAY). |
| A closed airport | `RefIndex.airport(id)` gives its row for its id (`ap_eddt`), so its records, its page and its links work as any airport's. Only its id and code find it: it is in no list of airports to choose from. |
| Runways | An earlier site or a closed airport that OurAirports keeps as a closed airport, by its ident, has its runways in `runways.json` under the airport's id (below, "Runways"), so a track from before the move lands on one. Earlier sites have no OpenStreetMap map: most were built over. |
| The airport's page | Names each earlier site with the last day and how far it lies from the airport now (with the IATA code it had, where that differs), each earlier name or code with its last day, and a closed airport's last day ([31](31-ui.md), "Airport page"; `earlierSiteLines` in core), as `touchdown airport` does. |
| The user's own airport | Has no history: what the user gives is used as given. |

### Runways

Built. A flight's globe, zoomed in on an airport, draws its runways under the track's taxiing, with its map (below, "Airport maps") ([23](23-tracks-and-maps.md), "Maps in the app"), and an airport's page draws them on its globe and lists them, with their lengths and widths ([31](31-ui.md), "Airports"). `npm run build-runways -w @touchdown/refdata` (`scripts/runways.ts`, after `build-data`, since it reads the airports file that downloads and the tables it writes) writes `data/runways.json`:

| Part | Rule |
|---|---|
| Rows | Each open runway of an airport or airfield in the tables, with both ends' positions: about 11,500 runways at 8,400 places, 1,123 of OurAirports' 1,174 large airports among them. About 7,700 open runways, mostly at small airfields, have no positions and are left out. |
| Airport | OurAirports' `airport_ref`, matched to the airport the tables kept by its id and position, since several of its rows can share a code. |
| Columns | `airportId`, each end's designator and position (`leIdent`, `leLat`, `leLon`, `heIdent`, `heLat`, `heLon`), `widthFt` (null when unknown). |
| Earlier sites | The runways of an airport's earlier site or of a closed airport (above, "Airport history") that OurAirports keeps as a closed airport, closed ones included, where they were, under the airport's id: Kai Tak's, Baita's, Berlin Tegel's. |
| Left out | A runway whose middle lies over 10 km from its airport's position, or its earlier site's, as the longest runways are about 5.5 km: OurAirports places a handful far away (one 1,349 km). |
| In the app | Loaded only when a flight's globe is first zoomed in on an airport, or an airport's page opens (`@touchdown/refdata/runways`, 0.7 MB, 250 KB compressed), then kept for the session. The share page loads it the same way. `touchdown airport` reads it too. |

### Airport maps

Built. Zoomed in on an airport, a flight's globe draws its grounds, aprons, terminals, satellites, piers, taxiways and gates under the track ([23](23-tracks-and-maps.md), "Maps in the app"), so the runways read as their airports', and the taxiing as the way it went. An airport's page opens its globe on its own ([31](31-ui.md), "Airports"). `npm run build-airport-maps -w @touchdown/refdata` (`scripts/airport-maps.ts`, after `build-data`) asks a public Overpass API server for OpenStreetMap's (ODbL) and writes `data/airport-maps/<cell>.json` (`airport_maps`):

| Part | Rule |
|---|---|
| Asking | The world in bands of 5° of longitude, one request at a time, each with the usual limits (5 minutes, 512 MB) that a busy server can still make room for. A band too large for them (the server runs out of time or memory, or its gateway gives up waiting, 502 or 504, twice in a row) is asked in halves of latitude, and those in halves again. A busy server's request is made of the next of four public servers, and after a round of all four the build waits ten minutes more each time, about two hours in all before it gives up. Answers are kept in `packages/refdata/.cache/`, so a build that stops goes on where it was. |
| Rows | About 11,500 airports and airfields with their grounds, 7,900 terminals, 210 piers and 34 satellites, 32,000 aprons, 243,000 stretches of taxiway and 18,600 of taxilane, and 21,300 gates. |
| Grounds | The `aeroway=aerodrome` area whose ICAO code, else IATA code, is a table's airport's or airfield's, its position inside it or within 2 km of its box; of several, the nearest. A multipolygon's split ways are joined into rings. |
| Parts | Aprons, terminals, taxiways, taxilanes and gates, each given to the airport whose grounds hold its middle (the smallest, where grounds lie inside others): a line's middle point, and the middle of an outline's extent, since a terminal's landside face can run outside the grounds. Those at no table's airport are left out. |
| Columns | `airportId`, `kind` (`area`, `apron`, `terminal`, `satellite`, `pier`, `taxiway`, `taxilane`, `gate`: OpenStreetMap tags every passenger building `aeroway=terminal`, and a satellite or a pier, piers and concourses together, is told from a terminal only by the words of its names, "Satellite 1", "S1卫星厅", "Pier B", "Concourse A", "Flugsteig", `buildingKind` in `src/terminals.ts`), `ref` (a terminal's short name as the boards give it, `terminalLabel` in `src/terminals.ts`: its ref, short name or local name, unless that is a building's number, since terminals are numbered in single figures; else a code its name holds, "T3" in "厦门机场T3航站楼"; else the number its English name ends in, "Terminal 2"; else its name; and none for a terminal whose short name is initials a traveller would not know it by, listed in `src/curated/terminal-names.ts`. A taxiway's or a gate's ref), `shape` (Google's encoded polylines at 1e-5°, one a ring or a line, joined by spaces), `widthM` (a taxiway's, where given). |
| Simplified | Douglas–Peucker within 2 m, two pixels at the globe's nearest. |
| Files | One a cell of 4° by 4° of the airports' positions (`airportMapCell` in `src/airportMaps.ts`), 1,220 files and 21 MB in all, the largest 340 KB, so the globe reads only the cells it shows (`apps/web/src/lib/airportMaps.ts`), each once a session. The share page reads them the same way. Cells of 2° made three times as many files, and each is built twice (the app's and the share page's) with a source map, which the Worker's limit on files has to hold. |

### Stamps' tables

The factory airfields and the continents that the stamps read ([24](24-statistics.md), "Stamps") are short curated tables in the core package, not built from a source: each factory site carries the source it was checked against.

### Names in other languages

Built (G12, [31](31-ui.md), "Language"): airports, the places they serve and airlines are shown in the interface's language where Wikidata has a name in it. `npm run build-names -w @touchdown/refdata` (`scripts/names.ts`, after `build-data`) asks Wikidata (CC0) for the labels of every airport with an ICAO or IATA code (P239, P238), of the place it serves (P931), and of every airline with an ICAO code (P230), and writes `data/names/<tag>.json`.

| Part | Rule |
|---|---|
| Matching | An airport by ICAO, else IATA, an ICAO match first (an IATA code can pass from a closed airport to another). An airline by ICAO, and only when Wikidata's English name is the same company's (`sameAirline`), since ICAO codes pass between airlines over the years. The English name is the `en` label, else the `mul` one (the label for every language, where many items keep it). |
| Several items with one code | An airport and the air base beside it, an airport and the one it replaced, an airline and the one that had its code before: the item whose English name is most like the table's (`best`), the same whatever order Wikidata answers in. Of those named at least half as alike as the closest, one with a name in the language comes first and, where the table names an airport, a civil one. |
| Places | Of the places the item serves, the one whose English name is the table's place as the app shows it ("Manchester, Greater Manchester" is Manchester), else that place where another item with the code serves it, else the item's place that has a name in the language. In Chinese a trailing 市 is dropped (上海, not 上海市), as a city is written in a line. |
| Airport names | A Chinese label that is only the place's name ("查尔斯顿" for Charleston International Airport) or has no word for an airfield (机场, 基地, 站 and the like: "布里斯托尔（BRS）") is passed over for another of the item's labels, else the airport keeps its English name. Where the table names an airport, a label with 机场 or 空港 comes first. |
| zh-CN | The `zh-cn`, `zh-hans`, `zh-sg` or `zh` label, in Simplified characters. |
| zh-TW | The `zh-tw` or `zh-hant` label, else `zh-hk`, else the Simplified one converted with Taiwan's wording (OpenCC, used only when the data is built, never shipped). Some converted names may differ from Taiwan's official ones. |
| de-DE | The `de` label, kept only where it differs from the English name. |
| Chinese names | Kept only when written in Chinese characters. |
| Earlier sites | An airport's earlier site (above, "Airport history") takes its old item's labels, under `<id>@<until>`, without the years that tell it apart ("广州白云国际机场 (1933－2004年)"), and the airport's place. A code the airport had before, under its own name, takes the airport's names. A closed airport in no other table takes its item's labels and the place of an airport in its city. `npm run build-names -w @touchdown/refdata -- --sites-only` adds them to the files as they are, asking Wikidata for nothing else. |
| Corrections | A name Wikidata has wrong (Andes Líneas Aéreas labelled with Austral's Chinese name) is put right, or dropped so the English name shows, from `src/curated/name-fixes.ts`, by the row's id. The build applies them, and `npm run build-names -w @touchdown/refdata -- --fixes-only` applies them to the files as they are, without asking Wikidata again. |
| Makers of aircraft types | Not from Wikidata: the makers with a name of their own in the language are messages (`labels.maker.*`: Boeing is 波音, Airbus 空客 and 空中巴士). The model stays as written. |
| In the app | Loaded only when the language is chosen (`@touchdown/refdata/names`), before the first page is drawn. Shown only: matching, imports and search by code keep the data's English names, the log stores ids, and search finds a place by either name. A name not in the file is shown in English. The CLI and the myFR24 export stay in English. |

### Type figures

Decided, built (`packages/refdata/scripts/type-specs.ts`, `src/curated/type-specs.ts`, `data/type_specs.json`, `data/family_facts.json`): each type code in a family ([10](10-domain-model.md), "Reference tables") has the figures its English Wikipedia article gives in its specifications: length, wingspan (a helicopter's main rotor diameter), height, fuselage width, wing area and sweep, maximum take-off weight, range, cruise speed, seats (typical and maximum) and engines. Each family has its first flight, entry into service, number built and status from its article's infobox.

| Rule | |
|---|---|
| Figures, not prose | Only the figures are kept, with the article's title and revision, and each type's page links to that revision. No text is copied, so no share-alike text is in the app. |
| Where | The article for each family's codes and which of its table's columns is which code are curated (`type-specs.ts`): one family can need several articles (the 737's four generations). A figure the table does not give but the article states elsewhere is an override there, with where it is in the article. |
| Never guessed | A figure the article does not give stays empty, except a fuselage width, which a family's types share (next row). |
| Fuselage width | Most articles give it in one variant's specifications only (the 777-300ER's, not the comparison table's other columns). A family's types share their fuselage, as a stretch lengthens it and does not widen it, so a type whose figures give none shows its family's: the width most of the family's types give, the narrower of two as common (the Dreamlifter's and the BelugaXL's widened bodies are the odd ones), and its page names the type it is from (`apps/web/src/lib/typeInfo.ts`). A family none of whose types give one, or a type without a family, takes the "Fuselage width" column of English Wikipedia's "Wide-body aircraft" or "Narrow-body aircraft" comparison tables, curated with the revision read (`src/curated/fuselage-widths.ts`), and its page links that article. A family of separate models shares none (`ownBodies` in `src/curated/silhouettes.ts`: the Citations, the Learjets, the Embraer Legacy and Praetor). |
| Units | Metric, as the article gives it where it gives both; range shown in nautical miles and speed in knots, as aviation gives them, whatever unit the log's distances are in. |
| When | Built when the reference data is, not read while the app runs: `npm run build-type-specs -w @touchdown/refdata` (`--refresh` asks for each article's latest revision), which keeps what it reads in `data/private/cache/wikipedia/`. |
| Order | A family's codes are listed by generation, then model: the first generation first, and within a generation its models in order (A318, A319, A320, A321, then the A320neo's). The order is a curated list (`src/curated/type-order.ts`), as nothing in the tables says which generation a type code belongs to. A test checks each list has exactly its family's codes. |
| In the app | Its own module (`@touchdown/refdata/typeinfo`), loaded the first time a page needs it: the type pages and the aircraft list's silhouettes ([31](31-ui.md), "Aircraft types"). |

Decided, built (`packages/refdata/scripts/type-wikidata.ts`, `src/curated/type-wikidata.ts`, `data/type_wikidata.json`): every type code in `aircraft_types.json`, in a family or not, can have the figures its Wikidata item states: length, wingspan (a helicopter's main rotor diameter), height, maximum take-off weight, range, cruise speed, maximum passengers, engines, first flight, entry into service, number built, and a role (airliner, business, light, helicopter, military, other). They are for the codes without the figures above, and fill what those figures lack. A code that matches no item has no row. Where Wikidata gives a code no role, or one that misnames it (a business jet or an airliner that air forces flew reaching "military aircraft", an airborne warning aircraft on an airliner's airframe taking its family's), a curated role comes first (`src/curated/type-roles.ts`): without one, a fighter with an airliner's wake category would be taken for an airliner. A helicopter, a gyroplane or a tiltrotor needs none, as the types table's `kind` says what it is.

| Rule | |
|---|---|
| Source | Wikidata's query service, CC0. Each row keeps the item's id and revision. |
| Matching | Wikidata has no property for ICAO type designators, so a code is matched by name: its manufacturer and model (`aircraft_types.json`) against the English labels and aliases of Wikidata's aircraft items, without case, accents or punctuation. A label match comes before the item of the code's curated Wikipedia article, which comes before an alias match (aliases also name derivatives), then the item with the most figures. Wrong or missing matches are curated (`itemOverrides`). |
| Shared items | An item that several codes match is their family's, and its figures may be any one model's: those codes keep its role and engines only. |
| Units | Wikidata's normalised values, so Wikidata converts feet, pounds and knots: metres, kilograms, km and km/h. Dates as precise as stated (`YYYY-MM-DD`, `YYYY-MM` or `YYYY`). |
| Several values | Preferred rank first, and a value qualified for another variant or a prototype is left out. Then the largest maximum take-off weight, range, seats and number built, and the earliest date. A length, span, height or cruise speed is kept only when its values agree. |
| Checks | A value outside a plausible range, a length and span no aircraft has together, or a maximum take-off weight that does not fit the code's wake turbulence category is dropped, so a unit mix-up does not reach the app. The build prints each one. |
| Role | From the item's classes (instance of, subclass of, has use, and the classes above them) through a curated map. Of several, one: helicopter, then military, business, airliner, light, other. |
| Overrides | A value Wikidata states wrongly is corrected in `valueOverrides`, with why. |
| Never guessed | A figure the item does not state stays empty. |
| When | `npm run build-type-wikidata -w @touchdown/refdata` (`--refresh` asks again), which keeps the answers in `data/private/cache/wikidata/`, so a rerun asks only for items it has not seen. |

Decided, built (`packages/refdata/scripts/type-wikipedia.ts`, `src/curated/type-wikipedia.ts`, `data/type_wikipedia.json`): a type code that neither of the tables above gives a length and a span can have the length, wingspan (a helicopter's main rotor diameter), height and maximum take-off weight that the specifications template (`{{Aircraft specs}}`) of its English Wikipedia article states. These are mostly light, homebuilt, older and military types. A code with neither a length nor a span from its article has no row.

| Rule | |
|---|---|
| Source | English Wikipedia's API, CC BY-SA. Figures only, no text. Each row keeps the article's title and the revision read. |
| Which codes | Those with a manufacturer (not ICAO's group codes such as ZZZZ) that `type_specs.json` and `type_wikidata.json` together leave without a length or a span. |
| Matching | The English article of the code's Wikidata item (`type_wikidata.json`), redirects followed. A code without an item, or whose item has no English article, is searched for by its manufacturer and model. A result is taken only when its page has a specifications template and names the manufacturer, in its infobox or in its title outside the model's name, and its title holds the model's designation as whole words ("An-2" is not in "An-26", "PA-28" not in "PA-28R"), with no other model's name after it ("MQ-1 Predator" is not the MQ-1 Warrior). Without the designation, the rest of the model's name will do when no other code of that manufacturer has it and the title holds no other designation or number and no other words after the name ("Short Belfast" for the SC-5 Belfast; "Beechcraft Bonanza" for none of the 33, 35 and 36; "Beechcraft T-34 Mentor" not for the T-34A, "Eurofly Flash Light" not for the Flash). Two results of the same standing are ambiguous, and neither is taken. A replica takes only an article about the replica. |
| Shared articles | An article that several codes reach (several models' items lead to their family's article), that the curated figures read for other codes, or that a code reaches through a redirect to one of its sections states one model's figures without saying which code's: no code takes them. Nor does a code whose article's specifications are headed with another model of its series ("Specifications (KR-2)" in the article found for the KR-1). |
| Reading | The article's first specifications template, by its parameters (`length m`, `span m`, `height m`, `max takeoff weight kg` and their imperial forms). A biplane's span is the largest of its wings' spans. A rotorcraft's span is its main rotor's diameter, where the template gives no span or the rotor is wider than the stub wings. A rotorcraft's length that the template says includes the rotors is not taken: the other tables give the fuselage's. |
| Units | Metric where the template gives it, else converted exactly (1 ft = 0.3048 m, 1 in = 0.0254 m, 1 lb = 0.45359237 kg). |
| Never guessed | A value is read only when it is a plain number, or inches with a fraction as the template takes them ("9+1/2"), once its references, notes, thousands separators and unit are removed. A range, an approximation or a value with text stays empty, and the build prints it. |
| Checks | As for Wikidata: a value outside its plausible range, a length and span no aircraft has together, or a maximum take-off weight that does not fit the code's wake turbulence category is dropped and printed. |
| Overrides | Where the item's article or the search gives the wrong article, or none, the article is curated (`articleOverrides`), with why: mostly where ICAO names a licence builder or a later owner (PZL-Mielec for the An-2), and one aircraft under two codes. An override's article is read as it is. Null: no article fits. |
| When | `npm run build-type-wikipedia -w @touchdown/refdata` (`--refresh` asks again, `--check` also reads the articles of codes that have figures already and prints how far they agree with the other two tables). Every answer is kept in `data/private/cache/wikipedia/type-wikipedia/`, so a rerun makes no requests. |

### Silhouettes

Decided, built (G11, Q-SILHOUETTE; `apps/web/src/lib/silhouette.ts`, `packages/refdata/src/curated/silhouettes.ts`): every family's types are drawn from above by one generator, so they share one style and can be drawn to one scale. The figures give the length, span, fuselage width and sweep; the family's shape gives what they do not: where the wing's root sits along the fuselage, its root chord and taper, wingtips (winglets, sharklets, raked), where the engines are (on the wing, above it, beside the tail, in pairs by the tail, in the wing roots, in the fin), the tailplane, propellers, or a helicopter's boom, rotor blades, stabiliser and tail rotor or fenestron, and what some types alone have: the E-3's and E-767's radar dome, the older Learjets' tip tanks, the Tu-154's landing gear fairings behind the wing, Concorde's ogee delta, the Tu-144's double delta and canards, the Tu-22M's and Tu-160's swing wings drawn spread with their gloves, folding wings drawn spread, the Cessna 337's twin booms and pod, the Cirrus SF50's engine on its back, the B-52's engines in pods of two, twin booms that carry the engines at their fronts (a P-38's), and a helicopter's two rotors in tandem (a Chinook's, its length then from one rotor's tip to the other's), on one mast (a Kamov's) or meshing (a K-MAX's), and a gyroplane's pusher propeller. A type whose wingtips or engines differ from its family's has its own (the 777-300ER's raked tips, the 747-8's). A type without length and span is not drawn, and neither is one the generator cannot draw (`undrawable`): two fuselages side by side (a Stratolaunch, a Twin Mustang), wings one behind the other (a Proteus), or a tiltrotor whose span in the figures is its rotors' diameter.

- **Moving parts** (`planformLayers`): the parts a hover moves are drawn apart from the rest (DESIGN.md, "Motion"). A rotor turns about its mast, anticlockwise seen from above unless its shape says `clockwise`: the types in `clockwiseRotors`, French and Russian designs and those built from them, as the article "Retreating blade stall" says most of them turn. A swing wing with `swept` (its sweep swept back, quoted from its article, as is the spread one in `typeSweep`) turns about a pivot inside its glove, placed so that swept back the panel's leading edge starts at the glove's corner and runs on from the glove's own, as on the aircraft. The pivot is 0.6 of the chord there from the corner. The Tu-160's and Tu-22M's gloves were laid over three-views, and the Tu-22M's reaches as far as its spans put the pivot. The B-1's, F-14's, F-111's, Tornado's, MiG-23's, Su-17's and Su-24's shapes are drawn from their layouts, not yet checked, each glove reaching as far as its article's spread and swept spans put the pivot. Swept back, each is within 1% of the span its article states (`silhouette.test.ts`). A swing wing's trailing edge runs straight, without an airliner's kink. Each swing wing's span swept back is kept as quoted (`sweptSpan`), for the type page to mark when the drawing is held swept. Folding wings (`wingFolds`: a type code's span folded, applied as the shape's `fold` to its family's shape, its own or the usual one of its kind) each turn up about a hinge along the line of flight: the 777-8's and 777-9's tips, the Hornet's (`F18`, `F18H`), the Super Hornet's, the Phantom's, the Corsair II's, the Intruder's and the Viking's outer wings. The spans come from each type's article, its specifications' span or width with the wings folded, except the Super Hornet's, which its article does not state, from Naval Technology. Upright, a folded panel shows as a strip as thick as the wing is there, a tenth of the tip's chord, standing at that span, within 1 cm of it (`silhouette.test.ts`). The Intruder's and the Viking's fold on over the fuselage, so they are drawn upright: from above, the rest lies over parts already drawn. Wings that turn and fold back along the fuselage (the Hawkeye's, the Greyhound's, the Hellcat's, the Wildcat's, the Avenger's, the Firefly's) are not drawn folding, nor folding wings whose folded span no source gives (the Crusader's, the Skyraider's, the Panther's, the Étendard IV's, the Sea Hawk's, the Tigercat's, the Bearcat's). A tiltrotor (`tilts`) turns each nacelle up about the wing's spar at its tip, its proprotor's blades (`blades`, three on the V-22 and the AW609) opening from the disc edge on as they turn to face up. Foreplanes with `retracts` fold into the fuselage.
- **A type without a family, with its own shape** (`typeShapes`): where the usual shape of its kind would draw it wrongly, a type code in no family has its own. Most are laid over a three-view drawing like a family's (`own`): the Il-62's four engines by the tail, the Tu-134's and Tu-334's two, the Tu-144's double delta, the Tu-16's engines in its wing roots, the Tu-22's on its back, the Tu-22M's and Tu-160's swing wings, the Tu-95's swept wing with four propellers, the Il-18's and Il-86's, the Yak-40's and Yak-42's three engines by the tail, the B-52's pods, the VC10's four engines by the tail, the A-10's, the Chinook's rotors, the Mirage III's delta, the Draken's double delta and the Il-14. The others follow what is known of their layout and are not checked yet (`drawn`): the Falcon 10 and 20 (matched to a photograph of a Falcon 20 from below), the other deltas and canard deltas, the flying wings, the twin booms, the tiltrotors, the E-2's radar dome, the Kamov and Kaman rotors, the main rotors' blades of the larger helicopters, the bombers with buried engines or engines on a straight wing, the high flyers' long wings, and the SR-71's chines and long nacelles (matched to a photograph from above). Where no article states a sweep, the shape gives one for the drawing only, matched to the drawing.
- **A type without a family's shape** (`genericShape`): drawn with the usual shape of its kind, from its kind in the types table (a helicopter, a gyroplane or a tiltrotor, whatever its role), its engines (jet, turboprop, piston), their number, its wake category, its size and its role (the curated one, else Wikidata's, else its family's, else what its engines and size most often are): an airliner twin, a widebody, a four-engined jet, six or eight in pods of two, a business jet with its engines by the tail, or its one engine on its back, a fighter's or a trainer's short swept wing with no engines showing (a military jet, or any with one engine, up to 25 m across; a larger military one is drawn as the transport it is), a long, straight wing on a slender body (a jet more than twice as wide as it is long: a motor glider, a high flyer), a turboprop or piston twin, a four-engined propeller aircraft, a trimotor with an engine in the nose, a single, a helicopter, a gyroplane, a tiltrotor. A glider, a balloon or an airship is not drawn. Its page says the drawing is the usual shape of its kind, not the aircraft's own.
- **Sweep** (`familySweep`, `typeSweep`): the wing's quarter-chord sweep, for drawing a type whose figures give none, as its family's English Wikipedia articles state it, quoted beside each value: the A330's 30°, the 747's 37.5°, the Citation X's 37°, the CitationJets' 0°. Where the articles state none, the figure the manufacturer publishes, marked as such (the DC-10's, MD-11's and TriStar's 35°, the BAe 146's 15°), or a straight wing where the type plainly has one (the older Citations). A jet with none is drawn at 25°. The 777-8 and 777-9 are drawn with the 777's 31.6°: their article says only that their wing is less swept than the 787's.
- **Fuselage width**: as the figures give it, a family's included ("Type figures"). A type with none is drawn with one worked out from a length, 8.5% of it (14% for a helicopter): its family's longest type's, so a family's types are drawn equally wide, or its own.

- **A sibling's span or length.** Where a type's article gives no span or no length, the drawing may take another code's on the same wing (`sameWing`: the 737-800 and 737-900) or of the same length (`sameBody`: the 747-200 and 747-400). The figures still show none, and the measured drawing marks only the dimensions the type's own figures give.
- **A size an article states in its text.** A model cancelled before any was built (the A350-800, the 787-3) has no specifications table. Its article's text may give the one figure its siblings cannot (`statedSize`: the A350-800's length, the 787-3's span), used for the drawing only, as a sibling's.

- **Checked, and shown before.** Each family's drawings are compared with the real aircraft's planform, by eye against its wing, engines and tail, and the family is listed in `checkedFamilies`. The trijets and Concorde were also laid over a three-view drawing at one scale. Every drawing shows on the site and to visitors from the start. Until its family is checked, a type's page says the drawing is not checked against the real aircraft yet. (Changed: first, only checked families' drawings showed.) Every family with a shape is checked. The H145 family's one code covers the EC145 (a tail rotor) and the H145 (a fenestron), and is drawn as the H145, whose figures it has.
- **No set taken.** No CC BY set of top views covers these families in one style. Single drawings under CC0 exist, each in its own style.

## Airframe index

Not scheduled (Decided): the web app does not look registrations up, and the CLI reads the OpenSky snapshot itself ([40](40-roadmap.md), "Later"). The plan, kept for when it is:

Facts about individual airframes. Too large to ship whole with the app (hundreds of thousands of rows), so it is built into a sharded static index and fetched on demand.

**Inputs (merged by the refdata build):**

| Source | Gives | Licence / terms |
|--------|-------|-----------------|
| [Mictronics aircraft DB](https://github.com/Mictronics/aircraft-database) | hex ↔ registration ↔ type | ODC-By (attribution) |
| [tar1090-db](https://github.com/wiedehopf/tar1090-db) | hex ↔ registration ↔ type, description | No licence file. The user accepts using it for this hobby app (Q-LICENSES). |
| [FAA registry](https://registry.faa.gov/database/ReleasableAircraft.zip) | US: serial number, year, hex; DEREG file gives registration history | US government data |
| [OpenSky aircraft DB](https://opensky-network.org/) complete snapshot 2025-08 | serial number, line number, first flight, operator, prevReg/nextReg | OpenSky terms (non-profit research and education). The user accepts using it for this hobby app (Q-LICENSES). Not updated since 2025-08. |

**Output:** `airframes/<shard>.json`, sharded by the first two characters of the registration's match form. Each entry: registration, hex, type designator, model, manufacturer, MSN (if known), first flight (if known), operator (if known), registration periods (if known), sources. Served as static files next to the app.

**Coverage expectation.** MSN and first flight will be known for most US aircraft and for most aircraft in the OpenSky snapshot. Aircraft registered outside the US after 2025-08 will often have no MSN, so their airframes stay provisional ([11](11-aircraft-identity.md)) until the user or a later source supplies it.

## Live lookups

Asked by the CLI from the user's computer (built, below). The lookup service, which would ask them for the web app when the airframe index has no entry or a stale one and cache the answers, is not scheduled, as the airframe index is not.

| Source | Endpoint | Gives | Terms |
|--------|----------|-------|-------|
| [adsbdb](https://www.adsbdb.com/) | `GET /v0/aircraft/{reg or hex}` | type, manufacturer, hex, registration, owner, country | Free, no key. Aircraft data credited to PlaneBase. Route data may not be copied into other databases. Light, cached use only. |
| [hexdb.io](https://hexdb.io/) | `/api/v1/aircraft/{hex}`, `/reg-hex?reg=` | registration, type, owner | "Please do not scrape." Light, cached use only. |

Built (`touchdown spot`, [21](21-import-export.md); `touchdown check log`, [22](22-agent-verification.md)):
- adsbdb is asked directly from the user's computer, one request a second. hexdb.io is not asked. Answers, including "unknown aircraft", are cached for 90 days in `data/private/cache/airframes/adsbdb/`.
- The airline also comes from the OpenSky snapshot (only from rows whose free-text columns split cleanly) and, with `--fr24`, from Flightradar24 pages: the "AIRLINE" row and its "Code" row. When the operator holding the certificate is a different company, it goes to the agent as a note.
- Models as these sources write them ("A320 232", "Boeing 787-9 Dreamliner") are turned into the standard form and kept only when they fit the type.
- The web app credits the OpenSky Network and adsbdb (PlaneBase) in its footer.

## Airframe facts

How an aircraft in the log gets its serial number (MSN), line number, first flight and delivery dates. The airframe index above is not scheduled; this section is what the CLI and the web app do.

### Sources

| Source | Gives | How | Status |
|--------|-------|-----|--------|
| OpenSky aircraft database, complete snapshot 2025-08 | MSN for most airliners; line number and first flight for a few (first flight is filled in about 1% of rows); build year | One CSV download (about 110 MB, from OpenSky's S3 bucket) into `data/private/reference/` (git-ignored), read locally. Licence accepted for this app (Q-LICENSES). | Decided |
| Flightradar24 aircraft page (`/data/aircraft/<registration>`) | MSN, model, type code, Mode S code ("ICAO 24-bit address"), and the first flight as a month or a year ("Sep 2024", "1975"); before the page's redesign, a month beside the age ("AGE (Oct 2009)"). The redesigned page's terms are read in the old page's words, so a page cached from before reads as one read now | Opt-in (`--fr24`). Read through a Chrome the user started with `--remote-debugging-port` and is signed in to: one tab, one page at a time, 10 seconds apart by default, answers cached. FR24's terms (clause 2.3) allow access only "via a human-operated web browser or mobile application"; the user decides whether to use this (Q-FR24-BROWSER). If FR24 shows a bot check, the run stops using FR24; nothing tries to get past it. | Decided |
| Text pasted from an airframe page | Whatever the page shows: MSN, line number, first flight, delivery | The user opens a page in their browser (the aircraft page links to airfleets.net, aviation.flights, planespotters.net and Flightradar24), selects all, copies and pastes into "Paste from a web page" on the aircraft page. The values are previewed before saving. | Decided |

**Limitation of FR24.** FR24 never gives the day of the first flight, only a month beside the age, so it can fill serial numbers but not first flight dates. A first flight date is stored only when the exact day is known (Q-FR24-MONTH). The month is not always the first flight either: for an older aircraft it matched the first flight, but brand-new aircraft were seen up to three months before it (it is probably the delivery or registration month). So it is used only as a loose check: an answer is rejected when one of the user's records is more than a year before that month, which still catches a registration that belonged to another aircraft years earlier.

### Sites that are not read automatically

| Site | Why |
|------|-----|
| airfleets.net | Every request from a program gets a bot check (HTTP 403), which says Airfleets "protects its aviation data against automated access and abusive scraping". robots.txt itself allows `/ficheapp/` and `/recherche/`. |
| aviation.flights | Every request from a program gets a bot check, robots.txt included. Its terms reserve the right to block users "creating automated scripts that will interact with any of the pages of the service". It sells an API. |
| planespotters.net | robots.txt ends with `User-agent: *` / `Disallow: /` (only named search engines are allowed). The terms (section 13) say the aircraft database "may not be copied or altered, neither in whole nor in part, without prior permission". Every request from a program also gets a bot check. |
| FAA registry download | The ReleasableAircraft.zip download refuses requests from a program (HTTP 503). A user can download it in a browser; reading that file is not built yet (Proposed). |
| adsbdb, hexdb.io | Allow light use but give neither MSN nor first flight. |
| Wikidata | Allows queries, but has serial numbers or first flights for only a few hundred airframes. |

An exact first flight date for most aircraft therefore comes from the user at a browser, through the paste flow (Q-FIRST-FLIGHT).

### airfleets.net pages

The addresses below are for giving the user the right page to open in their own browser. The user reads it and pastes it into the paste flow. No program fetches them.

| Page | Address | Shows |
|------|---------|-------|
| Aircraft | `https://www.airfleets.net/ficheapp/plane-<family>-<msn>.htm`, for example `plane-b737ng-12345.htm` | One aircraft's facts, its first flight date and age among them |
| Search | `https://www.airfleets.net/recherche/?key=<registration>` | The aircraft that have carried a registration. The aircraft page's "Look it up" link opens this. |
| Production list | `https://www.airfleets.net/listing/<family>-<page>.htm`, for example `b737-1.htm` | 50 aircraft a page in serial order from the first one built, with MSN, LN, Type, Airline, First flight, Registration and Status |
| Airline fleet | `https://www.airfleets.net/flottecie/<Airline name>-active-<family>.htm`, spaces written `%20` | MSN, LN, Type, Registration, Delivery date and Remark. The delivery date is the airline's, not the factory's, so it is not a first flight. |

**Family names.** The aircraft page and the production list name families differently: the 737NG's aircraft pages use `b737ng`, while the Boeing 737 production list, covering every generation from the 737-100, uses `b737`. The names for other families are not recorded yet (Open). Add each here when a page shows it, and do not guess one.

**Dates.** airfleets writes dates day first, `dd/mm/yyyy`: `09/04/2012` is 9 April 2012, not 4 September. A month alone is `mm/yyyy` ("Parked since 03/2021"). The paste flow reads slashed dates day first unless the second number is over 12 (`parsePageDate` in `packages/core/src/identity/paste.ts`). When the day and the month are both 12 or under, the age shown on the aircraft page confirms the reading: the two readings give different ages.

### Checks before anything is stored

A source answers for a registration, and registrations are reused. An answer is used only if it fits every record of the airframe; otherwise it is reported and nothing is stored.

| Check | Rejects when |
|-------|--------------|
| Type | The source's type code is in another family than the airframe's (same family, e.g. A321 and A21N, is fine). |
| Maker | The first word of the maker differs ("Airbus SAS" and "Airbus" agree). |
| First flight | A record of the airframe is dated before the source's first flight. |
| Build year, age month | A record is dated before the start of the build year (OpenSky), or more than a year before the age month (FR24). |
| Registration dates | The source gives when the aircraft carried the registration and a record falls outside it, with a month's slack either side. |

When a source knows several airframes for a registration, the first that passes is used.

### What is stored

- The facts go on the airframe (`msn`, `lineNumber`, `firstFlightDate`, `deliveryDate`, `status`, and `manufacturer` when missing), with a `field_provenance` row per field: source `lookup`, detail the provider (`opensky`, `fr24`). `factsProvider` and `factsFetchedAt` record the latest lookup; the page address goes in `external_ids` (system = provider). The transponder address the source gives (OpenSky's `icao24`, also from a row without a serial number when the registration has no row with one; Flightradar24's Mode S code) goes on the registration (`registration_periods.icaoHex`) when it has none, with its own `field_provenance` row; a different address already there is kept and reported. `touchdown tracks` uses it before any other source.
- A serial number makes the airframe confirmed (`identityKey = msn:<maker>:<msn>`, with the series for Airbus, [11](11-aircraft-identity.md)). If another airframe already has that key, the two are merged.
- Serial numbers are compared and stored without leading zeros when they are all digits (FR24 writes "038" where the maker writes "38").
- A value the user typed in the app always wins; a different lookup value is reported, not stored. A value imported from the user's own sheet also wins unless the CLI runs with `--overwrite-imported`.
- Pasted values are saved as values the user entered (`field_provenance` source `user`): on the aircraft page, or with `touchdown aircraft edit REF --paste FILE` through the inbox ([34](34-command-line.md)).
- The aircraft page shows where each fact came from ("from OpenSky", "from your sheet", "entered by you"), linking to the page when there is one.

### Running it

`./touchdown airframes` looks up every aircraft in the user's log that lacks a serial number or first flight, on a copy of the log: what fits goes to the inbox as one file of changes ([34](34-command-line.md)), each answer with its source, checked against the records again when the user imports it and applied with the same code (`applyAirframeFacts`), merges included; undoing the import takes them back. `airframes <backup.zip> --out <backup.zip>` fills a backup file instead, and `import … --airframes` does the same while building a backup. Options:

| Option | Does |
|--------|------|
| `--fr24` | Also use Flightradar24 through the user's Chrome (`--chrome-port`, default 9222; `--fr24-delay`, default 10 seconds). Only aircraft still without a serial number are visited. |
| `--all` | Look up every aircraft, not only those with gaps. |
| `--only REG,REG` / `--limit N` | Restrict the run. |
| `--refresh` / `--offline` | Ask the sources again / use only cached answers. Answers are cached for 90 days in `data/private/cache/airframes/`, but a Flightradar24 page only with its serial number: a page without one (the signed-in plan may not show it) is read again next time, and one cached before is dropped. `--offline` still uses it. |
| `--overwrite-imported` | Let lookups replace values imported from the user's sheet. |

## Flight lookups (flight number + date)

No free source covers past flights without an account. With one, OpenSky does.

| Option | Coverage | Cost | Terms | Use |
|--------|----------|------|-------|-----|
| [OpenSky REST API](https://openskynetwork.github.io/opensky-api/rest.html), `flights/departure` and `flights/arrival` | Past days back to at least 2023 (tested), wherever OpenSky has receivers: good in Europe and the US, nothing inside China, partial in the Gulf; the other end of a flight is often "not seen" (`estArrivalAirport` null) | Free with an OpenSky account: an API client (OAuth2 client credentials, tokens of 30 minutes) and 4,000 credits a day, 30 credits for each query of one airport and one day; anonymous requests answer "You cannot access historical flights" | OpenSky terms (non-profit research and education; Q-LICENSES) | Finding the aircraft of a past flight: the departures of the origin (or the arrivals at the destination) on the flight's UTC day give hex code, callsign and the estimated other airport; the airline's ICAO code and the flight number name the flight when the callsign is the flight number (`DLH400` for LH400, `RPA4321` for a Delta flight flown by Republic), else the airline's flight nearest the logged time on the route; the hex becomes a registration through the OpenSky aircraft database or adsbdb. Lufthansa and Ryanair mostly fly alphanumeric callsigns (`DLH9XY`, `RYR12AB`), so the route and time decide, and the aircraft is confirmed by its adsb.lol trace of that day ([23](23-tracks-and-maps.md)). Done by hand so far (Q-OPENSKY-FLIGHTS); the user's client would be kept in `data/private/`, never committed. |
| FlightAware AeroAPI, Personal tier | 10 days back, 2 days ahead | $5/month free usage, then about $0.005 per flight and $0.012 per track | Single account, personal use. Raw data kept ≤ 30 days; derived data may be kept. | Optional. Each user enters their own key (Q-BUDGET). |
| adsb.lol live API | Aircraft in the air now | Free | ODbL; contact them for production use | Optional "capture during flight": while the user's flight is airborne, look up its callsign to get the hex and registration. |
| Flightradar24 page of a flight number (`/data/flights/<flight number>`) | The plan's history (Silver 90 days, Gold 365 days, Business 3 years) | A Flightradar24 subscription (a user may have one) | As the aircraft page ("Airframe facts"): opt-in, through the user's own signed-in Chrome, stopping at a bot check (Q-FR24-BROWSER) | `edit REF… --fr24` ([34](34-command-line.md), "Changing"): a row a day with the airports, the type code, the registration and the status ("Landed 5:57 PM"); the row of the flight's day between its airports gives its aircraft, and the row's CSV its track and its takeoff and landing. The row's clock times name no time zone (the account's setting decides it), so they are not read. |
| FR24 API | From 2022-06 | From $9/month | Data may not be stored more than 30 days | Not used: a logbook stores data permanently. |
| FlightAware AeroAPI, Standard | Back to 2011 | From $100/month | Not reviewed | Only for a one-time backfill, if ever. |

In practice: for past flights the registration comes from the user, the FR24 import, or the existing sheet, from Flightradar24's page of the flight number within the plan's history (`edit --fr24`), and otherwise from OpenSky's flights data where it has coverage. The other lookups help only for new flights.

## Recorded tracks

See [23](23-tracks-and-maps.md) for how tracks are matched and drawn.

| Source | Coverage | Cost | Terms | How |
|--------|----------|------|-------|-----|
| [adsb.lol](https://adsb.lol/) globe history | From 2023-02-16: test releases until early March 2023, with far fewer receivers (under 0.1 GB on the first day, about 1 GB a day by late February), then the regular history; good over the US and Europe, gaps over oceans, almost nothing over China | Free | ODbL (attribution) | Per-aircraft, per-day trace: `globe_history/YYYY/MM/DD/traces/<last 2 hex>/trace_full_<hex>.json`. Needs the airframe's hex for that date. Not a documented API: cache and throttle. Observed in testing: 404 = no trace for that aircraft that day; 403 = the whole day is not on the server; no traces found for dates after mid-November 2025 (recheck before relying on it). The whole history is also published on GitHub, one release per UTC day with every aircraft's trace that day (repositories `adsblol/globe_history_<year>`, a new day each morning): about 1.5 GB a day at the end of 2023, 1.9 GB at the end of 2024, 3 GB at the end of 2025 and 3.3 GB in October 2026, with a second copy (staging) of about the same size; roughly 3 TB in all. One trace there would mean downloading its whole day, but each day is a plain tar of files gzipped one by one, so `touchdown tracks` reads only the aircraft's folder by byte ranges ([23](23-tracks-and-maps.md), "Backfill"): about 10 to 60 MB a flight. Observed later: the per-file server now answers scripts with a "Verification" page (HTTP 403), for every date; nothing tries to get past it. GitHub's release files allow no reads from a web page (no CORS headers), so a web version would need the site to relay them. |
| FR24 consumer subscription | Silver 90 days, Gold 365 days, Business 3 years | FR24 subscription (a user may have one) | — | A flight's CSV or KML (`edit REF… --fr24` downloads the CSV itself). Best coverage over China and oceans. Observed in testing: the aircraft history list stops at the plan's history limit (the list API returns 400 beyond it), and downloads are limited per day (the site calls `/download/check-quota` before each download). |
| AeroAPI Personal | 10 days | As above | As above | Optional, user's own key. |
| Great circle | Always | Free | — | Default when no recorded track exists. |

## Lookup service API

Proposed, not scheduled ([30](30-architecture.md), "Why a lookup service"). Stateless; no user data stored; responses cached.

| Endpoint | Does |
|----------|------|
| `GET /airframe/{registration}` | Static index entry, else adsbdb/hexdb, normalised to one shape. |
| `GET /trace/{hex}/{date}` | Fetches and caches the adsb.lol trace. |
| `GET /flight/{flightNumber}/{date}` | Forwards to AeroAPI with the user's key passed in a header (never stored or logged). Only if the user configured a key. |
| `GET /live/{callsign}` | adsb.lol live lookup for "capture during flight". |

Every response says which provider answered and when the data was fetched, so `field_provenance` can record it.
