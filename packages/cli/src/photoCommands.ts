// The user's photos in the log from the command line (docs/34, "Photos"), as the web app's pages and viewer have them
// (docs/25, "Viewing"): a record's or an aircraft's photos (`photos list`), a photo's details as the viewer shows them
// (`photos show`), a photo saved from the storage to look at (`photos save`), and the changes the viewer makes: another aircraft on a photo (`photos link`), a photo taken off a
// record (`photos unlink`) and a record's first photo (`photos first`), and the times a camera on another time zone gave
// (`photos times`). The changes go to the inbox as one file, for a review, as the other changing commands' do.

import { series, t } from "@touchdown/i18n/cli";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { aircraftPhotos, photoFileName, photoRecords, photosOf, photoTimeAtPlace, readPhotoFacts, type InboxChange, type Photo, type PhotoOwner, type PhotoSize } from "@touchdown/core";
import { dateTimeYearLabel, photoAircraftDetails, photoCameraDetails, recordTitle } from "@touchdown/core/view";
import { changeOptions, changesAfter, findRecord, parse, writeChanges } from "./change.ts";
import { privatePath, shownPath, userPath } from "./paths.ts";
import { EXIT, fail, findAircraft, notFound, openOrFail, plain, printJson, readFrom, readOptions, table, type Found, type OpenedLog } from "./read.ts";
import { bold, dim, green } from "./term.ts";

export const PHOTO_COMMANDS = ["list", "show", "save", "link", "unlink", "first", "times"] as const;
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
  return changePhotos(command, args);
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

/** `photos list REF`: a record's photos in their order, or an aircraft's, newest first, with the other aircraft on each. */
async function listPhotos(args: string[]) {
  const c = parse(args, help("list"));
  if (c.positional.length !== 1) return fail(c.json, `${t("cliWrite.photoCmd.giveRef")}\n\n${help("list")}`);
  const log = await openOrFail(c.json, c.log);
  const found = findSubject(log, c.positional[0]!);
  if (!("row" in found)) return notFound(c.json, found);
  const s = found.row;
  const photos = s.kind === "record" ? photosOf(log.store, s.table, s.id) : aircraftPhotos(log.store, s.id);
  const title =
    s.kind === "record"
      ? plain(recordTitle(log.store, log.ref, s.table, s.id, log.codes))
      : (log.store.all("registration_periods").find((p) => p.airframeId === s.id && !p.validTo)?.registration ?? [...log.store.all("sightings"), ...log.store.all("flights")].find((r) => r.airframeId === s.id)?.registration ?? s.id);
  const others = (p: Photo) => photoRecords(log.store, p.file).filter((r) => !(r.ownerTable === p.ownerTable && r.ownerId === p.ownerId));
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
        record: { table: p.ownerTable, id: p.ownerId, registration: registrationOf(log, p) },
        alsoOn: others(p).map((r) => ({ table: r.ownerTable, id: r.ownerId, registration: registrationOf(log, r) })),
      })),
    });
    process.exit(EXIT.ok);
  }
  console.log(dim(readFrom(log)));
  console.log(bold(t("cliWrite.photoCmd.title", { subject: title, count: photos.length })));
  if (!photos.length) {
    console.log(t("cliWrite.photoCmd.none"));
    process.exit(EXIT.ok);
  }
  const rows = photos.map((p, i) => [String(i + 1), p.source ?? "", p.takenAt ? plain(dateTimeYearLabel(p.takenAt)) : "", ...(s.kind === "aircraft" ? [registrationOf(log, p)] : []), series(others(p).map((r) => registrationOf(log, r))), p.file]);
  const columns = [
    { head: "#", align: "right" as const },
    { head: t("cliWrite.photoCmd.col.photo") },
    { head: t("cliWrite.photoCmd.col.taken") },
    ...(s.kind === "aircraft" ? [{ head: t("cliWrite.photoCmd.col.record") }] : []),
    { head: t("cliWrite.photoCmd.col.also"), flex: true },
    { head: t("cliWrite.photoCmd.col.file") },
  ];
  for (const line of table(columns, rows)) console.log(line);
  console.log(dim(`\n${t("cliWrite.photoCmd.listNext")}`));
  process.exit(EXIT.ok);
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
    printJson({ file: row.file, source: row.source, takenAt: row.takenAt, width: row.width, height: row.height, bytes: data?.length ?? null, aircraft: aircraft.map((a) => ({ table: a.table, id: a.id, registration: a.registration, about: a.about, details: a.lines })), facts, details, inStorage: !!data });
    process.exit(EXIT.ok);
  }
  for (const a of aircraft) {
    console.log(`${bold(a.registration)}${a.about ? `  ${plain(a.about)}` : ""}`);
    for (const l of a.lines) console.log(`  ${dim(l.label.padEnd(14))}${plain(l.value)}`);
  }
  console.log("");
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
