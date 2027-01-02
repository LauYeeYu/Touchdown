# 12 Storage and Sync

Where each user's data lives, how it is stored, and how devices stay in sync (requirements S1–S8, U1–U2). The data modes (Standard, Private, Local) are in [32](32-modes-and-sharing.md). The tables themselves are defined in [10](10-domain-model.md).

## Decisions

- One schema for every backend. Storage code is generic: it works on schema-defined tables and rows, never on hand-written file formats. (Decided)
- No central database by default. Each user's data lives in storage the user owns. (Decided)
- First backend, in the user's Google Drive: **JSON tables**. A **SQLite file**, as the user's choice, comes later and is not scheduled: it would not open the app faster ("File backend: SQLite file"). (Decided)
- Later backends: local SQLite file, Postgres / Supabase, Cloudflare D1. The interface is designed for them now; they are built later. (Decided)
- Google Drive is the first backend, not the platform (S7). Everything that reads or writes the user's data goes through the backend interface below, so it works on every backend: sync, the CLI's inbox, the agent check hand-off, import attachments, and anything added later. No feature relies on what only one service offers, such as Drive's file sharing or Drive for Desktop. Google's own APIs are used only where a Google product is the subject: importing a Google Sheet, exporting to Google Sheets. (Decided)
- Three data modes ([32](32-modes-and-sharing.md)): Standard (recommended; the server keeps an encrypted key to the storage, for sync and share links), Private (the server keeps nothing) and Local (this browser only, with the manual-file adapter). (Decided)
- CSV import/export always works, whatever the backend. (Decided)
- The browser always keeps a full local copy (IndexedDB), so the app works offline and loads fast. (Decided, built: the app's own files are kept by a service worker, [30](30-architecture.md), "Offline")

## Layers

```
UI
 │
Repository            typed, schema-aware API used by the app (get, query, save, delete)
 │
Local store           IndexedDB in the browser; the app always reads and writes here
 │
Sync engine           row-level merge, pending queue, conflicts
 │
Backend               one of:
 ├─ file backends     JSON tables | (later) SQLite file
 │    └─ file adapter Google Drive | local folder | manual file
 └─ server backends   (later) Postgres / Supabase | Cloudflare D1 | local SQLite via CLI
```

The UI never talks to a backend. All edits go to the local store first and the sync engine pushes them.

## Local store (browser)

Decided:

| Item | Rule |
|---|---|
| Layout | IndexedDB database `touchdown-<account id>`, one per account, so people sharing a browser never see each other's logs ([33](33-accounts-and-sign-in.md), "The browser's copy"); `touchdown` from before accounts existed. Store `rows`: one record per row, keyed by table and row key. Store `trackPoints`: one record per track, holding that track's point rows in sequence order. A track's points are always replaced together, and IndexedDB pays a fixed cost per record, so this reads about five times and writes about seven times faster than one record per point. The rows are the schema's rows either way. Store `outbox`: edits waiting for the tab that writes the copy (see "Tabs"). Store `meta`: the connection, sync's position and queue, and the copy's epoch. |
| Saving | The rows, sync's position and queue, and the outbox are written in one transaction. A reload never finds a position that covers rows not saved, or an edit saved without its queue entry. |
| Changing the layout | A layout change is a database version upgrade, run in one transaction. It checks the converted records against the original rows (every row, every column, every value) before removing the originals; if anything differs, the upgrade fails as a whole and the old layout stays as it was. Version 2 moved track points to one record per track; version 3 added the outbox. A tab still open on an older version is told the database changed, and reloads. |
| Memory | Every row is loaded into memory when the app opens ([30](30-architecture.md)): about 240 bytes per track point, so about 0.2 MB per recorded track; flights and sightings are small. |
| Keeping it | Once the log has records, the app asks the browser for persistent storage, so the browser does not clear it when the disk runs low. Chrome decides without asking; Firefox asks the user. Settings shows whether the browser agreed. |
| Signing out | Once every change has synced, signing out removes the browser's copy ([31](31-ui.md), "Signing out"). |

## Tabs

Decided, built (`apps/web/src/data/tabs.ts`, `app.ts`). The tabs of one browser share its copy of the log, so a second tab opens from the copy, not from the storage, and every tab shows the same log.

- **One tab writes the copy and syncs.** It is the first tab to hold a Web Lock named after the database. When it closes, the next tab waiting takes the lock: it reads the copy again for anything it missed, then starts sync.
- **The other tabs** read the copy when they open and show the writing tab's sync (its state, the masthead, Settings). One that opens on a copy without the log's tables (the first download not that far yet; it knows from the saved position) waits on the loading screen until the writing tab has them, or says why it cannot. Their edits show at once; each is saved to the outbox, one record per row or track (the row as it was before the first edit not taken yet and as it is now; a track's points), and the writing tab is told on a BroadcastChannel.
- **The writing tab takes the outbox** into the copy and sync's queue in one transaction, removing each record only if it was not written again meanwhile. A row it changed itself since the other tab read it is merged field by field, as two devices' versions are. Until sync has started (or while it waits for the user), the records stay in the outbox, so sync sends them once it starts.
- After each save, the writing tab tells the others which rows and tracks it saved; they show them. A tab's own edits not taken yet stay as that tab made them.
- "Sync now", and the click that signs in to Google or allows the folder again, work in any tab: the click happens there, and the writing tab syncs.
- **Replacing the copy** (restoring a backup, deleting the data in this browser, changing the storage) gives the copy a new epoch, in the same transaction. A tab that finds another epoch when it saves writes nothing and reloads; every other tab is also told to reload. Signing out deletes the database, and the other tabs reload.
- Each open tab holds the whole log in memory, as one tab does ([30](30-architecture.md)).
- Browsers without Web Locks or BroadcastChannel (from before 2022): every tab writes the copy and syncs, as before.
- **A newer version of the app** opening the browser's database in another tab (after a deploy that changes the database) closes this tab's copy: the tab writes the edits it has not written yet, for up to two seconds, then reloads into the new version.

## Backend interface

Every backend implements the same row-level interface. Built in `packages/storage` (`src/types.ts`); the server backends' `id` values come later:

```ts
type StoredRow = Record<string, unknown>;   // a schema row, system columns included, validated by the schema
type FileArea = "inbox" | "checks" | "attachments" | "backups" | "photos";   // files kept with the log, never listed by sync

interface Backend {
  id: "json_tables" | "sqlite_file";          // later: "sqlite_local" | "postgres" | "d1"
  kind: "file" | "server";
  open(): Promise<{ schemaVersion: number; created: boolean }>;  // create, or report the stored version
  pull(cursor: Cursor): Promise<{
    tables: Map<TableName, StoredRow[]>;     // every row of each table changed since the cursor
    changedTracks: string[]; tracks: string[]; problems: string[]; cursor: Cursor }>;
  push(items: { table: TableName; row: StoredRow; replaces: string[] }[]):
    Promise<{ written: string[]; present: string[]; conflicts: string[] }>;
  readTrack(trackId: string): Promise<StoredRow[]>;             // a track's points, replaced as a whole
  writeTrack(trackId: string, points: StoredRow[]): Promise<void>;
  listFiles(area: FileArea): Promise<FileInfo[]>;                // the CLI's inbox, check hand-off, import sources
  readFile(area: FileArea, name: string): Promise<Uint8Array | null>;
  writeFile(area: FileArea, name: string, data: Uint8Array): Promise<void>;
  removeFile(area: FileArea, name: string): Promise<void>;
  spaceUsed(): Promise<SpaceUsed | null>;                      // the space the log takes; null where it cannot say
}

interface SpaceUsed {
  byDir: Record<string, number>;          // bytes below each directory at the Touchdown directory's top ("" for its own files)
  storage?: { used: number; limit: number | null };   // the whole storage: a Google account's
}

interface FileAdapter {                                         // used by file backends only
  list(path: string): Promise<FileInfo[]>;                      // name, version, and where the storage says, when written and size
  read(path: string): Promise<{ data: Uint8Array; version: string } | null>;
  write(path: string, data: Uint8Array): Promise<{ version: string }>;  // throws StorageFull when there is no space
  remove(path: string): Promise<void>;
  freeSpace?(): Promise<number | null>;                         // bytes left, where the storage can say (Google Drive)
  spaceUsed?(): Promise<SpaceUsed>;                             // every file below the Touchdown directory
}
```

- File backends implement `pull`/`push` by reading whole files through a file adapter, merging, and writing them back.
- Server backends implement them with SQL: `pull` selects rows with `updated_at` after the cursor; `push` uses conditional writes (`UPDATE … WHERE id = ? AND rev = ?`) so the database itself detects conflicts.
- File areas (`inbox`, `checks`, `attachments`, `backups`, `photos`) are folders in file backends (built) and would be a files table (or the provider's file storage) in server backends, so the CLI's inbox and the agent check hand-off work the same on every backend.
- Validation runs on both sides of every backend: rows that do not match the schema are rejected, never stored.
- A full storage (built, [25](25-photos.md), "Full storage"): every adapter reports a write refused for lack of space as one error, `StorageFull` (`packages/storage/src/errors.ts`: Google Drive's 403 `storageQuotaExceeded`, a local directory's full disk), so the app opens one dialog and sync waits, whatever the backend. Photos have their own `photos` file area ([25](25-photos.md), "Storage").

## Sync algorithm

The same for every backend, because it works on rows:

1. **Pull** rows changed since the last cursor (file backends: the whole file, when its version marker changed).
2. **Merge per row.** Only on one side: keep it. On both sides, in different versions (Decided, built):
   - **One made on top of the other.** A version whose version vector (`versionVector`, [10](10-domain-model.md)) includes every count of the other's was made on top of it, and is kept. No clock is involved, so this holds however long a device was away and however many devices edited in between. Rows last written before vectors existed fall back to `basedOn` and to one device's versions following each other.
   - **An old copy.** A version this device did not make, with none of its edits waiting on it, is a copy of a version the storage has replaced since: the stored version is taken, and nothing is listed or sent. This decides rows last written before version vectors, where the vectors cannot tell what a version was made from (a browser closed since then). Decided, built.
   - **Made side by side** (neither includes the other). The device merges them into a new version on top of both, field by field, as a spreadsheet merges cells, against the version its own unsent edits started from (kept with each row in its queue):
     - a field changed on one side only takes that change, so two devices changing different fields of one entry both keep their changes;
     - notes (`notes`, `note`) changed on both sides are merged as text when the two edits change different words, as a shared document is;
     - a field changed on both sides to different values keeps the later version's value (`updatedAt`, then `updatedBy`, then `rev`); the other value goes to `sync_conflicts` and the user chooses on the Issues page ([31](31-ui.md), "Issues"). Both devices may find the same conflict; its id is made from the two versions, so it is listed once;
     - an entry deleted on one side and changed on the other stays, with the changes, and the deletion is listed;
     - when the stored version was not made on top of that starting version (a stale copy written back, or a queue from before starting versions were kept), every field that differs is listed.
   
   The merged version's vector counts on from both, so every other device takes it. When the merge comes out as the stored version (the same edit made on both sides, or this device's value listed and the stored one kept), the device takes the stored version as it is and sends nothing: no new version is written for a row whose values did not change. Its next edit still counts on from every version it replaces, because the stored version holds an edit its own lacked. `record_history` and `sync_conflicts` are not merged field by field: the later version is kept, or the one that resolves the conflict. Clocks only decide which value stays until the user chooses.
3. **Settle** what a log or a backup from an older version keeps where it no longer belongs (`settleOlder` in core: statuses in a sighting's phase, ticket numbers and booking references in a flight), on the rows just merged, as edits this device queues. Decided, built: a copy that syncs never does it when it opens. A copy that was closed for days would make its versions beside the ones other devices made since, without the version its edits started from, so every field that differs would be listed and its old values, being later, would replace the newer ones. Done after the pull, the edits start from the newest rows, and on a log another device has settled there is nothing left to do and nothing is sent. A Local copy, which does not sync, does it when it opens.
4. **Push** local rows the backend does not have yet.
5. **Confirm.** A device keeps the rows edited on it in a local queue until the storage shows them back: a later pull, or a push that finds them there already. A row edited again while it was being sent stays queued, and a push names each row by its table and key, so a flight's private row, which has the flight's id, is confirmed by itself. This covers file backends whose storage has no compare-and-swap (Google Drive): if two devices write at nearly the same moment and one write overwrites the other, the overwritten device still has its rows queued and pushes them again. A confirmed row that an overwrite later removes is found by the next pull (the stored version is older, or was edited beside it) and handled by step 2.

Sync runs on app start, a few seconds after edits, on focus, and every few minutes while the app is open. It reads only the files that changed since its position: the queue is saved with the rows it names, so no edit is saved without its queue entry. Once, the first sync after a browser has this version reads every table file again, those in `private/` included, to find an edit whose queue entry an older version lost (the browser closed before it was saved). The command line, which keeps no copy of the log, reads every table file on each run the same way ([34](34-command-line.md), "Writing the log from the command line").

**Offline** (Decided, built). Google Drive, directly or through Touchdown's server, is reached over the network. Without it, sync does not try: edits wait in the queue, the masthead reads "Offline" ([31](31-ui.md), "Settings"), and sync runs when the network returns. A request that reaches no server counts the same. A local folder needs no network and syncs as before. Edits made offline on two devices meet when both are back, and are merged as any edits made side by side are (step 2).

**Tables first, then tracks** (Decided, built). A sync lists the storage's folders and reads every changed table file at the same time, merges the tables and saves them with their position. Then it reads the tracks, many at once; the tracks that arrive together are merged together, and each keeps its position as it is merged, saved every few tracks. So:

- The app opens once the copy has the tables ([31](31-ui.md), "Opening"); the tracks come in the background, with the count in the masthead. A flight's map shows the great circle until its track is in.
- A first download cut short (the page reloaded) is known from the position: it lacks the tables, or some tracks. The loading screen waits for the tables again, and only the tracks not saved yet are read.
- A track the storage has and the copy has no points for is read again, whatever the position says. A track that could not be read keeps its old position and is read at the next sync.
- Tracks are sent after the tables, each written from its points as they are when its turn comes. One changed again while it is being written (replaced, removed, or put back by an undo) stays queued and is written again in the next round, so the storage never keeps an older track, or a removed one's points.
- Until the copy has the tables, the pages say the log has not been read yet, not that it is empty, and a bar says why: it is being read; sign in (or allow the folder) to read it; or it could not be read, with Try again. Opening the storage is tried again when the network returns, when the tab comes back into view, and every few minutes.
- Tracks still to come are counted from the copy: a recorded track in the log whose points are not here. The masthead's tooltip and Settings give the count, and a flight's track icon and map say its track is not in this browser yet.

Built: the sync engine in `packages/storage` (`src/sync.ts`, `src/merge.ts`), with a test where three devices add, change fields of and delete entries, sync at the same time with their file reads and writes interleaved, and sometimes write a stale copy back; every run ends with the same log on every device, and every value set is in the log, was changed further by a device that had it, or is listed for the user. A browser that restores a backup becomes a new device for sync (a new device id), since its copy no longer includes every version it made; so does one whose data is deleted.

## Settling what two devices made

Sync merges versions of one row. Some rows mean the same thing but were made twice, once on each device before either saw the other's. After every sync that brings rows in, each device settles them the same way (`reconcile` in `packages/core/src/reconcile.ts`; the browser after each sync, the command line after reading the log), so the result syncs without new conflicts. It changes nothing when there is nothing to settle. Decided, built:

| Made on both devices | Settled as |
|---|---|
| An aircraft for a registration new to the log | One aircraft (the smallest id), with every record linked to it ([11](11-aircraft-identity.md), "Identity key"). |
| Two aircraft with one serial number | One aircraft (a confirmed one, else the smallest id); facts the other had and this one lacks are taken, and a fact the user set differently on each is listed. |
| The user's own operator (named in the airline field, or one code) | One operator; every flight, sighting and operator period points at it. A field set differently on each is listed. |
| The user's own airport (one code) | One airport; every flight and sighting points at it. A field set differently on each is listed. |
| A type moved to a family | The later choice stays; a different one is listed. |
| A finding accepted ("This looks right") | One acceptance, with both notes. Reopening reopens every acceptance of the finding. |
| A hidden stamp shown for the first time ([31](31-ui.md), "Stamps") | One `stamps_seen` row, the first. |
| The same tag, photo link, photo (one file on one record), registration or operator period, provenance, identifier, view filter | One row. |
| Two saved views of one name | The first keeps it; the others are numbered: "By year (2)". |
| A track attached to one flight | The better one stays (complete, more points, newer), with its points. |
| The same file imported (one file name, kind and size) | A record the later import made that the earlier one made too (the same row of the file, the same values) goes; its tags, photos and track move to the earlier one's. Records that differ stay, and the duplicate checks list them. |

Rows whose parent went on another device:

- Registration and operator periods of a deleted aircraft go too.
- A tag or photo link added to an entry deleted elsewhere (after the deletion, on another device) keeps the entry, and the deletion is listed. Deleting an entry also deletes its tags and photo links, so older leftovers are left alone.
- A record linked by hand to an aircraft deleted elsewhere is linked again from its registration.

What is listed: only what the user could have set (`conflictMatters` in `packages/core/src/conflicts.ts`). Not listed, because the app works it out again or keeps it itself: a record's aircraft link unless set by hand, an aircraft's facts unless set by the user, the deletion of an aircraft nobody set anything on, import bookkeeping, where each device keeps the log (the storage settings), history, periods, provenance, identifiers and tracks. A value as typed and its normalised form (`registrationRaw`, `registration`) show as one item and are settled together. A listed conflict closes by itself when the entry already has the other value or when it stops mattering (the entry is deleted, a link set by hand is not any more).

Left for the user, as checks on the Issues page: the same flight or sighting logged by hand on two devices ("Duplicate flight", "Duplicate sighting"). The app cannot tell a second entry made on purpose from a repeat, so it does not merge them.

## File backend: JSON tables

A visible folder in the user's storage, created by the app:

```
Touchdown/
  manifest.json            { "schema": "touchdown", "schemaVersion": 12, "backend": "json_tables",
                             "tables": { "flights": "tables/flights.json", ... }, "lastWriter": "dev_8f2c" }
  tables/
    flights.json
    sightings.json
    airframes.json
    registration_periods.json
    ...                    one file per user table from 10
  private/                 tables whose rows can hold private data, never read by a share link (32)
    flight_private.json    ticket numbers and booking references
    record_history.json    earlier versions of rows
    sync_conflicts.json    both values of a field changed on two devices
  tracks/
    <trackId>.json         track_points of one track
  attachments/
    imports/<batchId>/<original file name>   the source file of an import, unchanged
  checks/
    <batchId>.request.json / .result.json     agent check hand-off (22)
  inbox/
    spot-<date>-<time>.json   a spotting session from the CLI, waiting to be imported (21); removed once imported
    add-<date>-<time>.json    flights and sightings from `touchdown add` (21), the same way
    edit-<date>-<time>.json   changes to records in the log, from `touchdown edit` (also delete-, aircraft-,
                              issues-, undo-, families-, settings-; 34), the same way
    photos-<date>-<time>.json photos from `touchdown photos` and their matches (25); written again with the photos
                              still to place after a review, removed once none are
  photos/                  only when the user adds photos (25); never listed or read by sync
    <hash>.jpg                the export, as the photo software wrote it; its name a hash of its content
    <hash>-2048.jpg           a 2,048 px copy without metadata
    <hash>-480.jpg            a 480 px thumbnail without metadata
  backups/
    touchdown-backup-<YYYY-MM-DD>-<fingerprint>.zip   a daily copy of the whole log, private data included, never
                              read by a share link (below, "Daily copies")
```

Table file format:

```json
{
  "schema": "touchdown",
  "schemaVersion": 12,
  "table": "flights",
  "columns": ["id", "rev", "updatedAt", "updatedBy", "deleted", "scheduledDate", "flightNumber", "takeoffAt", "..."],
  "rows": [
    { "id": "01J…", "rev": 3, "updatedAt": "2025-01-02T10:00:00Z", "updatedBy": "dev_8f2c", "deleted": false,
      "scheduledDate": "2025-02-03", "flightNumber": "XY123", "takeoffAt": "2025-02-03T08:05-05:00", "...": null }
  ]
}
```

- Every row has exactly the columns listed, in schema order; missing values are `null`. Unknown keys, missing columns, or wrong types make the file invalid.
- An invalid file is not merged. The app keeps the last valid copy, shows the problem, and offers the backup.
- Track points use the same layout (`columns` + `rows`) in `tracks/<trackId>.json`.

Size check: 1,000 flights ≈ 1 MB; 10,000 sightings ≈ 5 MB. One file per table is fine at that size. If a table passes 10 MB, it is split by year (`sightings.2026.json`), listed in the manifest.

Why a visible folder and not Drive's hidden `appDataFolder`: the user can see, download, and back up the files. The CLI reads the log and writes the inbox (and, with `touchdown review`, the rows of a file the user imports, through the sync engine, [34](34-command-line.md)) through the Drive API (`touchdown storage drive`, [21](21-import-export.md)) with the web app's own access, given by the site in Standard mode or handed over by the browser in Private mode ([33](33-accounts-and-sign-in.md), "The command line"): with `drive.file`, the web app does not see files another app, such as Drive for Desktop, created.

### Daily copies

Decided, built (`makeDailyCopy` in `packages/storage/src/backups.ts`, the keep rule in `packages/core/src/backup.ts`). Called "Daily backups" in the interface. The storage keeps copies of the log, so an earlier state can be brought back after a mistake or a bad import, and looked at months later.

| Part | Rule |
|---|---|
| When | After the first sync of a day, by the tab that writes this browser's copy (the web app; the CLI makes none). So a copy holds the log as it was before that day's edits. A day on which the app is not opened gets none. Left for a later sync while some recorded track's positions are not in the browser yet, so a copy is never short of them. |
| Only on change | Each copy's name ends with a fingerprint of the log it holds (`logFingerprint`: every row's version, tombstones included, and each track's number of positions). A copy is made only when the log's differs from the newest copy's, so days without changes make none. An empty log makes none. |
| What | The same zip as Settings' "Export a backup" without its photo files: every table, private data and recorded tracks, restored the same way. About 650 KB for a log of a few hundred records with a few dozen tracks. Photos' rows, never their files (Decided, [25](25-photos.md), "Backups"). |
| Which are kept | Copies are made only on some days, so none is kept for being a set number of days old. The log is kept as it was at points in time: the end of each of the last 7 days, the end of each of the last 8 weeks (Sunday), the end of each of the last 12 months, and the end of every year before. For each point, the newest copy made on or before it is kept; the rest are removed. A copy dated after today (a device whose clock is ahead) is kept. Every device works out the same set from the file names. With changes every day, about 20 to 30 copies are kept; with fewer changes, fewer. |
| Two devices | Both may make a copy on the same day; each point keeps one of them, by name, the same on every device. |
| Seen in the app | Settings › Data › Backup: "Daily backups…" with how many there are and the newest, opening a list newest first, each to download or restore. Restoring works as restoring any backup ([31](31-ui.md), "Settings"): into a synced log, the storage's newer versions are kept and the entries it lacks come back. |

## File backend: SQLite file

Later, not scheduled (Decided). It would be a choice for users who want the log in one file they can open with SQLite tools, not a way to open the app faster:

- The app opens from the browser's copy ("Local store"), so the storage's format plays no part in opening, except in a browser's first download.
- A first download waits on requests made one after another, not on the size of the files: the tables are small, smaller still compressed, and a SQLite file needs its WebAssembly engine downloaded first. One file would save a request or two, which the JSON tables can save as well by making those requests at the same time ([40](40-roadmap.md), "Later").
- Sync would cost more: every push uploads the whole log, every change from another device downloads all of it, and two devices writing at nearly the same moment overwrite the whole log, not one table. With track points in the file, a first download would also wait for every track, which the JSON tables read after the app has opened.

The design, for when it is built:

```
Touchdown/
  touchdown.sqlite         all user tables from 10, plus a `meta` table (schema name, version, last writer)
  attachments/ checks/ backups/   as above
```

- Table definitions are generated from the schema. Track points are a normal table.
- In the browser the file is opened with SQLite compiled to WebAssembly (works in Chrome on desktop and Android).
- Sync: download the file, merge its rows into the local store by the rules above, write a new file, upload it. The whole file is replaced on each push; the pending queue covers concurrent writes, as for JSON tables.
- Users can open the file with any SQLite tool. Editing it outside the app is possible; the app validates every row on the next sync and rejects invalid ones.

## Switching storage

Moving the log to other storage (another folder, Google Drive, another account) starts sync over: the sync position (the versions of the files last read) is cleared, so every row is compared with the new storage, and edits still waiting stay queued. Kept, the old position would make tracks the new storage lacks look deleted. (Decided, built)

On a device joining a log, the mode and storage account are written into `settings` after the first sync, so the log's settings row is edited, not replaced by the new device's defaults. (Decided, built)

## Switching backends

Later, with the SQLite file backend. Both file backends hold the same tables, so converting is lossless: the app reads everything from one backend and writes it to the other ("Convert to SQLite" / "Convert to JSON tables" in settings). The same path will move data to a server backend later.

## Server backends (later)

| Backend | Notes |
|---------|-------|
| Local SQLite file | Through the companion CLI or a desktop wrapper, for users who want a file outside Drive. Uses the same generated tables as the SQLite file backend. |
| Postgres / Supabase | Rows sync through the backend interface; conflicts detected by conditional updates. Supabase row-level security would isolate users if one project holds several users. |
| Cloudflare D1 | SQLite on Cloudflare, next to the lookup Worker. The Worker would expose the backend interface over HTTPS. |

Who hosts these, and whether each user brings their own instance, is open (Q-SERVER-DB). Bringing your own keeps the "user owns the data" rule; an owner-hosted instance means friends' data sits in the owner's account.

## Schema migrations

- The stored schema version is in `manifest.json` (JSON tables) or the `meta` table (SQLite, server backends).
- Migration steps are defined once in core (add column, rename column, add table, transform values). Each backend has a runner: JSON tables rewrite the files; SQL backends run generated DDL plus data updates.
- What each version changed is in [10](10-domain-model.md), "Schema versions"; how older data is brought up to each is under "Every version, checked" below.
- Built: adding columns and tables (`MIGRATIONS` and `upgradeTableFile` in core). Table files and backups from an older version are upgraded as they are read, and written in the current version from then on; opening a JSON tables folder moves its manifest to the current version.
- Decided: no backup is written before a migration, and moved values leave no `migration` history. A migration is made safe instead: it follows the rules under "Rules for a new version", and its tests run two devices through it at once and a device opening it on an old copy.
- If the log, or a table file or a track in it, was written by a newer version than the app understands, the app stops syncing and asks for a reload (built): a bar under the masthead, "A newer version of Touchdown has changed your log … Reload to update the app", with a Reload button, and "Reload to update" as the save state. The app is not read-only: edits made meanwhile are kept in the browser and sent after the reload, which loads the new version. Such a file is never written over. Table files of an older version are upgraded as they are read, so a newer app reads what an older one wrote. The command line refuses a log newer than itself ("git pull, then npm install"), and `review` refuses an older one until the web app has opened it once.
- In development (`npm run dev`), the web app asks before it brings a log up to a newer schema version (built, the `upgrade` question of `JsonTablesBackend.open`): until the deploy, the site runs the older version and would stop syncing the log. "Cancel" leaves the log as it is and stops syncing until the page reloads, with the reason in the sync status. The built app does not ask.

### Old copies and upgrades

Decided, built. A browser can hold a copy of the log that is weeks old (a computer or a phone not used for a while) and open a newer version of the app with it. What then happens:

| Case | What happens |
|---|---|
| The new version moves values to a new place (versions 6 and 7) | The copy reads the log first. Values are moved after the pull, on the newest rows (step 3 of "Sync algorithm"), so none of the copy's old values come back. On a log another device has moved already, nothing is left to move and nothing is sent. |
| The copy is older than the stored rows | Each stored version was made on top of the copy's, or replaced it: the stored versions are taken. Nothing is listed or sent. |
| The copy's rows were last written before version vectors (version 5) | The vectors cannot tell. A version this device did not make, with no edits of its own waiting, is taken as replaced (step 2, "An old copy"). |
| The copy has edits it has not sent | They merge field by field against the version they started from, which is queued with them. Only a field also changed elsewhere is listed. |
| A tab of an older version is still open when the log moves on | It stops syncing at the first newer file and asks for a reload. Its edits wait in the browser and are sent after the reload. It does not repeat what it did when it opened. |
| Two devices upgrade at once | Each moves the same values the same way (new rows take ids made from the row's version), and sync takes one of the identical versions without sending it again. Tested with the devices' reads and writes interleaved (`packages/storage/test/private.test.ts`). |
| A share link's server reading the log | It never writes or upgrades the log. Files from an older version are brought up to date in memory as they are read. A file from a newer version makes the link "not available right now" until the server is updated, which comes with the same deploy as the app ([32](32-modes-and-sharing.md), "Reading the log live"). |
| The command line | `review` refuses a log at another version. It reads the log, settles, and only then sends (`packages/cli/src/write.ts`). A copy of the CLI that was not updated refuses a newer log. |

What went wrong before this was decided, at version 7: the app moved ticket numbers when it opened, on the copy it held, before the sync engine was noting edits. A browser whose copy was older than other devices' latest edits rewrote every flight with a ticket number from that copy. Sync could not tell what the rewrite started from, so it listed every field that differed and kept the rewrite, the later version. Older values replaced newer ones made on other devices (an operating airline, a livery name), and the newer ones were listed as "the other change". Another browser then sent a new version of nearly every row although nothing had changed. Values replaced this way are in the listed conflicts: choosing the other change puts them back.

### Every version, checked

| Version | What changed | How older data is brought up | Checked |
|---|---|---|---|
| 2 | `basedOn` on every table | Added as empty when a file is read. | Fine. |
| 3 | Settings `dataMode`, `storageAccount` | Added as empty. | Fine. |
| 4 | The agent check's settings and `agent_rules` removed | Columns dropped when read. Rows of a table the schema no longer has are removed from the browser. | Fine. |
| 5 | `versionVector`, `sync_conflicts` | Added as empty. A missing table file is an empty table. From here on an older app stops at a newer file. | Rows without vectors made an old copy list false conflicts. Fixed ("An old copy"). |
| 6 | `sighting_phases`: statuses moved out of a sighting's `phase` and notes | Statuses not moved yet are read where they are (`phaseIndex`, `phasesOf`). The move makes the same rows on every device, and the same status added twice is folded into one by `reconcile`. | Was moved when the app opened. Fixed: moved after the pull. |
| 7 | `flight_private`, and private tables in `private/` | Opening the log moves a file a private table still has in `tables/` (`movePrivateFiles` in `packages/storage/src/jsonTables.ts`): its rows are written into the file in `private/` as a push would write them, so a newer row there is never replaced, and only then is the old file removed. A device that stops half way finds the old file at its next opening and finishes. An older app's file written back to `tables/` is moved again. Ticket numbers are moved by an edit after the pull ("Sync algorithm", step 3; [32](32-modes-and-sharing.md), "Private data"). A link never shows them while they wait (`shareRow` drops private columns). | Was moved when the app opened. Fixed: moved after the pull. |
| 8 | `settings.language`, `settings.dateFormat` | Added as empty: each device follows its own browser's languages, and the language's own way of writing dates, until one is chosen in Settings. | Fine. |
| 9 | `flights.planned`, `flights.remindAt` | Added as empty: an older flight is a flown one. Nothing moves, so nothing is written when a copy opens. An older app stops at the first file version 9 wrote, so it never reads a planned flight as a flown one. | Fine. |
| 10 | `stamps_seen` | A missing table file is an empty table, so each hidden stamp already earned plays once. Nothing moves. | Fine. |
| 11 | `photos` | A missing table file is an empty table. Nothing moves. The photos' files are in `photos/`, which sync never lists. | Fine. |
| 12 | `flights.departureAt`, `arrivalAt`, `arrivalTerminal` and `arrivalGate` removed | Columns dropped when read, as at version 4. Nothing could set them, so no value is lost and nothing is written when a copy opens. A copy of a row kept from before (an import's history, which undoing it puts back) has its dropped columns left out (`Store.restore`). | Fine. |
| 13 | `airframes.picture`, `flights.picture` | Added as empty: an aircraft shows its newest photo, a flight its own first or its aircraft's, as before. Nothing moves, so nothing is written when a copy opens. An older app stops at the first file version 13 wrote. | Fine. |
| 14 | `photos.kind` | Added as empty: a photo from before is of the aircraft from outside, as every photo was. Nothing moves, so nothing is written when a copy opens. An older app stops at the first file version 14 wrote, so it never shows a cockpit as an aircraft's photo. | Fine. |

The other stores with versions:

| Store | Versions | Checked |
|---|---|---|
| Browser database (IndexedDB) | 1 rows, 2 one record per track, 3 the outbox | Upgrades run in one transaction and are checked against the original rows. A tab on the older version is told, and reloads. Fine. |
| Server database | 1 to 7 ([33](33-accounts-and-sign-in.md), "Server tables") | Additive only: tables made when missing, a column added after checking it is missing. An older Worker still running during a deploy ignores what it does not know. Two instances adding one column at once fail one request, and the next request finds the column. Fine. |
| Inbox files | 1 to 3 | Versions 1, 2 and 3 are read. A newer file is refused with "an inbox file from another version of Touchdown". Fine. |
| Backups | As the log | Read through the same upgrades. A Local browser moves values when it opens, a synced one after its first sync. A backup from a newer version is refused. Restored into a synced log, the backup's rows are old copies: the storage's versions are kept and only entries it lacks are added. |
| The sync queue | Each row's starting version kept since version 5 | An edit left unsent since before then has no starting version: its row merges with every differing field listed. |
| The command line's unsent rows (`data/private/cli-sync.json`) | — | Values an older version left are moved before anything is sent. |

Known limit:

- Proposed: edits made in Local mode are not queued, because nothing syncs. Connecting the same log's storage later merges them without the version they started from: every field that differs is listed and the later value is kept. Keeping the queue in Local mode too would let them merge like any other edit.

### Rules for a new version

Decided:

1. Columns are added through `MIGRATIONS` in core. A column is never renamed or retyped in place: add the new one and move the values.
2. Values that move are moved by a function called from `settleOlder` (core `reconcile.ts`). It changes nothing when there is nothing to move, makes the same rows on every device (ids made from the row's version, as `settlePhases` does), and runs after the pull (the sync engine's `settle`), never when a synced copy opens. A Local copy runs it when it opens.
3. Nothing changes rows before the sync engine is noting edits.
4. A value that arrives with a record and is then moved (a sighting's `phase`, a flight's `ticketNumber`) keeps its column, so older imports, inbox files and backups still read, and readers count a value not moved yet.
5. A table that moves between folders is moved as a push writes: a newer row in the new place is never replaced, and the old file is removed last.
6. The server's database only gains tables and columns: an older Worker may run beside the new one during a deploy.
7. Tests: two devices upgrading at once with their reads and writes interleaved, and a device opening the upgrade on a copy older than other devices' edits, where nothing comes back, nothing is listed and nothing is sent.

### Common issues

| What the user sees | Why | What to do |
|---|---|---|
| "Changed on two devices" items right after opening a browser not used for a while, the newer value shown as "the other change" | An app from before the version 7 fix rewrote rows when it opened | Choose the other change on the Issues page. |
| Every row sent again although nothing changed | Same cause; merges that came out as the stored version made new versions | Fixed, nothing to do. |
| "Reload to update" in the masthead | The log, or a file in it, was written by a newer version | Reload. Edits made meanwhile are kept and sent after the reload. |
| `review` refuses the log | The log is at another schema version than the CLI | A newer log: `git pull`, then `npm install`. An older one: open the web app once. |
| "Changed on two devices" after switching from Local back to syncing the same log | Edits made in Local mode are not queued (a known limit above) | Choose on the Issues page. |
| A restored backup's older values do not come back in a synced mode | The storage's newer versions replace the restored copies | Restore in Local mode, or edit the entries again. |

### Space used

Built (`spaceUsed` on the backend and its file adapters, `packages/core/src/view/space.ts`). Settings shows how much space the log takes in its storage, under the sync state, and `touchdown storage` shows the same on its Space line: the total ("Touchdown takes 2.8 GB in Google Drive."), then what it goes to ("Photos 2.8 GB · Daily backups 6.5 MB · Recorded tracks 5.4 MB · Log 4.7 MB · Other files 1.9 MB"), then in Google Drive the account's storage ("1,022 GB of 5 TB used in your Google account").

- **What is counted.** Every file below the Touchdown directory, each directory at its top counted with everything below it. The parts: photos (`photos/`), recorded tracks (`tracks/`), the log (`manifest.json`, `tables/`, `private/`), daily backups (`backups/`) and other files (the inbox, the agent check's files, imports' source files). Largest first, other files last.
- **Google Drive.** The Touchdown folder is listed folder by folder, the folders of one depth at once, each file as Drive counts it against the account's storage (`quotaBytesUsed`: the file and the earlier versions Drive keeps for good). The account's storage, which Gmail and Google Photos share, comes from Drive's `about` request.
- **A local directory.** Each file's size, read from the directory in the browser and the CLI alike, hidden files included. The disk's own space is not shown.
- **Units.** Google Drive's: 1 GB is 1,024 MB, so the figures agree with what Google shows for the same files and account. One decimal below ten of a unit, unless it is nought ("1.2 GB", "15 GB").
- **When.** Settings counts once each time it is opened, when sync first finishes, saying "Counting the space Touchdown takes…" meanwhile. A count that fails shows nothing.

## File adapters

| Adapter | How | Sync across devices | Notes |
|---------|-----|---------------------|-------|
| Google Drive | Drive API v3 from the browser and the CLI, OAuth scope `drive.file`. | Yes | First adapter, built. Details below. |
| Local folder | File System Access API (Chromium desktop browsers); in the CLI, Node's file system (`packages/cli/src/folder.ts`). | Yes, if the folder is inside a Dropbox / OneDrive / iCloud / Google Drive desktop sync folder. | Gives other sync services on desktop. Not available on Android, so a phone syncs through an adapter that reaches the storage over the internet: Google Drive first, later Dropbox, OneDrive or a server backend. |
| Manual file | Export a `.zip` of the folder; import it on another device. | Manual | Works everywhere. The adapter of Local mode. |
| Dropbox API, OneDrive API | Later, if a friend needs it. | Yes | Dropbox has an "App folder" mode. OneDrive has no per-file scope like `drive.file`. |

Local folder (built, `apps/web/src/data/folder.ts`):
- The user picks a folder. A folder that holds a Touchdown log (`manifest.json`) is used as it is; any other folder gets a `Touchdown` folder inside it, so picking Dropbox's top folder does not scatter files there.
- A file's version is its modification time and size.
- Browsers forget the permission between visits. The app then shows a bar asking the user to allow the folder again (a click is required), and keeps changes in the browser until they do.
- In the browser, the connection (the folder handle and its name) is kept in IndexedDB, not in the synced settings, since it belongs to this browser.

CSV export/import per table is available with every backend. It is the fallback the user asked for, and it is lossy for some details (child tables are flattened).

## Google Drive details

- Scope: `drive.file` only. It is a non-sensitive scope: the app can only see files it created or files the user picked with the Google Picker. The account's address (`settings.storageAccount`) comes from Drive's own `about` request, so no sign-in scopes (`openid`, `email`) are asked for.
- With only non-sensitive scopes, Google does not require app verification. Publish the OAuth app as **In production**, not **Testing**: in Testing mode, consent expires after 7 days.
- Do not request `drive`, `drive.readonly` (restricted), or `spreadsheets` (sensitive). They would trigger verification and a 100-user cap on the unverified-app screen.
- Reading a user's existing Google Sheets for a one-time import (not built, [21](21-import-export.md), "Source: any spreadsheet"): the user would pick the sheet with the Google Picker (with `setAppId` set to the Cloud project number). That grants `drive.file` access to that one file, and the Sheets API accepts it.
- Private mode: the browser gets an access token with Google Identity Services' token flow, in a popup. The token lasts an hour and is kept in the browser (IndexedDB) until then, never on a server. Google gives a page no refresh token (that needs the client secret, which only the server has), and browsers open the popup only on a click. So the token is renewed on the user's next click (Decided, Q-DRIVE-RENEW; `apps/web/src/data/renewal.ts`):
  - Once the token has less than 10 minutes left, or has run out, the next click anywhere in the app (a capture-phase listener on the document) asks Google again, inside the click, for the log's account (`login_hint`) and with `prompt` empty. While the user is signed in to Google and has allowed Touchdown, the popup opens and closes by itself. The click does what it was for as well.
  - One renewal at a time: a click while Google's window is open, the "Sign in" bar's included, waits for that window and opens no other. Each tab reads the saved token again every 30 seconds, so a token another tab renewed is used and not asked for again.
  - Offline (the browser says so, or sync last failed for want of the network), nothing is tried and edits stay queued. The first click once the connection is back renews, then sync runs.
  - When Google needs the user (to sign in or choose an account), or its window was closed or blocked, no click tries again until a token comes another way, and when the token runs out sync waits with the "Sign in" bar as before. Signing in as another Google account than the log's is refused.
  - Only Private mode with Google Drive does this. Standard's access comes from the server, a local folder and Local need none, and the one-off sign-in for a Google Sheets export outside Private is unchanged.
  - Not built: renewing when the app opens without a click, by sending the whole page to Google and back. It needs a redirect address registered in Google Cloud.
- Standard mode: the server keeps an encrypted refresh token and gives the browser short-lived access tokens ([32](32-modes-and-sharing.md)).
- Built (`packages/storage/src/drive.ts`, plain `fetch`, so the CLI can use it too; the browser's sign-in is `apps/web/src/data/google.ts`):
  - The Touchdown folder is made in My Drive and carries an app property (`touchdown=log`), so it is found wherever the user moves it and whatever they rename it to.
  - Drive finds files by id, and a folder may hold two files with the same name. Paths are looked up by name in their folder. When two devices create the same file or folder at the same moment, each checks right after, the older one is used, and the newer one is removed (its content written into the older one).
  - A file's version is its MD5 checksum. A folder listed in the last 30 seconds answers "not there" without asking Drive again.
  - Requests go out at once, up to 64 at a time. Drive states no limit on requests at once, only on quota units a minute (below); 64 downloads at once were answered without a rate limit, and a browser sends them over one connection. A cold read of a log took about a tenth of the time it took one file at a time. Requests that start together wait for one token.
  - One listing of the Touchdown folder finds its files and folders; the `tables` and `tracks` folders are listed at the same time. Drive sends the files gzipped.
  - Files over 5 MB go up as resumable uploads. Rate limits and server errors are retried four times, waiting 1, 2, 4 and 8 seconds. A refused token is dropped; with no other token, sync waits for sign-in.
- Quotas (Drive: 325,000 quota units per minute per user; a download costs 5, a listing 100) are far above what a personal log needs. Google announced quota changes and charges above "standard daily thresholds" later in 2026; recheck before launch.

## What is never stored in user data

- OAuth tokens, API keys, session tokens.
- Data from other users.

Ticket numbers and booking references are the user's own data and are stored, apart from the rest of the log, in `private/`. Where they may go is in [32](32-modes-and-sharing.md), "Private data".
