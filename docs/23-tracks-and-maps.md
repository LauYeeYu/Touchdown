# 23 Tracks and Maps

Flight paths: great circles, recorded tracks, and exported figures and videos (requirements F2, F4).

## Great circle (default)

- Used for every flight without a recorded track, also where the airline could not use airspace on it (Q-AIRSPACE).
- Distance: haversine with mean Earth radius 6,371.0088 km. The error against an ellipsoid is under 0.5%, which is below the spread already in the user's data. Derived, not stored (unless the user sets `distanceKmOverride`).
- Drawing: interpolated points along the great circle (d3-geo `geoInterpolate`), about one point per 50 km. The projection code splits lines at the antimeridian (e.g. NRT–LAX).
- Diverted flights use `from` → `divertedTo`. A flight that turned back has none: only its recorded track draws it ([10](10-domain-model.md), "Diversions").

## Recorded tracks

A recorded track replaces the great circle in maps and exports, and in the flight's distance (below, "Distance"). The file's own distance is stored on the Track (`tracks.distanceKm`) and shown when the track is added.

A track has gaps where nothing was received: the stretch from the departure to its first point, from its last point to the arrival, and inside it wherever nothing came for over 10 minutes and 100 km (stored tracks keep a point every few minutes at most, so only a gap is that long; oceans, Central Asia, China). Maps draw the recorded stretches solid and the gaps as great circles in grey dots (see "Maps in the app").

### Sources, in order of preference

Decided: recorded tracks come from files the user adds, a Flightradar24 download first (its tracks are the most complete, oceans and China included). adsb.lol is a fallback the user asks for, never a default.

