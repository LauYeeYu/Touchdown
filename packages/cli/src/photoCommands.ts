// The user's photos in the log from the command line (docs/34, "Photos"), as the web app's pages and viewer have them
// (docs/25, "Viewing"): a record's or an aircraft's photos (`photos list`), a photo's details as the viewer shows them
// (`photos show`), a photo saved from the storage to look at (`photos save`), and the changes the viewer makes: another aircraft on a photo (`photos link`), a photo taken off a
// record (`photos unlink`), a record's first photo (`photos first`) and the photo an aircraft or a flight shows (`photos
// picture`, docs/25, "The aircraft's photo"), and the times a camera on another time zone gave (`photos times`). The
// changes go to the inbox as one file, for a review, as the other changing commands' do. `photos unused` lists, and
// removes, the photos' files in the storage that nothing uses any more.

import { series, t } from "@touchdown/i18n/cli";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { aircraftPhotos, aircraftPicture, photoFileName, photoKind, PHOTO_KINDS, photoRecords, photosNamedIn, photosOf, photoTimeAtPlace, pictureChoices, pictureFor, readPhotoFacts, readPhotoKind, RefIndex, REMOVED_KEPT_DAYS, UNUSED_AFTER_DAYS, unusedPhotos, type InboxChange, type Photo, type PhotoOwner, type PhotoSize, type PictureOwner, type UnusedPhoto } from "@touchdown/core";
import { byteSize, dateOnly, dateTimeYearLabel, photoAircraftDetails, photoCameraDetails, photoKindName, photoList, recordTitle, shownPhotos } from "@touchdown/core/view";
import { changeOptions, changesAfter, findRecord, parse, writeChanges } from "./change.ts";
import { inboxPlace } from "./log.ts";
import { privatePath, shownPath, userPath } from "./paths.ts";
import { refTables } from "./reftables.ts";
import { chosenStorage, readLog, type OpenedStorage } from "./storage.ts";
import { EXIT, fail, findAircraft, notFound, openOrFail, plain, printJson, readFrom, readOptions, table, type Found, type OpenedLog } from "./read.ts";
import { bold, dim, green } from "./term.ts";

export const PHOTO_COMMANDS = ["list", "show", "save", "link", "unlink", "first", "picture", "kind", "times", "unused"] as const;
export type PhotoCommand = (typeof PHOTO_COMMANDS)[number];

const help = (command: PhotoCommand) =>
  command === "list"
    ? t("cli.help.photosList", { options: readOptions(15) })
    : command === "save"
      ? t("cli.help.photosSave", { options: readOptions(15) })
      : command === "show"
        ? t("cli.help.photosShow", { options: readOptions(15) })
        : command === "times"
          ? t("cli.help.photosTimes", { options: changeOptions(15), after: changesAfter() })
          : command === "unused"
            ? t("cli.help.photosUnused", { days: UNUSED_AFTER_DAYS, kept: REMOVED_KEPT_DAYS })
            : command === "kind"
              ? t("cli.help.photosKind", { options: changeOptions(15), after: changesAfter(), kinds: PHOTO_KINDS.join(", ") })
            : t("cli.help.photosChange", { options: changeOptions(15), after: changesAfter() });

/** Where `photos save` puts photos unless told. */
const SAVED_DIR = privatePath("saved-photos");

const SIZES: Record<string, PhotoSize> = { full: "original", "2048": "display", "480": "thumb" };

/** A record's registration, or what it is when it has none. */
function registrationOf(log: OpenedLog, p: Pick<Photo, "ownerTable" | "ownerId">): string {
  const r = p.ownerTable === "flights" ? log.store.get("flights", p.ownerId) : log.store.get("sightings", p.ownerId);
  return r?.registration ?? t("cliWrite.photoCmd.noRegistration");
}

/**
 * A photo in the log: by its export's file name ("20260829-DSC02696.jpg", with or without ".jpg"), or by its name in
 * the storage (32 letters and figures, as `photos list` shows it).
 */
