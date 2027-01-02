# 25 Photos

The user's own photos of the aircraft they saw and flew on, kept beside the log and shown in the app and on share links (requirement P3). Optional: a user who adds none sees no change, and a sighting never needs a photo.

## Decisions

| Decision | Status |
|---|---|
| The user's photos are kept in the log's storage (Google Drive first, and every other backend, S7), in a `photos/` directory beside the tables. Links to photos elsewhere stay as links (`photo_links`). | Decided |
| Optional. A user who adds no photos sees no change: no `photos/` directory, no extra requests, and the pictures from planespotters.net as before. A sighting or a flight needs no photo. | Decided |
| Photos come in two ways: as an export from the user's photo software (Lightroom first) into a directory on their computer, which the CLI reads (`touchdown photos`), the main way; and from a record's page in the web app. | Decided |
| The photos are assumed not to name their aircraft (Q-PHOTO-REG): the agent reads the registration off each photo, and the photo is matched to the record of that registration that day, which the user made. | Decided |
| Each user chooses the agent that reads their photos, or none (`touchdown agent`); photos are sent to it only once the user allows it. | Decided |
| A photo matched with no doubt (its registration read in full, or a livery and type only one record of that day has) needs no review; the others wait for the user on the Import page, where each photo zooms to its full size. | Decided |
| A photo goes in when it shows an aircraft: seen whole, in flight, at an airport or on display in a museum, or a part of one (its cockpit, its cabin, the view from its window, a detail), each with its kind ([Kinds of photo](#kinds-of-photo)). One of no aircraft is left out and never uploaded. | Decided |
| A photo whose registration was read in full but which no record of that day has is offered a new sighting at the review, filled from the lookups as `touchdown spot` fills one. | Decided |
| The user may give the aircraft on a photo (`touchdown photos --choose`), for one the agent cannot read: the photo is not sent, and its registrations count as read in full, so the same review matches it or offers its new sighting. | Decided |
| When a sighting of that day and place was typed one keystroke off that registration (N529QS for N429QS) and has no photo, the review offers to correct it instead of making a new sighting. | Decided |
| A photo may show several aircraft (three parked side by side, one taxiing past another), and goes with each of their records. Another aircraft counts only when its whole body is in the photo, nose to tail inside the frame: one cut off by the frame's edge, or mostly hidden, is not added. A little of it behind another aircraft (a fin crossing its nose) does not matter. The agent names those it sees; the review places them, and a record's page adds or takes off the others on a photo in the log. | Decided |
| Touchdown keeps three files of each photo: the export itself, as the photo software wrote it, its metadata included; a 2,048 px copy; and a 480 px thumbnail. The copies carry no metadata. | Decided |
| An edited photo is not recognised as the one it replaces: the user points to the edited photo, and it replaces the photo it names (Q-PHOTO-SOURCEID). | Decided |
| Backups hold the photos' rows. A downloaded backup holds their files too when the user asks for them; the daily backups never do. | Decided |
| A full storage stops writing and says so in a dialog, for every write, not only photos. | Decided |
| Each photo has a kind: the aircraft from outside, its cockpit, its cabin, the view from its window, or a detail of it ([Kinds of photo](#kinds-of-photo)). Only a photo of the outside is an aircraft's or a record's picture. | Decided |
| An aircraft has a photo chosen as its picture, its newest until the user chooses one. A flight shows its aircraft's photo, unless another of the aircraft's photos is chosen for it, such as one in the special livery it flew in that the aircraft has lost since ([The aircraft's photo](#the-aircrafts-photo)). | Decided |
| Share links show the photos of the records they show. A whole log's link has an option to show its photos or not, on at first. | Decided |
| Cloudflare's Workers Paid plan ($5 a month) is accepted if share links' photos need it. | Decided |

## Rules for photos

Decided. The same for every user: they are in the agent's prompt (`prompts/photos.md`), in core (`photoLeftOut`, `matchReading`, `matchAircraft`) and in the review, not in a user's settings. A user's own agent rules (`touchdown agent rules`) are for the agent check and do not change them.

**Which photos go in.**

| A photo of… | Goes in? |
|---|---|
| An aircraft seen whole from outside, most of its fuselage in the frame: in flight, on a runway or taxiway, at a gate, or on display in a museum | Yes, of the outside |
| The cockpit, the cabin or its decoration, or the view from a window of the aircraft | Yes, as a cockpit, a cabin or a window view, with the flight the user was on then ([Matching](#touchdown-photos-dir)) |
| A part of an aircraft seen from outside: an engine, the landing gear, a door, a panel, a placard or another detail | Yes, as a detail |
| No aircraft: people, buildings, vehicles, scenery, or a model or a picture of an aircraft | No: left out and never uploaded |
| The camera's own files beside the export, or a photo not exported | Not read: `touchdown photos` is pointed at the export's directory only |

**Which aircraft a photo goes with.**

| On the photo | Goes with its record? |
|---|---|
| Its subject: the largest aircraft or the one in focus, or in a row of parked aircraft with no clear subject the one nearest the middle | Yes |
| Another aircraft whose whole body is in the frame, nose to tail, in front of the subject or behind it, a little of it behind another aircraft (a fin crossing its nose) | Yes, as well |
| Another aircraft cut off by the frame's edge, or mostly hidden behind another aircraft, a vehicle or a building, however much of it shows | No |
| Another aircraft too far off to tell its airline and type (a row of aircraft at distant gates) | No |

**When the user looks.**

| The agent… | At the review |
|---|---|
| Read the registration in full and is certain of it, or knows it from a livery and type only one record of that day has, for the subject and every other aircraft on the photo | Matched with no look; the user can still open it and change it |
| Read part of it, knows it by its livery without being certain, could not read it, or is not certain of another aircraft on the photo | To look at |
| Read a registration in full that no record of that day has | A new sighting is offered: chosen to start with for the subject, offered to add for another aircraft |
| The same, and one sighting of that day and place has a registration one keystroke off it and no photo | Correcting that sighting is offered in place of the new sighting ([The review](#the-review), "Correcting a typo") |
| Saw no aircraft | Left out before the review |

## Getting photos in

### The export

Proposed. A saved export preset in the photo software, used for every session. For Lightroom Classic:

| Setting | Value | Why |
|---|---|---|
| Format | JPEG | Read everywhere. |
| Size | Full size, or a long edge of 4,096 px or more | A registration is a small part of the frame, and the review zooms into the export itself. |
| Metadata | As the user likes | The export is kept as it is, so whatever metadata it carries is kept too: the capture time places the photo. The location, if the camera wrote one, is kept as well (and shown on links); "Remove Location Info" leaves it out. |
| Directory | One directory for each session, or one for every export | `touchdown photos` reads it again and adds only what is new. |

Other photo software works the same way if it writes JPEGs with their capture time.

### `touchdown photos DIR…`

Built. For each JPEG in the directories given:

1. **Read.** The capture time (`DateTimeOriginal` with `OffsetTimeOriginal`, core `readPhotoFacts`); without an offset the photo has no time, and the review places it. Whether the file holds a location, said before anything is uploaded.
2. **Known already.** A photo the log has already is left out: the same export (its name is a hash of its content), or one of the same file name taken at the same instant.
3. **The time a photo was taken, at its place.** A camera may keep another time zone than the place's: daylight saving time not set (an hour off in summer, or after the clocks go back), or home time after a flight (a day off at times, so the photo's records are not found). The instant is right, so the photo's time is given in its place's offset instead, the same instant (core `photoTimeAtPlace`):
   - When no record has the camera's date, but a record within two days of it has an airport whose time puts the photo on that record's date: in that airport's offset, so that day's records are offered to the agent and matched. Records that day at airports of two offsets leave it as the camera has it.
   - Once its record is known (matched, given with `--to`, chosen in the review, or the record whose page adds it): in the offset of the record's airport whenever it differs from the camera's, when the time there falls on the record's date. A flight's airport is its departure, or its arrival for a photo taken once it landed (a cockpit at the gate), where the day it landed counts too. The import does this for every record chosen, so the review's choices get it too.
   - The command says how many photos it dated so. Photos added before are corrected by `touchdown photos times`, written to the inbox as `photoTime` changes for a review.
   - The export's metadata is not changed: the export is kept as it is, and its name in the storage is a hash of its content, which a new time would change. The row's time is what the viewer and every page show. Running it again over the same directory adds only what is new.
4. **The registration and the kind.** The agent reads the registration off each photo and says what the photo shows ([The agent](#the-agent)), with the records of that day in the log, and the flights near the photos' time, to choose from. `--kind KIND` says what every photo shows in its place (`--kind cockpit` for a directory of cockpit photos): the agent is told, and a photo it says shows no aircraft is kept. Without an agent, or without the user's leave, no photo is read, and the review places each one. A photo named with `--choose PHOTO=REG[,REG…]` (given again for more photos) is not sent: the registrations the user gives stand for the agent's reading, the first its subject's and the others those of the other aircraft on it, each read in full and sure (`given`), so it is matched, or offered a new sighting, as below. It is for a photo the agent cannot read, such as an aircraft overhead whose registration is a few pixels high. PHOTO is the export's file name, as for `--picture`.
5. **Matching.** A photo taken on board, a cockpit, a cabin or a window view ([Kinds of photo](#kinds-of-photo)), goes with the flight the user was on then (core `flightsNear`, `matchOnBoard`): the one they had just got off, or were in while it was in the air, and the one they were about to board, of those whose takeoff or landing is within half a day of the photo, by the instant and not the date, so a photo before a departure after midnight, or after a landing the next morning, finds its flight. Of those, the one whose registration the agent read (on a placard in the cockpit), else the one whose type fits what it saw (the same type, or one of its family, whose cockpits look alike, core `typeFits`), else the nearer in time. Sure when the registration was read in full and sure, or when the type fits the flight chosen and no other: the time alone leaves the photo to the review, with that flight chosen to start with. Half a day is generous, as a photo on board is taken within an hour or two of takeoff or landing: it covers a delay the log's timetable times do not show, and a cockpit seen elsewhere on a day of flying is caught at the review. A photo taken on board with no flight that near (a cockpit seen at a museum) is matched as the others are. Every other photo goes to the record of that registration on the photo's day: a sighting first, else a flight on that aircraft that day (core `matchReading`). Sure when the agent was and only one record fits. A registration read in full that no record of that day has gets a new sighting proposed for it (`proposal`): that day, at the airport the user was at when it was taken (core `photoAirport`), its type, model and operator from the lookups as `touchdown spot` fills one (the log, OpenSky's snapshot, adsbdb), one for all the photos of that aircraft that day. The airport is where that day's flights put the user at the photo's time: a flight's departure until it took off and its arrival once it landed, as for a photo from a window at the gate, and between two flights that do not meet, the nearer one's. A flight that landed that day counts, and each flight's takeoff and landing are used, else its timetable times. A photo taken while a flight was in the air, or on a day without a flight with both its times, gets the airport most of that day's sightings were at. `--at AIRPORT` gives the airport instead, for both the new sightings and the agent, when the user says where the photos were taken: after a flight that turned back, say, whose return the log does not have yet. With the new sighting go its aircraft's facts as `touchdown airframes` finds them (OpenSky's snapshot, and Flightradar24 through the user's Chrome with `--fr24`), its serial number and transponder address among them, which the import stores on the aircraft when they fit its records, as a `facts` change would. So one review brings in the photo, the sighting and its aircraft's facts. Each other aircraft whose whole body is on the photo is matched the same way (core `matchAircraft`), with a new sighting proposed for one read in full that no record has (`also`).
6. **Each aircraft's photo.** Only photos of the outside are offered ([Kinds of photo](#kinds-of-photo)). With `--picture PHOTO` (given again for more), each photo named becomes its aircraft's photo. Otherwise, at a terminal, the command asks whether to choose the photo each aircraft with new photos shows, for the aircraft that have a choice to make (two photos or more once these are in). For each it lists the photo shown now and the new ones, and Enter keeps the one shown now, a number takes another, `o` opens them on this computer to look at (the exports, and the shown one's 2,048 px copy from the storage, saved in `data/private/cache/pictures/`), and `-` stops asking (`packages/cli/src/pictureChoice.ts`). Keeping the one shown now chooses it, so a newer photo does not take its place. The choices go in the photos file (`pictures`), made with its import. Asked before the uploads, so the user can leave the uploads to run.
7. **Left out.** A photo the agent says shows no aircraft (core `photoLeftOut`) is not uploaded, and the command lists it. Files an earlier run uploaded for a photo now left out are removed.
8. **Files.** The export as it is, a 2,048 px copy and a 480 px thumbnail, upright, without metadata, and a blurred preview of a few hundred bytes for the row, made with `sharp`. Written to the storage's `photos/` directory first, through the storage interface, after checking they fit: about 4.7 MB a photo for a full-size export. A file that is already there is not sent again. A file that fails is tried three more times; a photo that still fails is left for the next run.
9. **Inbox.** One file, `photos-<date>-<time>.json` (core `PhotosFile`, schema `touchdown-photos`, version 3), with each photo's row and its kind, the photos chosen as their aircraft's pictures (`pictures`, a registration and a photo each: one of the file's, or one in the log kept as it is; a reader that knows none leaves them), the record its subject was matched to and those of the other aircraft on it (`also`), whether each match needs a look, what the agent read or the user gave (`given`, which a reader that knows none shows as read), and each new sighting offered with its aircraft's facts (`facts`, which a reader that knows none leaves). A version 1 file, from before photos of several aircraft, is read as one whose photos show one each, and a file before version 3 as one whose photos are of the outside. Reviewed on the Import page ([The review](#the-review)). A photo this run placed or left out that waits in an earlier photos file is taken out of that file, and a file left with none is removed, so each photo waits in one file: a run over the same photos again gives them as the log is now, and a review that leaves out or discards a photo never removes the files another inbox file names.

What the agent has read is kept on the computer (`data/private/cache/photo-readings.json`, by the photo's name), so a run that stops (a dropped connection, a full storage) does not send a photo twice. A reading made before kinds stands when it says the kind, a photo of no aircraft or of the aircraft seen whole, and one of a part, left out then, is read again for its kind. A reading made before the agent named the other aircraft is read again, unless its photo was left out. So is one made with the records of another day than the photo's day at its place, which happens when a run since has found the camera on another time zone: the agent was shown the wrong records, so what it matched and its note do not hold. Each reading keeps the day whose records it was shown, and one kept before it did was shown the camera's day.

Why the CLI uploads the photos: the site's Google access is `drive.file`, so it sees only files Touchdown made ([12](12-storage-and-sync.md), "Google Drive details"). Photos that Google Drive for Desktop put into the Touchdown directory would be invisible to the app.

Images are read and resized with `sharp` (Apache 2.0, with libvips, LGPL, as a separate library, so Touchdown's licence is unchanged).

### The agent

Built. The agent reads registrations as the agent check reads rows, on the user's computer ([22](22-agent-verification.md)):
- **Chosen by the user.** The agent of `touchdown agent` (claude, codex or none), or `--agent` for one run. Photos go to it only when the user allows it: `touchdown agent photos on|off`, asked the first time at a terminal, with "no" as the default, since it sends the user's photos to the agent's company. When off, no photo is sent, and every photo is placed by hand at the review.
- **Bursts.** Photos taken less than 30 seconds apart are one burst, most often of one aircraft, and go in one call; short bursts of one day share a call. The registration is often readable on only some of a burst's frames, so the agent may give a frame the registration it read on another, saying so.
- **Sent.** A copy 1,568 px on the long edge with no metadata, and the day, the airport the photos were taken at (as for a new sighting, under Matching), that day's records and the flights near the photos' time (registration, airline, type, and whether the user flew on it), and the kind the user gave with `--kind`. Nothing else: no file names, no notes, no other records. An aircraft the agent found but could not read is sent again as a close-up cut from the export.
- **Answer.** For each photo: whether an aircraft is its subject, its kind ([Kinds of photo](#kinds-of-photo)), the registration and how it was known (read in full, read in part with one record fitting, known by its livery and type, or not), whether it is sure, the airline and type it sees (inside, from the cockpit's layout or the cabin's shape), where the aircraft is in the frame, a note, and, for a photo of the outside, the other aircraft whose whole body is in the photo, each with its registration, how it was known, whether it is sure, and its airline and type. An aircraft cut off by the frame's edge, mostly hidden behind another aircraft, a vehicle or a building, or too far off to tell its airline and type is not one of them; one a little overlapped by another aircraft is. With no clear subject (a row of parked aircraft), the one nearest the middle is the subject. These are suggestions, checked against the day's records and confirmed at the review.
- **Locked down** as the check is: no tools, the image passed in the request (Claude Code in a streamed message, Codex as files it is given), in an empty folder that must stay empty (Q-AGENT-IMAGES).
- **Cost.** One call for up to 8 photos, so a day of 200 photos is about 25 calls, which the CLI says before it starts.

### The review

Built. A photos file waits on the Import page like any inbox file, with how many photos it holds. Its review (`components/PhotoReview.tsx`, `PhotoAircraft.tsx`):
- **Tiles.** Each photo is a tile under the day it was taken: the photo, the registrations of the aircraft it goes with, and their airline and type ("2 aircraft" for more than one). A photo of another kind than the outside says which ("Cockpit", [Kinds of photo](#kinds-of-photo)). A subject known only in part or by its livery says so ("By livery"). A photo still to place says "Not placed" over what the agent read ("No registration read · Delta Air Lines · Boeing 757-200"), and one left out says so and steps back. Each line is one line, so the tiles keep one height.
- **To look at** first: the photos the agent did not place with no doubt, the subject or any other aircraft on it. **Matched** below, smaller: the subject and every other aircraft sure. A photo stays in the section it started in whatever is changed.
- **Choosing.** A tile opens the photo in the viewer ([Viewing](#viewing)), where it zooms to the export and its aircraft are chosen, the photos following one another with the arrow keys. Under the photo: what the agent read ("N123AB, as you gave it." for one given with `--choose`), its note, the time and file name; the aircraft chosen as chips, each with a button to take it off; the aircraft the agent saw and did not choose, as chips to add with one press (another aircraft not sure enough, or one for which a new sighting is offered); and "Add an aircraft", a list of the new sightings offered that day, that day's records and the flights near the photo's time, which, longer than eight, opens with a field at its top that narrows it to those holding what is typed: part of a registration, an airline or a type. "Leave out" leaves the photo out: its aircraft stay where they were, dimmed and out of reach, and the note "Left out. Its files leave your storage when you import." takes their label's place, so nothing on the screen moves. "Put back" brings back the aircraft it had, or what `touchdown photos` chose for it when it had none.
- **Correcting a typo.** A registration typed in a hurry is more likely than a second aircraft so like it that no photo shows. So when a new sighting is offered for a registration read in full, and one sighting of that day has a registration one keystroke off it (one character changed, added or left out, or two side by side swapped, core `registrationsClose`), at the same airport when both say one, with no photo of its own or linked and none of the file's photos matched to it, the review offers to correct that sighting instead (core `photoFixes`). The chip reads "N429QS · Corrects N529QS · Embraer Phenom 300 · NetJets", and the reading under the photo says why. Two such sightings offer the new sighting, with both corrections in "Add an aircraft" under "Corrections offered". The correction sets the sighting's registration to the one read, its type, model and airline to what the lookups know of that aircraft, as `touchdown edit` would, and puts the photo with it. A photo given the new sighting of that registration goes to the corrected sighting too, so the import never makes both. The sighting as it is stays among the day's records, for a user who did see both.
- **The kind.** "Kind of photo", a select beside the viewer's buttons, changes what the photo shows. A photo taken on board with no flight chosen has the flight the user was on then (core `flightsNear`) among the chips to add. Only a photo of the outside can be made its aircraft's photo. The import gives each photo the kind chosen, and a photo still to place waits in the file with it.
- **To start with**, a photo has its subject's record, or what is offered for its subject (the correction, else the new sighting), and the other aircraft matched with no doubt. The first aircraft chosen for a photo still to place goes to the photos after it in the same burst that are still to place, saying so.
- **The aircraft's photo.** In the viewer, "Make it the aircraft's photo" chooses the photo for its subject, the first aircraft chosen for it, and the tile says "The aircraft's photo". The choices `touchdown photos` made start the review. The import makes each aircraft's chosen photo its picture ([The aircraft's photo](#the-aircrafts-photo)), and a choice among the photos still to place waits with them in the file.
- **Kept.** The choices are kept in this browser, by the file's name, until the import, so a reload or a closed tab loses none.
- **Import** adds each photo placed once for each of its aircraft, corrects the sightings chosen for correction, and makes the new sightings chosen, once each, as one import the Import page's history can undo, sightings and corrections included (each row it touches keeps its version before); the import counts photos, not rows. The photos still to place stay in the inbox file, which is written again with them alone; the files of the photos left out are removed from the storage. A file with nothing left goes with its import, as other inbox files do.
- **In the terminal.** `touchdown review` reviews a photos file the same way, with the same choices to start with (core `firstPicks`, `photoSure`, `photoSuggestions`) and the same words (`@touchdown/core/view` `photoReadingText`): each photo to look at with what the agent read, its kind when it is not the outside, and its aircraft, kept with Enter, changed by registration (`+` adds the aircraft seen and not chosen), left out with `-` or left to place later with `?`, or with `--choose PHOTO=REG[,REG…]` and `--leave-out PHOTO`, and its kind with `--kind PHOTO=KIND`. A registration typed there is looked for among that day's records and the flights near the photo's time. The registration read names the correction offered for it, as it would the new sighting (core `photoFixes`). `--sure` imports only the photos matched with no doubt and leaves the others in the inbox for a review on the Import page. It cannot show the photos: their exports are on the computer that ran `touchdown photos` ([34](34-command-line.md), "Reviewing").

### Adding photos in the web app

Built. A saved sighting's page, and a flight's once the log keeps photos, has a Photos section with "Add photos": photos from the device are added to it as `touchdown photos` adds them, as photos of the outside until the viewer gives them another kind. A JPEG is kept as it is, with its metadata; another format is kept as a full-size JPEG. The copies are made in the browser. It needs the storage: in Local mode, or while the storage cannot be reached, the section says so. No agent is involved, since the user chose the record. The command line does the same with `touchdown photos FILE… --to REF`, through the inbox and a review.

## Kinds of photo

Decided, built. Each photo says what it shows, so a record's or an aircraft's photos can be narrowed to one kind, and the Photos page can list every cockpit the user has been in.

| Kind | Shows |
|---|---|
| Outside | The aircraft seen whole from outside: in flight, on a runway or taxiway, at a gate, or on display in a museum. Every photo from before kinds is one. |
| Cockpit | The flight deck. |
| Cabin | The seats, the galley, a screen, the cabin's decoration. |
| Window view | Seen from a window of the aircraft: the wing, an engine, the ground or the clouds. |
| Detail | A part seen from outside, up close: an engine, the landing gear, the tail, a door, a placard. |

- **One kind for a photo.** A photo of several aircraft is one row for each of their records, and every row has its kind, so a change of kind changes them all (core `setPhotoKind`). The viewer's "Kind of photo" changes it, and `touchdown photos kind KIND PHOTO…` writes the same as `photoKind` changes to the inbox, for a review ([34](34-command-line.md)).
- **Pictures.** Only a photo of the outside is shown as an aircraft's or a record's picture ([The aircraft's photo](#the-aircrafts-photo)). A photo chosen as a picture and later given another kind is passed over, and its choice is kept, as when it is taken off the aircraft's records.
- **Missing photos.** A sighting with photos of other kinds alone is still without a photo ([Missing photos](#missing-photos)): a cockpit seen at a museum does not stand in for the photo of the aircraft.

## In the log

Built, schema version 11, version 13 for the chosen photos and version 14 for their kinds. A child table, synced like the others:

**photos**: `ownerTable` (enum `flights`, `sightings`), `ownerId` (id), `file` (text; the start of a SHA-256 of the export, so its files are `<file>.jpg`, `<file>-2048.jpg` and `<file>-480.jpg`), `width`, `height` (integer; the export, upright), `bytes` (integer; the three files together), `takenAt` (datetime), `source` (text; the export's file name), `preview` (text; a blurred copy of a few hundred bytes, as a data URL), `position` (integer; the order on its record), `kind` (enum `outside`, `cockpit`, `cabin`, `window`, `detail`, schema version 14; empty on a row from before, which is of the outside).

- A photo of several aircraft is one row for each of their records, all naming the same file. Taking it off one record leaves it on the others; its files stay while any row names them.
- Deleting a record removes its photos' rows with it; undoing an import that made a record removes them too. Two devices adding one export to one record make one row (reconcile).
- `sightings.photoCount` stays as it is: how many photos the user took, as their sheets record it, not how many are stored.
- `photo_links` stays, for photos the user keeps elsewhere.
- `airframes.picture` and `flights.picture` (text, schema version 13): the `file` of the photo chosen as an aircraft's picture, and of the one a flight shows in place of its aircraft's ([The aircraft's photo](#the-aircrafts-photo)).

## Storage

Built:
- **Where.** `photos/` in the Touchdown directory, a file area beside `inbox`, `attachments` and `backups` ([12](12-storage-and-sync.md), "Backend interface"). Sync never lists it and never reads from it: only the rows sync, so a log with thousands of photos opens and syncs as fast as one without.
- **Names.** A file's name holds a hash of the export's content, so a file never changes under its name and can be cached for good. An edited photo gets new files and new names.
- **Order of writing.** The files go up before their rows. A row whose file is missing (removed by hand, a restored backup) shows a grey frame saying the photo was not found.
- **Removing.** A photo left out in the review has its files removed at once. A photo removed from its record keeps its files until the user removes the unused ones (Decided, built): Settings › Data › Unused photo files, or `touchdown photos unused --remove` ([34](34-command-line.md)), both with core's `unusedPhotos`. Other devices and the command line may be adding photos at the same moment, so a photo's files count as unused only when nothing could still come to name them:
  - no photo row of the log names the photo, live or taken off its records in the last 30 days (so undoing that brings it back whole), and no aircraft or flight has it as its picture;
  - no file waiting in the inbox names it, read as text, so a file of any kind or version keeps the photos it names;
  - every one of its files was written more than 7 days ago, so an upload whose photos file or rows are still on their way is left. `touchdown photos` writes a photo's small copy again when the photo is already in the storage, so a photo put in a new photos file counts as new;
  - the inbox is read before the log is synced, and an import sends the photos' rows before its photos file stops naming them, so a photo imported elsewhere meanwhile is named by one or the other;
  - nothing is looked at when an inbox file or a table file cannot be read, or when the log holds no photo rows though the storage holds photos' files. Just before they are removed, the files are looked for again, and only those still unused go. Daily backups keep photo rows, not files, so a photo restored from an older backup whose files were removed shows as a grey frame.
- **Space.** About 4.7 MB per photo with a full-size export, so 1,000 photos take about 4.7 GB. (Proposed: Settings › Data shows the photos' total.)

## Full storage

Decided, built (step 1 of the [Build order](#build-order)):
- **Every write.** Tables, tracks, inbox files, the files kept with imports, daily copies and photos. A full Google Drive stops sync for everyone who uses one, not only users with photos, so this came first.
- **One error for every backend.** Each file adapter reports a full storage the same way, `StorageFull` (`packages/storage/src/errors.ts`): Google Drive answers 403 with `storageQuotaExceeded`, the browser's local directory throws `QuotaExceededError`, and the CLI's gets `ENOSPC` or `EDQUOT`. A refused write leaves the file as it was. A new file the browser made empty before the refusal is removed again, as an empty `manifest.json` would stop the log from opening.
- **The dialog** (`FullStorageDialog`). It opens once, at the first write refused, and again only after a sync has gone through. It says the storage is full, that the changes are kept in this browser and sent once there is space, and how to make space: for Google Drive, that Gmail and Google Photos share the space, with Manage storage (Google One's storage page); for a directory, the disk that holds it. **Try again** syncs again, and the dialog says so when the storage is still full. **Not now** closes it.
- **Until there is space** the masthead says "Storage full" and a bar under it says the storage is full, with Try again. Sync tries again on Try again, every few minutes and when the tab comes back into view (after making space in another tab), not after each edit.
- **Before it is full.** When sync starts, the app asks the storage for its free space (Drive's `about` request, `storageQuota`). Below 500 MB, a bar says how much is left, once: its Got it is kept in this browser, and the bar comes again only after the storage was seen with more. A local directory cannot say in a browser, so it has no warning.
- **The CLI.** `touchdown photos` adds up the files it is about to upload and stops before uploading any when they would not fit, saying how much space they need. Every other command reports a refused write as the storage's own words: "The storage is full, so Touchdown could not write to it. Make space in it, then try again." What `touchdown review` could not write waits on the computer for its next run, as after any refused write.
- **Daily copies.** A copy refused for space is skipped and tried at the next sync, as a copy left for later is.
- **Share links** only read, so a full storage does not stop them.

## Viewing

Built:
- **Reading.** The app reads a photo through the storage interface (from Google Drive with sync's own access), only when it is on screen, six at a time. The row's preview shows, blurred, until it is in (`lib/photos.ts`). A photo that could not be read (the storage not connected yet, a request that failed) is asked for again after 1.5, 4, 10 and 30 seconds, and when the browser comes back online.
- **Kept in the browser.** Up to 300 MB of photos are kept in the browser, the least recently viewed dropped first, so a photo seen once opens at once and offline.
- **Made smaller.** A copy shown at less than half its size, such as the 2,048 px copy in a card, is halved in the browser, at exactly half each time, until a further half would no longer cover its box (`halvings`, `lib/photos.ts`). The browser draws what is left. Shrinking a photo three or four times over in one step, a browser skips pixels, so thin lines come out broken and edges stepped.
- **Where.** A sighting's page and a flight's (their photos, and Add photos; a flight's once the log keeps photos, so a user with none sees no change); an aircraft's page (its photos, newest first, the aircraft's photo among them in its place); and wherever a record's or an aircraft's picture is shown (Home, a flight's page, the special livery band), the picture [The aircraft's photo](#the-aircrafts-photo) gives, before planespotters.net's. A record without photos shows planespotters.net's as before. (Proposed: a thumbnail in the Spotting list.)
- **Kinds.** A Photos section whose photos are of two kinds or more has chips over them: "All" and each kind with its count, one at a time, held with the page (docs/31, "Going back"). In the viewer, "Kind of photo" changes a photo's kind on every record it goes with (core `setPhotoKind`). The viewer keeps the photos it opened with, so one given another kind stays until it closes.
- **Full screen.** A photo opens over the page in the viewer (`components/OwnPhotos.tsx`), fitted to the screen, with the next and previous photos of the record. The export itself is read as soon as the photo opens, and takes the place of the 2,048 px copy once it is in, so the viewer shows the photo as it was exported. The storage is read six files at a time, and the viewer's two go before every other file still waiting, beside the six (`lib/readQueue.ts`): a thumbnail is read only as it comes within a screen's height of the screen, but a review of hundreds of photos still asks for many, and the photo being looked at would otherwise wait behind them as a blur. The wheel, a pinch, a double click or tap and the + and − keys zoom, and a drag moves it. A trackpad's pinch comes as the wheel with Ctrl held in most browsers, and as gesture events in Safari, which the viewer takes too: otherwise Safari would zoom the page, the fitted photo made larger instead of the export shown.
- **Details.** As a photo site's photo page lists them, beside the photo (a sheet over its foot on a phone), open at first on a wide screen and as the user last left them after that: each aircraft on it, by registration over its airline and type, with its serial number and where it was seen or flown; then when it was taken, the camera, lens, focal length and exposure (shutter, aperture, ISO), the photographer and copyright the export names, its size and its file, and who took it ("Your photo", "Photo by Sam"). The camera's details are read from the export's metadata in the browser (core `readPhotoFacts`, `@touchdown/core/view` `photoCameraDetails`), never the place it was taken. `touchdown photos show PHOTO` prints the same.
- **Download.** The viewer's download button, and one at the end of the details, save the export as it is, under its own file name. Where the browser can hand a photo to the system's share sheet (phones, and some browsers on a computer: `navigator.canShare` with a file), a share button beside it sends the same file. A browser opens the share sheet only inside the press itself, so the file is made as soon as the export is read, and until then the button shows the turning loader. Closing the sheet without choosing is no fault, and a share that fails says so in a toast. On a record's page the viewer can make a photo the first one, or remove it from the record, and lists the other aircraft on it ("Also in this photo") as chips, each with a button to take the photo off that record, with "Add an aircraft" to put it with another record of that day. An aircraft's page names the other aircraft on a photo under its time. The command line has each of these: `photos list REF` and `photos save PHOTO…` (a copy from the storage to look at), and the viewer's changes as change files for a review, `photos link PHOTO REF…`, `photos unlink PHOTO [REF…]`, `photos first PHOTO [REF]` and `photos picture PHOTO [REF]` ([34](34-command-line.md)).

## The Photos page

Decided, built. Every photo of the user's own in one place, to find them across records: the cockpits the user has been in, a year's photos, an airline's or a type's. `/photos`, from the More menu once the log has photos ([31](31-ui.md), "Photos"):

| Part | What it does |
|---|---|
| The list | Each photo once, whatever the number of aircraft on it, newest first under the day it was taken (core `photoList`) |
| Search | The aircraft's registration, airline and type, the flight and its airports, the kind and the file name, read as every search is |
| Kind | Chips: "All" and each kind the search and the year leave, with its count |
| Year | Once the photos span two years |
| The viewer | "Kind of photo", and the aircraft on the photo, each opening its record |

`touchdown photos list` without a record lists the same, with `--kind`, `--year` and `--search` (core `shownPhotos`).

## The aircraft's photo

Decided, built. An aircraft has one photo shown for it, chosen by the user: its newest until one is chosen. A flight shows that photo too, unless the user chooses another of the aircraft's photos for it. An aircraft repainted since it was flown keeps its photo in the new livery, while the flight shows one in the special livery it flew in.

| What | Its picture |
|---|---|
| An aircraft | The photo chosen for it (`airframes.picture`) while that photo is still one of its records' photos of the outside, else its newest of the outside. |
| A flight | The photo chosen for it (`flights.picture`), one of its aircraft's of the outside from any of its records; else its own first photo of the outside; else its aircraft's. |
| A sighting | Its own first photo of the outside, else its aircraft's. |

Only photos of the outside ([Kinds of photo](#kinds-of-photo)) are pictures, and only they are offered to choose from: a cockpit or a cabin never stands for the aircraft.

A choice that no longer fits is passed over and kept: a photo taken off the aircraft's records, one given another kind than the outside, or a flight moved to another aircraft, shows the next in the table. Two aircraft merged keep the photo chosen for either, the kept one's first (core `mergeAirframes`, and the identity resolver's merge, which fills every empty column).

Choosing (core `setPicture`, `pictureChoices`, `pictureFor`, `aircraftPicture`):

| Where | How |
|---|---|
| An aircraft's page, a sighting's page | In the viewer, "Make it the aircraft's photo" on a photo of an aircraft with two photos or more, and "The aircraft's photo" on the one it shows. Choosing moves no photo: an aircraft's photos stay newest first. |
| A flight's page | "Choose the photo" beside the aircraft's heading, when its aircraft has two photos or more, opens them in the viewer at the one shown: "Show it for this flight" on the others, and on the one shown, "Shown for this flight" or "The aircraft's photo", with "Show the aircraft's photo instead" when one was chosen for the flight. |
| Photos coming in | `touchdown photos` asks, or takes `--picture PHOTO`; the Import page's review and `touchdown review` (also `--picture PHOTO`) choose too ([`touchdown photos DIR…`](#touchdown-photos-dir), [The review](#the-review)). |
| The command line | `touchdown photos picture PHOTO [REF]` (REF an aircraft, a flight, or a sighting for its aircraft; without it, the one aircraft on the photo) and `touchdown photos picture --clear REF`, written to the inbox as a `picture` change for a review. `photos list REF` names the photo each shows, and why. |

A flight's or a sighting's share link shows the picture the app shows for its record, also when it is a photo of another of the aircraft's records ([Share links](#share-links)).

## Missing photos

Built. A sighting is without a photo when it has none of the user's own of the outside ([Kinds of photo](#kinds-of-photo)) and no link to one kept elsewhere (`photo_links`); one whose photo count says none was taken (0) is not, as nothing was missed (core `sightingsWithPhotos`, `photoMissing`). Once the log has a photo or a link (core `usesPhotos`), so a user who keeps none is not told about them:
- **Spotting.** The list's Photos filter shows the sightings without a photo, those with one, or both. It does not show on a share link, which does not hold the owner's photos as the owner does.
- **The command line.** `touchdown sightings --no-photos` (or `--photos`) lists them, with a Photos column of each one's own photos, and `touchdown sessions` has a column with how many of each day's sightings are without a photo ([34](34-command-line.md), "Reading").

## Share links

Built:
- **Content.** A link's content includes the photo rows of the records it shows: a flight's or a sighting's own, an aircraft's flights' and sightings', and every record's on a whole log's link while its photos are on (core `shareContent`). The server reads `photos` for every kind ([32](32-modes-and-sharing.md), "What the server reads").
- **The record's picture.** A flight's or a sighting's link also carries the picture the app shows for its record (`picture`), chosen as the app chooses it ([The aircraft's photo](#the-aircrafts-photo), core `pictureIn`, shared by the app and the server). It may be a photo of another of the aircraft's flights or sightings, which the link does not show: only its file, its size and its blurred preview are sent, nothing of that record. To find it the server reads the log's flights and sightings for both kinds. An aircraft's link and a whole log's carry the records themselves, so their pages choose it from the photos they hold.
- **The option.** A whole log's link shows its photos unless the owner turns them off in Share ("Show your photos on the link"); the server keeps the choice with the link (`shares.photos`).
- **The files.** `GET /p/<id>/photos/<file>`, part of the link's content as its tracks are, and nothing else: the server sends a file only when a photo row in the link's content names it, or its record's picture (core `sharePhotos`), reads it from the owner's storage with the owner's key, and passes it through without changing it, so the export keeps its metadata. A name not in the content answers as one that does not exist. `Cache-Control: public, max-age=31536000, immutable`, and the files are kept in Cloudflare's cache in each data centre, so a photo is read from the storage about once per data centre. What a link may send is kept a minute in each instance, so a page of thumbnails reads the log once.
- **Limits.** Photos have their own allowance per address, 600 a minute, beside the 120 for the rest of `/p/`. Each photo shown is one request to the Worker, against the free plan's 100,000 a day; the visitor's browser keeps it, so a second visit costs nothing. The Workers Paid plan (10 million requests a month) if needed. A request makes 2 or 3 calls (the Drive access, usually cached, and the file), far under 50.
- **Private mode** has no links, so its photos never pass through the server.

## Backups

Decided, built: a backup holds the photos' rows, and a downloaded backup their files too when asked.
- **Why not always.** A log of 1,000 photos makes a backup with the files gigabytes instead of under 1 MB. The daily backups ([12](12-storage-and-sync.md), "Daily copies") are kept for years, so they never hold the files.
- **What is in a backup.** The `photos` rows, like every table. Restored, they show their photos while the files are still in the storage, and a grey frame where a file is gone.
- **With the photo files.** Settings, Data, Backup has "Include the photo files (N photos)", off to start with and shown once the log has photos in a storage. Checked, "Export a backup" adds each photo's export as it is, metadata included, under `Touchdown/photos/` as the storage lays it out (not the two copies, which are made again from it). `touchdown backup --photos` does the same. A photo whose file the storage no longer has is left out and named.
- **Written as it is read.** Such a file can be gigabytes, so it is never held whole (core `writeBackup`, `zipfile.ts`): each photo is read from the storage and written on, in a zip with ZIP64 records once it passes 4 GiB. The web app saves it straight to a file where the browser can (`showSaveFilePicker`, Chrome and Edge), else gathers it in parts the browser keeps on disk. The command line writes the file as it goes, readable only by the user, and removes it again if the writing fails. The export button shows "Adding the photos, 12 of 300…".
- **Restoring.** "Restore from a local backup" reads a backup by its parts (core `readBackupFrom`): the tables, then the list of the photos' files, so one of gigabytes restores too. The files the storage lacks go back there, each with its 2,048 px and 480 px copies made again (`putBackPhoto`, `lib/photos.ts`), before the page reloads. A file that does not go back leaves its row with a grey frame.
- **The photos' own backup** is still the originals in the photo software, and the exports in the storage. (Proposed: when files are lost, `touchdown photos DIR` over a fresh export puts the files back for the rows it recognises by their names, with no new rows.)

## Privacy

Built, in `PRIVACY.md`: the photos are in the user's storage. The export is kept as it is, with its metadata, the place it was taken included when the file has one, and a link sends it as it is; the copies carry none. Touchdown's server only passes a shared record's photos, and the photo of its aircraft that a flight's or a sighting's link shows, to someone who opens its link, and Cloudflare's cache keeps them for a time. A photo is sent to the agent only when the user allows it, as a copy without metadata.

## Build order

1. Full storage: the error, the dialog and the warning (needed without photos too). Built.
2. The `photos` table, the `photos/` area, and viewing in the app. Built.
3. `touchdown photos DIR`, with the review on the Import page. Built.
4. The agent reading registrations, the main way photos are matched. Built.
5. Share links. Built.
6. Adding photos in the web app. Built, on a sighting's page.
7. Proposed, later: a thumbnail in the Spotting list, removing a removed photo's files after 30 days, the photos' total in Settings, and putting lost files back from a fresh export.