1. **File upload.** The user uploads a track file for a flight:
   - FR24 CSV: `Timestamp,UTC,Callsign,Position,Altitude,Speed,Direction`, where Position is `"lat,lon"`, altitude is in feet, speed in knots.
   - FR24 KML, or any KML/GPX with a time-stamped line.

   Built: on the flight's page (Add track; once it has one, Track › Replace with a track file, or Remove the track) and with `touchdown track REF FILE` or `--remove` ([34](34-command-line.md)). The file is read in core (`readTrackFile` in `packages/core/src/tracks.ts`): an FR24 CSV; an FR24 KML trail (placemarks with a time and a point, altitude, speed and heading from each one's description) or any KML with a `gx:Track`; GPX track or route points with a time (elevation in metres, speed in metres a second). A line without times is not read. Before anything is saved the track is checked against that flight (`fitTrack`): its times must fall on the flight (overlapping takeoff to landing, with 3 hours' room on each side for a delay or a timetable time in the log, when both are known; else on the flight's day, give or take one), it must run from the departure towards the arrival, and a fragment too short to draw is refused; each refusal says why. The checks test the times and the length again whenever the flight changes (V-TRACK-TIMES and V-TRACK-ROUTE, [20](20-validation.md)), so a track the flight has since moved away from is flagged. A file that runs over more than the flight (Flightradar24 sometimes keeps one flight across a stop, or starts with the aircraft's previous flight) is cut into the aircraft's legs first (`fitTrackFile`, `trackLegs`): a leg ends where the aircraft was on the ground for 5 minutes or more between two stretches in the air (cut at the longest wait there), or where nothing was received for over 30 minutes while it could not have flown on, or for so long that the leg would outlast any flight (20 hours), whatever ground it covered; a stretch with nothing in the air (a return to the gate, a tow) joins the leg before it. Only the leg that fits the flight is kept, a complete one first, then the one nearest the logged times, and the page says the file held more. A file that already runs from the departure to the arrival is kept whole, so a flight with a stop logged as one flight keeps both legs. A track whose ends are within 30 km of the airports is complete, otherwise partial. The page shows what the file holds (points, distance, times, source, the track it replaces) and saves it only when the user confirms. Either way the track is saved as a one-change import (`track` or `removeTrack`, [34](34-command-line.md), "Change files"), so the import history can undo it, the replaced track's points included. Simplified to at most 2,000 points, as every track is.
   `touchdown edit REF… --fr24` downloads the flight's FR24 CSV itself and puts the track in the same change file as the aircraft and the takeoff and landing read from the track's times ([34](34-command-line.md), "Changing").
2. **adsb.lol history** (free, only when the user asks, to fill gaps; from 2023-02-16, thin until March 2023; [13](13-reference-data.md)). See below.
3. **AeroAPI** (later, with the lookup service: automatic, last 10 days, only if the user set a key).
4. Nothing found: keep the great circle. `touchdown tracks` remembers the flights it found none for, so it does not ask again every time ("Backfill").

Every track is simplified (Visvalingam–Whyatt) to at most 2,000 points, keeping its first and last and every position on the ground (`storedTrackPoints`), and records its provider, so exports can show "Track data: adsb.lol (ODbL)". The taxiing is where positions lie closest, so a simplification by area alone would take it first. Up to half the points may be on the ground, and past that the least telling of them go first.

### Matching an adsb.lol trace to a flight

Built (`trackFromReadsb` in `packages/core/src/tracks.ts`). adsb.lol stores one trace per aircraft (by its transponder's hex code) per UTC day, holding every flight that aircraft made that day.

- The aircraft's hex code: the log's (`registration_periods.icaoHex`), else the FAA's scheme for a US N-number (`nNumberIcao` in core), else the OpenSky database's row for the registration (the one with the airframe's serial number, else the one registered on that day, else the newest). Without one there is no track.
- The UTC days: takeoff − 3 h to landing + 3 h; without times, the flight's day at the departure airport and the day after.
- The legs: the flight is cut out of the day's traces. Legs end where the aircraft was on the ground, where readsb marks a new leg, or at a gap it could not have flown through: too little ground covered for the time, or a leg that would last over 20 hours (a landing and a later flight elsewhere, perhaps on the next day's trace, can look like flying on). A gap over an ocean flown at speed stays in the leg. Each leg is checked as an uploaded file is (`fitTrack`, with its 3 hours' room around the logged takeoff and landing), and a leg flown under the flight's own callsign (the airline's ICAO code and the number, `DLH400` for LH400; the trace records the callsign) up to 12 hours, which still rules out the same flight number on another day. The leg under that callsign wins, else a complete one, else the nearest to the logged times (among partial legs, the one with the most points). A track that lies outside the logged times is still written, with a note saying how far off it is, so the user can check the flight's times at the review. Until they are corrected, V-TRACK-TIMES ([20](20-validation.md)) flags the flight.

### Backfill

Decided: no background job. adsb.lol is read only when the user runs `touchdown tracks`, for the flights still without a track; nothing looks it up by itself, in the CLI or the web app. (Earlier plan, dropped: a background job checking every flight since 2023-02-16.)

Built in the CLI as `touchdown tracks` ([34](34-command-line.md)), from adsb.lol's daily GitHub releases (adsb.lol's per-file server now answers scripts with a bot check, [13](13-reference-data.md)), each flight matched as above:

- A day's release is a tar of every aircraft's trace that day, in 256 folders by the last two hex digits, in a different order every day; each file is gzipped on its own. Small reads (64 KB, 4 MB apart, eight at a time) find the aircraft's folder, a bisection finds where it starts, and only that folder is read through. A folder smaller than the 4 MB between two reads is found by walking the folders between two reads that saw different ones. A read inside a large file sees no folder, so it is passed over, and the archive's start (the heatmaps) is walked file by file: 10 to 60 MB and 50 to 800 requests a flight instead of 1.5 to 3.5 GB. The code is `packages/cli/src/providers/adsblol.ts`.
- Planned flights are left out, still to come or not yet confirmed: their registration and times are rarely known before the user updates them, and a miss would be remembered. Once confirmed, the next run looks for them. The list of flights without a track (Flights, `export missing-tracks`) leaves them out too.
- The tracks found go to the inbox as `track` changes, reviewed and imported as one undoable import. The flights without one are listed with the reason and remembered on that computer (`data/private/cache/adsblol/flights.json`), so the next run does not ask again unless `--refresh`. The traces read and each day's map of folders are kept in `data/private/cache/adsblol`, a few hundred kilobytes a flight.

### Helping each other

Decided, built. Flightradar24's tracks are the best, and they need a subscription, so a user without one can ask someone who has one. The user sends them a short list of the flights without a recorded track:

- In the web app: the Flights page's "N without a track (CSV)" button, beside the filters. In the CLI: `touchdown export missing-tracks [--out FILE.csv]`. Both write the same CSV (`missingTracksCsv` in `packages/core/src/view/missing.ts`), of every year, oldest first.
- Columns: `Date` (the flight's local date), `Flight`, `From`, `To` (IATA, else ICAO), `Registration`, `Type`, `Takeoff (UTC)`, `Landing (UTC)`. Nothing private: no seat, ticket number, booking reference or notes. It is still the user's travel history, so sending it is their choice.
- The helper sends the track files back. The user adds each on its flight's page (Add track) or with `touchdown track REF FILE`; each file is checked against its flight first.
- Nobody's log or account is shared: the helper sees only the list and returns only files.

### Download

Decided, built. A flight's Track menu has "Download as KML" once its points are in the browser: one `gx:Track` with each point's time and position, its height in metres when every point has one, and its ground speed and heading as arrays (`trackKml` in core). Google Earth shows it in 3D and plays it back over time. The file is named in Flightradar24's pattern (`XY101_BOS_JFK_20260301.kml`) and says where the track came from, so adding it back finds its flight and keeps every value. KML rather than CSV: it opens in a map as it is, and CSV would add nothing it does not hold.

### Plausibility checks on any track

Built, the same for a file and for adsb.lol. A track is checked against its flight before it is saved (`fitTrack`, "Sources"): its times must fall on the flight, and it must run from the departure towards the arrival; a refusal says why. Once saved, V-TRACK-TIMES and V-TRACK-ROUTE ([20](20-validation.md)) check it again whenever the flight changes, as findings. A point that would need more than 1,200 kt to reach from the one before, less than an hour earlier, is bad data and is dropped as the file is read.

### Distance

Decided, built (`packages/core/src/flown.ts`, the same in the web app, the share page and the CLI). A flight's distance is the one the user entered (`distanceKmOverride`), else the distance flown along its recorded track, else the great circle. Every figure uses it: a flight's page, the lists, Home, the Flights page's tiles, Statistics' totals, longest and shortest flights and years, the custom view, the speed check (V-DURATION-SPEED) and the CLI. A flight that lands where it took off (a lesson, a pleasure flight) has a distance only from its track: its great circle is 0.

| Part | Rule |
|------|------|
| Distance flown | Along the airborne positions, from the first to the last, joined to the two airports. A position is airborne at 60 kt or more over the ground, or, without a speed, above the ground: taxiing is not part of the route. |
| A stretch not recorded | A gap (nothing received for over 10 minutes and 100 km), or the stretch to an airport the track stops short of (over 30 km away), counts as a straight line, the shortest it could have been, so the distance is a minimum. The flight's page says so with a "?" beside the distance, not with "at least" in the figure. |
| Not here yet | Until a track's positions are in the browser (sync on a new device, a share page past its wait), its flight counts the great circle. The CLI's `flights`, `stats` and `airport` read the positions from the storage for it, as `backup` does. |
| Shown | A flight's page has a Distance cell in its times strip: "Distance flown" over the great circle when it comes from the track, else "Distance" over "Great circle" or "As entered". |

### Route extension

Decided, built (`packages/core/src/view/extension.ts`, the same in the web app and the CLI). The distance a flight flew beyond the great circle between its airports, in the term air navigation uses (EUROCONTROL's horizontal flight efficiency is measured as route extension).

| Part | Rule |
|------|------|
| Which flights | Those with a recorded track whose positions are in the store. |
| Distance flown | As the flight's distance (above, "Distance"). |
| Against | The great circle between the departure airport and the airport landed at (a diversion's). Not the user's distance override. |
| Shown | The extra distance, flown − great circle, and the same as a percentage of the great circle: "+8%", "+4.9%" (one decimal below 10%), "under +0.1%". |
| A stretch not recorded | A gap (nothing received for over 10 minutes and 100 km), or the stretch to an airport the track stops short of (over 30 km away), counts as the great circle, the shortest it could have been, so the figure is a minimum. The flight's page explains that behind the "?" beside "Route extension"; Statistics' tables mark the row "at least +4.9%". |
| By route | Routes as the Routes ranking keys them (both ways as one), with two or more such flights: their extra distance together against their great circles together. |

Where it shows: a flight's page (the times strip's last cell, with how much further than the great circle it flew), Statistics' Flights tab (the most indirect flights, by route) and `touchdown flight` (a line, and `routeExtension` in its JSON; the flight's track is read from the storage for it).

## Maps in the app

- Desktop overview maps: Equal Earth, full width, cropped to the latitudes the period covers and 12° more, no further than 58°S and 82°N (Antarctica and the Arctic Ocean stay out). A route that goes past those (Santiago to Sydney reaches 62°S) moves that edge to 6° beyond it, so no route is cut. The central meridian is chosen so the map's edge falls in the widest band of longitudes with no flights or spots, so routes such as trans-Pacific ones are never cut.
- Phone overview maps: a disc centred on the period's routes (an orthographic globe when they fit on one hemisphere, an azimuthal equal-area disc otherwise), cropped to the routes, so the map stays about as tall as it is wide instead of a thin world strip.
- A flight's airports are drawn where they were on its day: a flight before its airport moved ends at the earlier site, its track is checked against it, and zoomed in it lands on that site's runways where OurAirports keeps them ([13](13-reference-data.md), "Airport history").
- The interactive globe (Statistics, a flight's page and an airport's page, [31](31-ui.md)): a canvas orthographic globe that can be turned and zoomed. A one-flight globe draws the whole recorded track, its taxiing included, and zooms in to a metre a pixel to show it ([31](31-ui.md), "Globe"). Statistics' globe zooms in as far, on to any airport. An airport's globe opens framed on its flights' routes, glides with a button to its layout, framed on the airport's grounds, else its runways, and zooms in as far ([31](31-ui.md), "Airports"). Zoomed in on an airport, it draws the airports in view under the track, fading in as the land fades out (`components/globeAirports.ts`, the map neutrals in [DESIGN.md](../DESIGN.md)):

  | Part | Drawn | Source |
  |---|---|---|
  | Grounds | Filled in the land's tone, their boundary a hairline | OpenStreetMap's aerodrome area ([13](13-reference-data.md), "Airport maps") |
  | Aprons and taxiways | In the pavement's tone, a taxiway at its width (OpenStreetMap's, else 23 m, ICAO's for the largest airliners) | OpenStreetMap |
  | Runways | Stronger, at their width | OurAirports ([13](13-reference-data.md), "Runways") |
  | Terminals | Between the two | OpenStreetMap |
  | Words | Each other airport's code at its position (the flight's own have their dot), terminals' names in their middle ("T5", and "T4" for a bare number), runways' designators beyond each end once a runway is 60px long, taxiways' letters on a stretch 80px long, and gates' numbers once a pixel is at most 2 m, best first, each left out where it would cover another | |

  While OpenStreetMap's data shows, the globe credits it in its bottom corner ("Airports © OpenStreetMap contributors", ODbL), as the footer's credits do. Overview globes draw tracks cut to 400 points. Zoomed in past the land, Statistics' and an airport's globe draw each track in view with every stored point instead, read from the log's track points the first time they are needed and then kept (`detail` on a map's flight, `apps/web/src/lib/mapdata.ts`), so the taxiing shows there while the overview stays as quick to draw ([31](31-ui.md), "Globe").
- Labels are placed so they never overlap each other, a marker, the frame edge, or what lies over a globe (its credit, hint and buttons); a label that does not fit is dropped and stays available on hover.

- Drawn with d3-geo on Natural Earth land (world-atlas) as SVG, no map tiles.
- A satellite view (Proposed, for when one is needed): Sentinel-2 cloudless by EOX ([s2maps.eu](https://s2maps.eu)), as image tiles from `tiles.maps.eox.at`, under a flight's track near its airports or on an airport's page. At 10 m per pixel it shows an airport's runways, taxiways and aprons, not aircraft. No API key or account. Licence CC BY 4.0 for most years, but 2018 is CC BY-NC-SA 4.0, so check the year chosen, and EOX's terms for its tile service. The map then shows the credit "Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data YEAR)", the tile host goes into the Content Security Policy's `img-src`, and `PRIVACY.md` says the browser asks EOX for the places shown. Sharper imagery that shows aircraft (Google, Mapbox, Esri) needs an API key in the browser, a billing account and the provider's credit, and can't be kept for offline use.
- Flights: tracks or great circles, filterable by year, airline, type. Line weight by how often a route was flown.
- Planned flights (Decided, F5; [31](31-ui.md), "Planned flights"): on Home's and Flights' maps, a planned flight still to come in the period is its great circle drawn dashed, thinner and fainter than a flown route, under the flown routes, and inside the map's frame. Pointing at it says "Planned" with its date, and a click opens it, as for any route. Its own map, on its page, draws the dashed great circle. Statistics' globe and an airport's map draw only the flights counted. A planned flight whose time has passed is drawn as a flown one.
- Every map and globe of flights (Decided (changed), built) draws a track as solid gold wherever positions were received, joining each position to the next, and a stretch with nothing received (a gap: over 10 minutes and 100 km between positions, or over 30 km between an airport and the first or last position) as grey dots, since gold means the aircraft was there. A recorded position is drawn as a gold dot only when it has a gap on both sides, so no line passes through it and it would not show otherwise. Positions on a line are not marked: pointing at the line shows the nearest one. On a flight's own map the great circle is a faint dashed reference.
- Pointing anywhere on the track of a flight's globe (or tapping it, or sliding a finger along it, [31](31-ui.md), "Touch") shows the aircraft's state at the nearest point of it, as Flightradar24 does: the time (UTC, with its date) and the time since takeoff, altitude, vertical speed (from the positions either side within 20 minutes), ground speed, track and position. At a recorded position (within 3px of it), what was recorded there. Between two, as a globe zoomed in on an airport shows them tens of pixels apart, an estimate along the line between them (the time, altitude and speed in proportion, the track turning the short way), with a line saying so and how far apart the two were recorded ("Estimated between two positions recorded 20 s apart"). The line across a gap is not the track's. The flight's type seen from above marks the point (its silhouette, else the usual airliner), turned the way it was going. Pointing at a gap says how long and how far nothing was received, or how far the track starts or ends from its airport (`apps/web/src/lib/trackStatus.ts`).
- Airports: circles sized by visits.
- Sightings: spots and airports with aircraft counts.

## Export: figure

A period's image and video draw only the flights counted, never a planned flight still to come. A planned flight's own image and video draw its great circle.

Scope (requirement F4): a single flight, a date range or year, all flights. Drawn with d3-geo on Natural Earth (public domain), on canvas or as SVG. No map tiles in exports, so there are no tile licensing limits.

Built (`apps/web/src/lib/figure.ts`, `components/FigureDialog.tsx`), from the Share dialog of a flight, a sighting, an aircraft, Flights and Home ("Image", [31](31-ui.md), "Share"): a dialog with a preview of the image as it will be saved, drawn again on every change (its map moving to make room when the statistics come or go), and its choices, kept in the browser for the next image.

Share first (Decided, built): where the browser can hand a file of the chosen format to the system's share sheet (Web Share with files: phones, Safari, Chrome and Edge on most computers, not Firefox on a computer), the dialog is "Share an image" and its first button **Share** makes the file and opens the sheet, with **Download** beside it. Elsewhere it is "Download an image", with Download alone, as before. A browser lets a page open the sheet only for a moment after a press: a file that takes longer to make waits, the dialog says it is ready to share, and the next press of Share sends it without making it again (`lib/download.ts`, `shareFile`).

| Choice | Built |
|--------|-------|
| Scope | One flight; the flights Flights shows, its period with its search and filters; or Home's period, its flights and its spotting places, blue dots sized by the aircraft seen as on Home's map. The whole log with the period "All time". |
| Format | PNG, JPEG, WebP (where the browser can write it), SVG (shapes and text, with the type's files its characters need inside, Source Sans 3 and for Chinese Source Han Sans, so it looks the same on any computer), PDF (one page holding the image as a JPEG, the page the image's size at its resolution: A4, A3 or US Letter for the print sizes). |
| Size | Landscape 1920×1080, square 1080×1080, portrait 1080×1920, A4, A3 and US Letter landscape at 300 dpi (3508×2480, 4961×3508, 3300×2550). The words are laid out for a picture 1200 wide and grow with it, a fifth larger on a square or upright one (a picture at least a quarter wider than tall, US Letter's 11 × 8.5 included, counts as landscape). |
| Theme | Light or dark, the page's to start with: the app's map colours, whatever the page shows now. |
| Airport codes | Only on a map of more than 10 places, where the codes are left out to start with. On, every place's code that has room, smaller than on a map of a few places, the busiest places' first (the flights from and to it, the aircraft seen there). |
| Statistics | Off to start with. On, figures under the map, as the page shows them, in as few rows as fit with the figures shared evenly between them: for a flight its takeoff and landing, time in the air, distance flown (with the great circle), route extension and aircraft; for Flights the flights and their distance, time in the air, longest flight, most flown route and airline; for Home the flights, the aircraft spotted and the figures above its map. Never a private field. |
| Logo | Always: the top bar's mark and name, at the end of the title's line, or at the bottom right without a title. |

The map: Natural Earth at 1:50m (finer than the app's maps, loaded the first time an image is made), the countries' borders in the paper colour. A globe turned to the routes when everything lies within 60° of its centre (a still picture squeezes what is near a globe's edge). Otherwise Equal Earth around them, moved to cover the room the routes leave, or in an upright picture a disc centred on them (azimuthal equal-area, as on phones). At least a region around a short flight. Recorded tracks are drawn as recorded and their gaps dotted, the rest as great circles, in one colour, thinner and lighter as there are more (over 12, over 60). Airport codes while there are at most 10 places, or on a busier map when chosen, each right of its dot, else left of it, and left out where both would cover another or the words. A title and a line of totals. The same drawing at 1200×630, without the words but the logo, is a share link's preview ([32](32-modes-and-sharing.md), "Previews"). Not yet: other projections, colours by airline, year or type, a custom size, and hiding flight numbers and dates.

## Export: video

Built (`apps/web/src/lib/video.ts`, `lib/videoPlan.ts`, `lib/mp4.ts`, `lib/videoContent.ts`, `components/VideoDialog.tsx`), in the browser: "Video" in the Share dialog of a flight, an aircraft (its flights), Flights and Home; not on a share link's pages. Drawn as the images are (the same land, colours, type, title and logo), frame by frame. Nothing is sent anywhere. Shared as the images are: where the browser can share an MP4, the dialog is "Share a video" with **Share** first and **Download MP4** beside it. Making a video takes longer than a press lets a page open the share sheet, so a video made for sharing says it is ready to share and the next press sends it; Download then saves the same file without making it again.

| Video | What it shows |
|-------|---------------|
| A flight | The aircraft seen from above moves along the recorded track, else the great circle, and leaves its line behind: recorded stretches in gold on a paper halo, what was not recorded in grey dots, the great circle in faint dots for reference. An orthographic globe: close on the departure while the aircraft waits at the gate, then widening along the route ahead of the aircraft, the way it actually flew, to the whole route, which it then keeps. Under the map while it flies: time in the air, altitude, ground speed and distance flown, from the recorded positions (the distance scaled to the flight's distance, [Distance](#distance)); altitude and ground speed show a dash across a stretch with no positions. On landing, a ring at the arrival, the aircraft fades, and the flight's statistics (the image's) take the figures' place. Without a recorded track the statistics stay under the map throughout. With the view "Follow the aircraft" the globe stays close on the aircraft instead, a little behind the middle so more of the way ahead shows, as near as lets the ground under it move about 0.6 of the way to the view's nearer edge each second at full speed (at least 120 km to that edge, at most 2,500): continent-wide for a long flight in a short video, closer in a longer one. Once landed it widens to the whole route for the statistics. |
| A period: Flights (its year or all time, with its search and filters), Home (with its sightings), an aircraft's flights | The flights drawn one after another in date order, each from its departure to its arrival over about a second, brighter while drawn, then settling into the image's line. Under the title, the month of the flight being drawn (the day, for a period of a few weeks) and running totals under the map: flights, distance, time in the air, airports, and on Home the aircraft spotted, each spotting place's blue dot appearing on the day of its first sighting and growing with the aircraft seen there. The view starts on the first flights and widens as the flights reach further, ending on the image's framing. At the end the image's statistics replace the totals. |

Timing (`lib/videoPlan.ts`):

- The time is shared out by the flights, not by the calendar: each flight has the same share, a day of spotting half of one, and a little more when weeks pass before the next (up to a month). A busy month takes its time and a quiet half year passes in a moment. A trip's flights are drawn one after another with room to be followed.
- A period opens with 1.6 s on the first flight's region before anything is drawn, and ends with 15% of its length (3.8 to 7 s) to read the statistics. A flight waits 1.2 s at the gate and has 20% of its length (3 to 6 s) after landing.

What keeps it pleasant to watch (Decided):

| Common problem | What the video does |
|---|---|
| Judder, uneven frames | Each frame is drawn at its own time and encoded, not recorded from the screen, and every frame lasts exactly as long in the file. There is no MediaRecorder fallback: a screen recording drops frames whenever the page is busy. |
| A view that sways, jumps or swings back | A period's view only widens, taking in each new place shortly before its flight is drawn. Each move starts and ends at rest, one at a time, longer the further it goes, and a zoom changes scale evenly about the point both views share, so what was shown stays on the screen. A flight's view moves once, keeping everything flown so far and a stretch ahead in view, however far the route strays from the great circle, then holds. Its move is smoothed over a fraction of a second, so it does not jerk when another point of the route becomes the one at its edge. |
| Flickering words and figures | The month under the title names only months with a flight in them and changes at most about once a second, the old one fading before the new one rises in. Figures keep their width (Source Sans 3's are tabular) and the columns are laid out from the widest values, so nothing shifts sideways. Codes beside dots fade in and out. |
| Crawling dashes | Dots and dashes are placed on the ground, not on the screen, so they keep their place as the view moves. |
| Flashes | None: a line's head has a soft glow and a landing a faint ring. |
| Washed-out colours | The file records the colour space the encoder used (BT.709 primaries and matrix, sRGB's transfer, limited range), so players show the colours as drawn. |
| A blank first frame | The first frame has the title, the map and the logo. |
| Hidden places | A spotting place at an airport is always at least a ring wider than the airport's dot. |
| Motion for someone who asked for less | With reduced motion the preview opens paused on its last frame. The file is as chosen. |

| Option | Values |
|--------|--------|
| Size | Landscape 1920×1080, square 1080×1080, portrait 1080×1920 |
| Length | 10 to 120 s. A flight starts at 15 s, a period at 15, 30, 45 or 60 s by how many flights it has. Not kept: it depends on the video. |
| Frames a second | 60 (to start with) or 30 |
| Theme | Light or dark, the page's to start with |
| View | A flight: "Whole route" (to start with) or "Follow the aircraft" |
| Airport codes | A period of more than 10 places: as the image's, each code fading in with its place. Off to start with, when only the codes of a flight drawn long enough to read them show while it is drawn. |
| Format | MP4: H.264 (High, else Main, else Baseline profile, at the level the size and rate need), else VP9 where the browser cannot write H.264 (some phones and Apple's apps may not play it). A browser without WebCodecs (`VideoEncoder`) is told it cannot make videos. |

Size, frames a second, theme, view and airport codes are kept in the browser for the next video. The MP4 is written by `lib/mp4.ts`: the index before the frames (fast start), a key frame every 2 seconds, about a tenth of a bit a pixel. In Chrome on a laptop a 30-second period at 1080p and 60 frames a second takes about 10 seconds to make. A flight's turning globe is drawn once for each still view and copied. Following the aircraft, the map changes every frame and is drawn each time, so the video takes about twice as long to make.

`touchdown render` makes the same videos from the command line, up to 10 minutes long and in 4K, in a headless Chrome with the app's own page ([34](34-command-line.md), "Videos"). Not yet: sound.

## Notes from testing the sources

- FR24 downloads give complete gate-to-gate tracks for flights inside the subscription's history window.
- adsb.lol gives complete tracks over the US and Europe; long oceanic flights only near the coasts (hours-long gaps over the ocean); almost nothing in regions with few community receivers, such as China. No traces were found for dates after mid-November 2025.
- Flights outside both sources stay on great circles unless the user uploads a file.