export function findPhoto(log: OpenedLog, text: string): Found<{ file: string; source: string }> {
  const all = log.store.all("photos");
  const hash = text.toLowerCase().replace(/(-2048|-480)?\.jpe?g$/, "");
  if (/^[0-9a-f]{32}$/.test(hash)) {
    const row = all.find((p) => p.file === hash);
    return row ? { row: { file: hash, source: row.source ?? hash } } : { error: t("cliWrite.photoCmd.noPhoto", { photo: text }), candidates: [] };
  }
  const stem = (s: string) => s.toLowerCase().replace(/\.jpe?g$/, "");
  const named = all.filter((p) => p.source && stem(p.source) === stem(text));
  const files = [...new Set(named.map((p) => p.file))];
  if (files.length === 1) return { row: { file: files[0]!, source: named[0]!.source! } };
  if (!files.length) return { error: t("cliWrite.photoCmd.noPhoto", { photo: text }), candidates: [] };
  return {
    error: t("cliWrite.photoCmd.severalPhotos", { photo: text, count: files.length }),
    candidates: files.map((file) => {
      const p = named.find((x) => x.file === file)!;
      return { id: file, label: [p.takenAt ? plain(dateTimeYearLabel(p.takenAt)) : null, series(photoRecords(log.store, file).map((r) => registrationOf(log, r)))].filter(Boolean).join(" · ") };
    }),
  };
}

/** A flight or a sighting, or an aircraft: by the forms REF takes, a record first when the text names a day. */
function findSubject(log: OpenedLog, text: string): Found<{ kind: "record"; table: PhotoOwner; id: string } | { kind: "aircraft"; id: string }> {
  const record = () => {
    const f = findRecord(log, text);
    return "row" in f ? { row: { kind: "record" as const, ...f.row } } : f;
  };
  const aircraft = () => {
    const f = findAircraft(log.store, text);
    return "row" in f ? { row: { kind: "aircraft" as const, id: f.row.id } } : f;
  };
  const [first, second] = text.includes("@") ? [record, aircraft] : [aircraft, record];
  const a = first();
  if ("row" in a || a.candidates.length) return a;
  const b = second();
  return "row" in b || b.candidates.length ? b : a;
}

export async function photoCommand(command: PhotoCommand, args: string[]): Promise<void> {
  if (command === "list") return listPhotos(args);
  if (command === "save") return savePhotos(args);
  if (command === "show") return showPhoto(args);
  if (command === "times") return photoTimes(args);
  if (command === "picture") return choosePicture(args);
  if (command === "unused") return unusedPhotoFiles(args);
  if (command === "kind") return photoKindChange(args);
  return changePhotos(command, args);
}

/**
 * The photos whose files nothing uses, in the storage as it is now (core unusedPhotos). The inbox is read before the
 * log, so a photo imported elsewhere meanwhile is named in one or the other. Nothing is found when a file of either
 * could not be read, or when the log has no photos though the storage has their files: its photos may not have been
 * read, and a file is removed for good.
 */
async function findUnused(storage: OpenedStorage): Promise<{ unused: UnusedPhoto[] } | { problem: string }> {
  const place = inboxPlace(storage);
  const texts: string[] = [];
  for (const name of await place.list()) {
    const data = await place.read(name).catch(() => null);
    if (!data) return { problem: t("cliWrite.photoCmd.unused.inbox", { file: name }) };
    texts.push(new TextDecoder().decode(data));
  }
  const log = await readLog(storage, new RefIndex(refTables()));
  if (log.problems.length) return { problem: t("cliWrite.photoCmd.unused.problems", { problems: log.problems.join("\n") }) };
  const files = await storage.backend.listFiles("photos");
  if (files.length && !log.store.allWithDeleted("photos").length) return { problem: t("cliWrite.photoCmd.unused.noRows") };
  return { unused: unusedPhotos(log.store, files, photosNamedIn(texts), Date.now()) };
}

/**
 * `photos unused [--remove] [--yes]`: the photos' files in the storage that nothing uses any more (docs/25,
 * "Removing"), and with --remove, removed, after a yes. Looked for again just before they are removed, as a photo may
 * have come to be named meanwhile.
 */
async function unusedPhotoFiles(args: string[]) {
  const c = parse(args, help("unused"), { switches: ["--remove", "--yes"] });
  if (c.positional.length) return fail(c.json, help("unused"));
  const remove = c.switches.has("--remove");
  let storage: OpenedStorage | null;
  try {
    storage = await chosenStorage();
  } catch (e) {
    return fail(c.json, (e as Error).message);
  }
  if (!storage) return fail(c.json, t("cliWrite.photoCmd.noStorage"));
  const found = await findUnused(storage).catch((e: Error) => ({ problem: e.message }));
  if ("problem" in found) return fail(c.json, found.problem);
  const total = (list: UnusedPhoto[]) => list.reduce((n, u) => n + u.bytes, 0);
  const shape = (list: UnusedPhoto[]) => list.map((u) => ({ photo: u.photo, files: u.files, bytes: u.bytes }));
  if (!found.unused.length) {
    if (c.json) printJson({ unused: [], bytes: 0, removed: false });
    else console.log(t("cliWrite.photoCmd.unused.none", { place: storage.name }));
    process.exit(EXIT.ok);
  }
  if (!c.json) {
    console.log(t("cliWrite.photoCmd.unused.found", { count: found.unused.length, size: byteSize(total(found.unused)) }));
    for (const u of found.unused) console.log(dim(`  ${u.photo}  ${byteSize(u.bytes)}`));
  }
  if (!remove) {
    if (c.json) printJson({ unused: shape(found.unused), bytes: total(found.unused), removed: false });
    else console.log(t("cliWrite.photoCmd.unused.next"));
    process.exit(EXIT.ok);
  }
  let list = found.unused;
  if (!c.switches.has("--yes")) {
    if (c.json || !process.stdin.isTTY) return fail(c.json, t("cliWrite.photoCmd.unused.needsYes"));
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question(t("cliWrite.photoCmd.unused.ask", { count: list.length, size: byteSize(total(list)), place: storage.name }))).trim().toLowerCase();
    rl.close();
    if (a !== "y" && a !== "yes") {
      console.log(t("cliWrite.photoCmd.unused.kept"));
      process.exit(EXIT.ok);
    }
    // The answer may have taken a while: only what is still unused now goes.
    const again = await findUnused(storage).catch((e: Error) => ({ problem: e.message }));
    if ("problem" in again) return fail(c.json, again.problem);
    const still = new Set(again.unused.map((u) => u.photo));
    list = list.filter((u) => still.has(u.photo));
  }
  for (const u of list) for (const f of u.files) await storage.backend.removeFile("photos", f);
  if (c.json) printJson({ unused: shape(list), bytes: total(list), removed: true });
  else console.log(green(t("cliWrite.photoCmd.unused.removed", { count: list.length, size: byteSize(total(list)) })));
  process.exit(EXIT.ok);
}

/**
 * `photos times`: the photos whose time a camera on another time zone gave (daylight saving time not set, home time
 * after a flight), each given at its record's airport, as `touchdown photos` and the import give photos added now (core
 * photoTimeAtPlace). Written to the inbox as changes for a review.
 */
async function photoTimes(args: string[]) {
  const c = parse(args, help("times"));
  if (c.positional.length) return fail(c.json, help("times"));
  const log = await openOrFail(c.json, c.log);
  const changes: InboxChange[] = [];
  const done = new Set<string>();
  for (const p of log.store.all("photos")) {
    if (done.has(p.file)) continue;
    done.add(p.file);
    // A photo of several aircraft has one time: the one at the airport of the record it is with first.
    const first = photoRecords(log.store, p.file)[0]!;
    const at = photoTimeAtPlace(log.store, log.ref, first.takenAt, { table: first.ownerTable as PhotoOwner, id: first.ownerId });
    if (at && at !== first.takenAt) changes.push({ op: "photoTime", file: p.file, takenAt: at });
  }
  if (!changes.length) {
    if (c.json) printJson({ ok: true, changes: 0, note: t("cliWrite.photoCmd.timesRight") });
    else console.log(t("cliWrite.photoCmd.timesRight"));
    process.exit(EXIT.ok);
  }
  return writeChanges(log, "photo", changes, c);
}

/**
 * `photos list [REF] [--kind KIND] [--year YEAR] [--search TEXT]`: every photo of the log, once each, newest first, as
 * the Photos page lists them (docs/25, "The Photos page"); or a record's photos in their order, or an aircraft's,
 * newest first, with the other aircraft on each. `--kind` keeps one kind (docs/25, "Kinds of photo").
 */
async function listPhotos(args: string[]) {
  const c = parse(args, help("list"), { values: ["--kind", "--year", "--search"] });
  if (c.positional.length > 1) return fail(c.json, `${t("cliWrite.photoCmd.giveRef")}\n\n${help("list")}`);
  const kindText = c.values.get("--kind");
  const kind = kindText === undefined ? null : readPhotoKind(kindText);
  if (kindText !== undefined && !kind) return fail(c.json, t("cliWrite.photos.kindFlag", { kinds: PHOTO_KINDS.join(", ") }));
  const year = c.values.get("--year") ?? null;
  if (year !== null && !/^\d{4}$/.test(year)) return fail(c.json, t("cliWrite.photoCmd.yearFlag"));
  const log = await openOrFail(c.json, c.log);
  if (!c.positional.length) return listAllPhotos(log, c.json, { kind, year, search: c.values.get("--search") ?? "" });
  if (year !== null || c.values.has("--search")) return fail(c.json, t("cliWrite.photoCmd.allOnly"));
  const found = findSubject(log, c.positional[0]!);
  if (!("row" in found)) return notFound(c.json, found);
  const s = found.row;
  const photos = (s.kind === "record" ? photosOf(log.store, s.table, s.id) : aircraftPhotos(log.store, s.id)).filter((p) => !kind || photoKind(p) === kind);
  const title =
    s.kind === "record"
      ? plain(recordTitle(log.store, log.ref, s.table, s.id, log.codes))
      : (log.store.all("registration_periods").find((p) => p.airframeId === s.id && !p.validTo)?.registration ?? [...log.store.all("sightings"), ...log.store.all("flights")].find((r) => r.airframeId === s.id)?.registration ?? s.id);
  const others = (p: Photo) => photoRecords(log.store, p.file).filter((r) => !(r.ownerTable === p.ownerTable && r.ownerId === p.ownerId));
  // The photo it shows (docs/25, "The aircraft's photo"), and why: chosen, its own first, or its aircraft's.
  const picture = shownPicture(log, s);
  if (c.json) {
    printJson({
      ...(s.kind === "record" ? { record: { table: s.table, id: s.id, title } } : { aircraft: { id: s.id, registration: title } }),
      photos: photos.map((p, i) => ({
        n: i + 1,
        file: p.file,
        source: p.source,
        takenAt: p.takenAt,
        width: p.width,
        height: p.height,
        bytes: p.bytes,
        kind: photoKind(p),
        record: { table: p.ownerTable, id: p.ownerId, registration: registrationOf(log, p) },
        alsoOn: others(p).map((r) => ({ table: r.ownerTable, id: r.ownerId, registration: registrationOf(log, r) })),
      })),
      picture: picture ? { file: picture.photo.file, source: picture.photo.source, why: picture.why } : null,
    });
    process.exit(EXIT.ok);
  }
  console.log(dim(readFrom(log)));
  console.log(bold(t("cliWrite.photoCmd.title", { subject: title, count: photos.length })));
  if (!photos.length) {
    console.log(t("cliWrite.photoCmd.none"));
    // A flight with no photo of its own shows its aircraft's.
    if (picture) console.log(`\n${t("cliWrite.photoCmd.shown", { photo: picture.photo.source ?? picture.photo.file, why: picture.why })}`);
    process.exit(EXIT.ok);
  }
  const rows = photos.map((p, i) => [String(i + 1), p.source ?? "", p.takenAt ? plain(dateTimeYearLabel(p.takenAt)) : "", photoKindName(photoKind(p)), ...(s.kind === "aircraft" ? [registrationOf(log, p)] : []), series(others(p).map((r) => registrationOf(log, r))), p.file]);
  const columns = [
    { head: "#", align: "right" as const },
    { head: t("cliWrite.photoCmd.col.photo") },
    { head: t("cliWrite.photoCmd.col.taken") },
    { head: t("cliWrite.photoCmd.col.kind") },
    ...(s.kind === "aircraft" ? [{ head: t("cliWrite.photoCmd.col.record") }] : []),
    { head: t("cliWrite.photoCmd.col.also"), flex: true },
    { head: t("cliWrite.photoCmd.col.file") },
  ];
  for (const line of table(columns, rows)) console.log(line);
  if (picture) console.log(`\n${t("cliWrite.photoCmd.shown", { photo: picture.photo.source ?? picture.photo.file, why: picture.why })}`);
  console.log(dim(`\n${t("cliWrite.photoCmd.listNext")}`));
  process.exit(EXIT.ok);
}

/** Every photo of the log, as the Photos page lists them, narrowed by kind, year and search. */
function listAllPhotos(log: OpenedLog, json: boolean, o: { kind: ReturnType<typeof readPhotoKind>; year: string | null; search: string }): never {
  const all = photoList(log.store, log.ref);
  const items = shownPhotos(all, o);
  if (json) {
    printJson({
      photos: items.map((i, n) => ({
        n: n + 1,
        file: i.photo.file,
        source: i.photo.source,
        takenAt: i.photo.takenAt,
        day: i.day,
        kind: i.kind,
        records: i.records.map((m, k) => ({ ...m, registration: i.labels[k]!.registration, about: i.labels[k]!.detail })),
      })),
      count: items.length,
      total: all.length,
    });
    process.exit(EXIT.ok);
  }
  console.log(dim(readFrom(log)));
  console.log(bold(t("cliWrite.photoCmd.allTitle", { count: items.length, total: all.length, filtered: items.length === all.length ? "no" : "yes" })));
  if (!items.length) {
    console.log(all.length ? t("ui.photos.page.none") : t("cliWrite.photoCmd.none"));
    process.exit(EXIT.ok);
  }
  const rows = items.map((i, n) => [String(n + 1), i.photo.source ?? "", i.photo.takenAt ? plain(dateTimeYearLabel(i.photo.takenAt)) : i.day ? plain(dateOnly(i.day, { day: "numeric", month: "short", year: "numeric" })) : "", photoKindName(i.kind), series(i.labels.map((l) => l.registration)), i.photo.file]);
  const columns = [
    { head: "#", align: "right" as const },
    { head: t("cliWrite.photoCmd.col.photo") },
    { head: t("cliWrite.photoCmd.col.taken") },
    { head: t("cliWrite.photoCmd.col.kind") },
    { head: t("cliWrite.photoCmd.col.aircraft"), flex: true },
    { head: t("cliWrite.photoCmd.col.file") },
  ];
  for (const line of table(columns, rows)) console.log(line);
  console.log(dim(`\n${t("cliWrite.photoCmd.listNext")}`));
  process.exit(EXIT.ok);
}

/**
 * The photo an aircraft or a record shows (docs/25, "The aircraft's photo"), and why: "chosen" (an aircraft's, or one
 * chosen for a flight), "own" (the record's first), "aircraft" (its aircraft's) or "newest" (an aircraft's newest).
 */
function shownPicture(log: OpenedLog, s: { kind: "record"; table: PhotoOwner; id: string } | { kind: "aircraft"; id: string }): { photo: Photo; why: "chosen" | "own" | "aircraft" | "newest" } | null {
  if (s.kind === "aircraft") {
    const photo = aircraftPicture(log.store, s.id);
    return photo ? { photo, why: log.store.get("airframes", s.id)?.picture === photo.file ? "chosen" : "newest" } : null;
  }
  const r = s.table === "flights" ? log.store.get("flights", s.id) : log.store.get("sightings", s.id);
  const photo = pictureFor(log.store, s.table, s.id, r?.airframeId);
  if (!photo) return null;
  if (s.table === "flights" && log.store.get("flights", s.id)?.picture === photo.file) return { photo, why: "chosen" };
  return { photo, why: photosOf(log.store, s.table, s.id).some((p) => p.file === photo.file) ? "own" : "aircraft" };
}

/**
 * `photos picture PHOTO [REF]`, `photos picture --clear REF`: the photo an aircraft shows on every page, or a flight in
 * place of its aircraft's, such as one in the livery it flew in (docs/25, "The aircraft's photo"). REF is an aircraft,
 * a flight, or a sighting for its aircraft; without it, the one aircraft on the photo. --clear goes back to the newest
 * photo, or for a flight to its aircraft's. Written to the inbox for a review.
 */
async function choosePicture(args: string[]) {
  const c = parse(args, help("picture"), { switches: ["--clear"] });
  const clear = c.switches.has("--clear");
  const [first, second, ...more] = c.positional;
  if (!first || more.length || (clear && second)) return fail(c.json, `${t("cliWrite.photoCmd.givePhotoAndRef", { command: "picture" })}\n\n${help("picture")}`);
  const log = await openOrFail(c.json, c.log);
  let photo: { file: string; source: string } | null = null;
  if (!clear) {
    const found = findPhoto(log, first);
    if (!("row" in found)) return notFound(c.json, found);
    photo = found.row;
  }
  const refText = clear ? first : second;
  const airframeOf = (table: PhotoOwner, id: string) => (table === "flights" ? log.store.get("flights", id) : log.store.get("sightings", id))?.airframeId ?? null;
  let target: { table: PictureOwner; id: string };
  if (refText) {
    const f = findSubject(log, refText);
    if (!("row" in f)) return notFound(c.json, f);
    const s = f.row;
    if (s.kind === "aircraft") target = { table: "airframes", id: s.id };
    else if (s.table === "flights") target = { table: "flights", id: s.id };
    else {
      const id = airframeOf(s.table, s.id);
      if (!id) return fail(c.json, t("cliWrite.photoCmd.noAircraft"));
      target = { table: "airframes", id };
    }
  } else {
    const on = photoRecords(log.store, photo!.file);
    const ids = [...new Set(on.map((r) => airframeOf(r.ownerTable as PhotoOwner, r.ownerId)).filter((x): x is string => !!x))];
    if (ids.length !== 1) return fail(c.json, t("cliWrite.photoCmd.whichAircraft", { photo: photo!.source, aircraft: series([...new Set(on.map((r) => registrationOf(log, r)))]) }));
    target = { table: "airframes", id: ids[0]! };
  }
  if (photo && !pictureChoices(log.store, target.table, target.id).some((p) => p.file === photo.file)) return fail(c.json, t("cliWrite.photoCmd.notOfAircraft", { photo: photo.source }));
  return writeChanges(log, "photo", [{ op: "picture", table: target.table, id: target.id, file: photo?.file ?? null }], c);
}

/**
 * `photos kind KIND PHOTO…`: what each photo shows (docs/25, "Kinds of photo"), as the viewer's "Kind of photo" says it,
 * on every record it goes with. Written to the inbox as changes for a review; a photo of that kind already is left out.
 */
async function photoKindChange(args: string[]) {
  const c = parse(args, help("kind"));
  const [kindText, ...named] = c.positional;
  const kind = readPhotoKind(kindText);
  if (!kindText || !named.length) return fail(c.json, help("kind"));
  if (!kind) return fail(c.json, t("cliWrite.photoCmd.kindWord", { kind: kindText, kinds: PHOTO_KINDS.join(", ") }));
  const log = await openOrFail(c.json, c.log);
  const files: string[] = [];
  for (const text of named) {
    const f = findPhoto(log, text);
    if (!("row" in f)) return notFound(c.json, f);
    if (!files.includes(f.row.file)) files.push(f.row.file);
  }
  const changes: InboxChange[] = files.filter((file) => photoRecords(log.store, file).some((r) => photoKind(r) !== kind)).map((file) => ({ op: "photoKind", file, kind }));
  if (!changes.length) {
    if (c.json) printJson({ ok: true, changes: 0, note: t("cliWrite.photoCmd.kindSame", { count: files.length }) });
    else console.log(t("cliWrite.photoCmd.kindSame", { count: files.length }));
    process.exit(EXIT.ok);
  }
  return writeChanges(log, "photo", changes, c);
}

/** `photos show PHOTO`: a photo's details as the viewer shows them, its metadata read from the export in the storage. */
async function showPhoto(args: string[]) {
  const c = parse(args, help("show"));
  if (c.positional.length !== 1) return fail(c.json, `${t("cliWrite.photoCmd.givePhoto")}\n\n${help("show")}`);
  const log = await openOrFail(c.json, c.log);
  const found = findPhoto(log, c.positional[0]!);
  if (!("row" in found)) return notFound(c.json, found);
  const row = photoRecords(log.store, found.row.file)[0]!;
  // The export holds the metadata; without a storage (a backup file), the details are what the log has.
  const data = log.storage ? await log.storage.backend.readFile("photos", photoFileName(row.file, "original")).catch(() => null) : null;
  const facts = data ? readPhotoFacts(data.subarray(0, 512 * 1024)) : null;
  const aircraft = photoAircraftDetails(log.store, log.ref, row.file, log.codes);
  const details = photoCameraDetails(facts, { takenAt: row.takenAt, width: row.width, height: row.height, source: row.source }, data?.length ?? null);
  if (c.json) {
    printJson({ file: row.file, source: row.source, takenAt: row.takenAt, kind: photoKind(row), width: row.width, height: row.height, bytes: data?.length ?? null, aircraft: aircraft.map((a) => ({ table: a.table, id: a.id, registration: a.registration, about: a.about, details: a.lines })), facts, details, inStorage: !!data });
    process.exit(EXIT.ok);
  }
  for (const a of aircraft) {
    console.log(`${bold(a.registration)}${a.about ? `  ${plain(a.about)}` : ""}`);
    for (const l of a.lines) console.log(`  ${dim(l.label.padEnd(14))}${plain(l.value)}`);
  }
  console.log("");
  console.log(`${dim(t("ui.photos.kind").padEnd(16))}${photoKindName(photoKind(row))}`);
  for (const l of details) console.log(`${dim(l.label.padEnd(16))}${plain(l.value)}`);
  if (log.storage && !data) console.log(dim(`\n${t("cliWrite.photoCmd.notInStorage", { photo: found.row.source })}`));
  process.exit(EXIT.ok);
}

/** `photos save PHOTO…`: the photos read from the storage into a directory on this computer, to look at. */
async function savePhotos(args: string[]) {
  const c = parse(args, help("save"), { values: ["--size", "--out"] });
  if (!c.positional.length) return fail(c.json, `${t("cliWrite.photoCmd.givePhoto")}\n\n${help("save")}`);
  const size = SIZES[c.values.get("--size") ?? "full"];
  if (!size) return fail(c.json, t("cliWrite.photoCmd.size"));
  const log = await openOrFail(c.json, c.log);
  if (!log.storage) return fail(c.json, t("cliWrite.photoCmd.noStorage"));
  const photos = c.positional.map((text) => {
    const f = findPhoto(log, text);
    return "row" in f ? f.row : notFound(c.json, f);
  });
  const dir = c.values.has("--out") ? userPath(c.values.get("--out")!) : SAVED_DIR;
  mkdirSync(dir, { recursive: true });
  const saved: { photo: string; path: string }[] = [];
  for (const p of photos) {
    const name = photoFileName(p.file, size);
    const data = await log.storage.backend.readFile("photos", name).catch((e: Error) => fail(c.json, e.message));
    if (!data) return fail(c.json, t("cliWrite.photoCmd.notInStorage", { photo: p.source }), EXIT.notFound);
    const stem = p.source.replace(/\.jpe?g$/i, "");
    const path = join(dir, `${stem}${size === "display" ? "-2048" : size === "thumb" ? "-480" : ""}.jpg`);
    // The export keeps its metadata, the place it was taken included: only this user may read it.
    writeFileSync(path, data, { mode: 0o600 });
    saved.push({ photo: p.source, path });
  }
  if (c.json) printJson({ saved: saved.map((s) => ({ ...s, path: shownPath(s.path) })) });
  else {
    for (const s of saved) console.log(`  ${shownPath(s.path)}`);
    console.log(green(t("cliWrite.photoCmd.saved", { count: saved.length, dir: shownPath(dir) })));
  }
  process.exit(EXIT.ok);
}

/** `photos link|unlink|first PHOTO [REF…]`: the viewer's changes, written to the inbox for a review. */
async function changePhotos(command: "link" | "unlink" | "first", args: string[]) {
  const c = parse(args, help(command));
  const [photoText, ...refs] = c.positional;
  if (!photoText || (command === "link" && !refs.length) || (command === "first" && refs.length > 1)) return fail(c.json, `${t("cliWrite.photoCmd.givePhotoAndRef", { command })}\n\n${help(command)}`);
  const log = await openOrFail(c.json, c.log);
  const found = findPhoto(log, photoText);
  if (!("row" in found)) return notFound(c.json, found);
  const { file } = found.row;
  // Without a record, the one the photo is with, when it is with one only.
  let records: { table: PhotoOwner; id: string }[];
  if (refs.length) {
    records = refs.map((r) => {
      const f = findRecord(log, r);
      return "row" in f ? f.row : notFound(c.json, f);
    });
  } else {
    const on = photoRecords(log.store, file);
    if (on.length !== 1) return fail(c.json, t("cliWrite.photoCmd.whichRecord", { photo: found.row.source, records: series(on.map((r) => registrationOf(log, r))) }));
    records = [{ table: on[0]!.ownerTable as PhotoOwner, id: on[0]!.ownerId }];
  }
  const op = command === "link" ? "photoAdd" : command === "unlink" ? "photoRemove" : "photoFirst";
  const changes: InboxChange[] = records.map((r) => ({ op, file, table: r.table, id: r.id }));
  return writeChanges(log, "photo", changes, c);
}
