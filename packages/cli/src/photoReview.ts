// `touchdown review NAME` for a photos file (docs/25, "The review"), as the Import page reviews one: the photos the
// agent did not place with no doubt first, each with what it read and the aircraft chosen for it, then those placed
// with no doubt. The choices start as `touchdown photos` made them (core firstPicks), and the user changes them at
// the terminal, photo by photo, or with --choose and --leave-out. The photos placed are imported as one batch, once
// for each of their aircraft, and sent to the log as `touchdown review` sends any import; the photos left out have
// their files removed from the storage; the ones still to place stay in the inbox file, written again with them alone.
// The photos themselves are not shown: `photos save` cannot read them before they are imported, but the exports are
// on the computer that ran `touchdown photos`, under the names given. Each aircraft's photo (docs/25, "The aircraft's
// photo") is as `touchdown photos` chose it, or chosen here with --picture or at the terminal, `o` opening the photos'
// copies from the storage to look at.

import { series, t } from "@touchdown/i18n/cli";
import type { Interface } from "node:readline/promises";
import {
  firstPicks,
  importPhotos,
  inboxPhotoKind,
  offerFor,
  photoCandidates,
  photoCandidatesAt,
  PHOTO_KINDS,
  PHOTOS_VERSION,
  readPhotoKind,
  type PhotoKind,
  photoDay,
  photoFileNames,
  photoFixes,
  photoImportRows,
  photoProposals,
  photoSuggestions,
  photoSure,
  readPhotosFile,
  registrationMatchForm,
  resolveAirframes,
  type InboxPhoto,
  type NewSighting,
  type PhotoFix,
  type PhotoPick,
  type PhotosFile,
  type Store,
  type RefIndex,
} from "@touchdown/core";
import { dateOnly, dateTimeYearLabel, photoKindName, photoLabelLine, photoPickLabel, photoReadingText } from "@touchdown/core/view";
import type { InboxPlace } from "./log.ts";
import { EXIT, fail, plain, printJson } from "./read.ts";
import { bold, dim, green, tc, yellow } from "./term.ts";
import { catchUp, sendChanges, type WritableLog } from "./write.ts";
import { askPictures, lookFromStorage, mergePictures, pictureChoices, picturesNamed, type NewPicture } from "./pictureChoice.ts";

const BURST_MS = 30_000;

/** The aircraft chosen for a photo, or the photo left out. No picks and not out: still to place. */
interface Decision {
  out: boolean;
  picks: PhotoPick[];
}

export interface PhotoReviewOptions {
  json: boolean;
  yes: boolean;
  interactive: boolean;
  /** --choose SOURCE=REG[,REG…]: a photo's aircraft. */
  choose: string[];
  /** --leave-out SOURCE. */
  leaveOut: string[];
  /** --picture SOURCE: the photo its aircraft shows from now on. */
  pictures: string[];
  /** --kind SOURCE=KIND: what a photo shows, in place of what the file says (docs/25, "Kinds of photo"). */
  kinds: string[];
  /** --sure: only the photos placed with no doubt are imported; the others wait in the inbox for a review. */
  sureOnly: boolean;
  /** Other files waiting, for the last line. */
  more: number;
  readline: () => Interface;
}

/** A photo given on the command line: by its export's name, with or without ".jpg", or its name in the storage. */
const named = (p: InboxPhoto, text: string) => {
  const stem = (s: string) => s.toLowerCase().replace(/\.jpe?g$/, "");
  return stem(p.source) === stem(text) || p.file === text.toLowerCase();
};

/**
 * The aircraft a registration names among those a photo may go with: that day's records, the flights near its time
 * when it is given (`takenAt`, core photoCandidatesAt), and the new sightings the file offers that day, or the
 * correction offered in place of one (core offerFor). A registration two records of the day have (seen landing,
 * logged again) names the sighting.
 */
export function pickFor(store: Store, proposals: ReadonlyMap<PhotoPick, NewSighting>, day: string | null, registration: string, fixes?: ReadonlyMap<PhotoPick, PhotoFix>, takenAt?: string | null): PhotoPick | null {
  const want = registrationMatchForm(registration);
  if (!want) return null;
  const candidates = takenAt ? photoCandidatesAt(store, takenAt) : day ? photoCandidates(store, day) : [];
  const records = candidates.filter((c) => c.registration && registrationMatchForm(c.registration) === want);
  const record = records.find((c) => c.table === "sightings") ?? records[0];
  if (record) return `${record.table}:${record.id}`;
  for (const n of proposals.values()) if (n.date === day && registrationMatchForm(n.registration) === want) return offerFor(n, fixes);
  return null;
}

/**
 * An answer at the terminal: Enter keeps the aircraft chosen, "-" leaves the photo out, "?" leaves it to place later,
 * "+" adds the aircraft seen and not chosen, registrations (with "+" among them for those seen) are its aircraft.
 */
export function answerFor(answer: string, d: Decision, suggested: PhotoPick[], resolve: (registration: string) => PhotoPick | null): Decision | { unknown: string[] } {
  const a = answer.trim();
  if (!a) return d;
  if (a === "-") return { out: true, picks: [] };
  if (a === "?") return { out: false, picks: [] };
  const picks: PhotoPick[] = [];
  const unknown: string[] = [];
  const add = (k: PhotoPick) => !picks.includes(k) && picks.push(k);
  for (const token of a.split(/[\s,]+/).filter(Boolean)) {
    if (token === "+") {
      d.picks.forEach(add);
      suggested.forEach(add);
      continue;
    }
    const k = resolve(token);
    if (k) add(k);
    else unknown.push(token);
  }
  return unknown.length ? { unknown } : { out: false, picks };
}

/** Review a photos file and import it; never returns. */
export async function reviewPhotos(w: WritableLog, place: InboxPlace, name: string, data: Uint8Array, json: unknown, o: PhotoReviewOptions): Promise<never> {
  const read = readPhotosFile(json);
  if ("error" in read) return fail(o.json, t("cliWrite.review.doesNotRead", { file: name, error: read.error }));
  const file: PhotosFile = read;
  const store = w.store;
  const ref: RefIndex = w.ref;
  const inLog = new Set(store.all("photos").map((p) => p.file));
  // The photos not in the log yet, in the order taken, so a burst of one aircraft sits together.
  const photos = file.photos.filter((p) => !inLog.has(p.file)).sort((a, b) => String(a.takenAt ?? "").localeCompare(String(b.takenAt ?? "")) || a.source.localeCompare(b.source));
  if (!photos.length) {
    await place.remove(name);
    if (o.json) printJson({ ok: true, file: name, imported: null, note: t("cliWrite.review.nothingToImportNote") });
    else console.log(t("cliWrite.review.nothingToImport", { file: name }));
    process.exit(EXIT.ok);
  }
  const proposals = photoProposals(photos);
  // A sighting typed one keystroke off a registration read is offered for correction in place of a new sighting.
  const fixes = photoFixes(store, ref, photos, proposals);
  const decisions = new Map<string, Decision>(photos.map((p) => [p.file, { out: false, picks: firstPicks(p, fixes) }]));
  const followed = new Set<string>();
  const sure = new Set(photos.filter(photoSure).map((p) => p.file));
  const toCheck = photos.filter((p) => !sure.has(p.file));
  const resolverFor = (p: InboxPhoto) => (registration: string) => pickFor(store, proposals, photoDay(p.takenAt), registration, fixes, p.takenAt);
  // What each photo shows: as the file says, or as --kind gives it.
  const kinds = new Map<string, PhotoKind>(photos.map((p) => [p.file, inboxPhotoKind(p)]));
  const kindOf = (p: InboxPhoto) => kinds.get(p.file) ?? "outside";
  const kindNote = (p: InboxPhoto) => (kindOf(p) === "outside" ? "" : `  ${dim(photoKindName(kindOf(p)))}`);
  const label = (k: PhotoPick) => photoPickLabel(store, ref, k, proposals, fixes);
  const regs = (picks: PhotoPick[]) => series(picks.map((k) => label(k).registration));

  // --choose and --leave-out, before anything is asked.
  const byName = (text: string) => {
    const hits = photos.filter((p) => named(p, text));
    if (hits.length !== 1) return fail(o.json, hits.length ? t("cliWrite.photoReview.severalNamed", { photo: text }) : t("cliWrite.photoReview.notInFile", { photo: text }));
    return hits[0]!;
  };
  for (const c of o.choose) {
    const eq = c.indexOf("=");
    if (eq < 1) return fail(o.json, t("cliWrite.photoReview.chooseForm"));
    const p = byName(c.slice(0, eq));
    const d = answerFor(c.slice(eq + 1), decisions.get(p.file)!, photoSuggestions(p, decisions.get(p.file)!.picks, fixes), resolverFor(p));
    if ("unknown" in d) return fail(o.json, t("cliWrite.photoReview.unknown", { registrations: series(d.unknown), day: dayOf(p) }));
    decisions.set(p.file, d);
  }
  for (const s of o.leaveOut) decisions.set(byName(s).file, { out: true, picks: [] });
  for (const k of o.kinds) {
    const eq = k.indexOf("=");
    const kind = readPhotoKind(k.slice(eq + 1).trim());
    if (eq < 1 || !kind) return fail(o.json, t("cliWrite.photoReview.kindForm", { kinds: PHOTO_KINDS.join(", ") }));
    kinds.set(byName(k.slice(0, eq)).file, kind);
  }
  // Placed with no doubt only: the others are left to place, unless --choose or --leave-out settled them.
  const settled = new Set([...o.choose.map((c) => byName(c.slice(0, c.indexOf("="))).file), ...o.leaveOut.map((s) => byName(s).file)]);
  if (o.sureOnly) for (const p of toCheck) if (!settled.has(p.file)) decisions.set(p.file, { out: false, picks: [] });

  /** A first aircraft chosen for a photo goes to the ones just after it in its burst that are still to place. */
  const follow = (p: InboxPhoto, was: Decision, now: Decision) => {
    if (was.picks.length || was.out || !now.picks.length || now.out) return;
    for (let j = photos.indexOf(p) + 1; j < photos.length; j++) {
      const prev = photos[j - 1]!;
      const q = photos[j]!;
      if (!prev.takenAt || !q.takenAt || Date.parse(q.takenAt) - Date.parse(prev.takenAt) > BURST_MS) break;
      const dq = decisions.get(q.file)!;
      if (dq.out || dq.picks.length) break;
      decisions.set(q.file, { out: false, picks: [...now.picks] });
      followed.add(q.file);
    }
  };

  const describe = (p: InboxPhoto) => {
    const d = decisions.get(p.file)!;
    const suggested = d.out ? [] : photoSuggestions(p, d.picks, fixes);
    return { d, suggested };
  };

  if (!o.json) {
    console.log(t("import.photos.lead", { count: photos.length, sure: sure.size, place: toCheck.length, agent: file.checker ?? "none" }));
    if (toCheck.length) console.log(`\n${bold(t("import.photos.toPlace"))}`);
  }
  for (const p of toCheck) {
    if (o.json) break;
    const show = () => {
      const { d, suggested } = describe(p);
      console.log(`\n  ${bold(p.source)}  ${dim(p.takenAt ? plain(dateTimeYearLabel(p.takenAt)) : t("import.photos.noTime"))}${kindNote(p)}`);
      console.log(`    ${plain(photoReadingText(p, ref, fixes))}`);
      if (p.reading?.note) console.log(`    ${dim(p.reading.note)}`);
      if (followed.has(p.file)) console.log(`    ${dim(t("import.photos.followed"))}`);
      const chosen = d.out ? yellow(t("import.photos.leftOut")) : d.picks.length ? d.picks.map((k) => plain(photoLabelLine(label(k)))).join("; ") : yellow(t("import.photos.notPlaced"));
      console.log(`    ${dim(t("cliWrite.photoReview.chosen"))} ${chosen}`);
      if (suggested.length) console.log(`    ${dim(t("cliWrite.photoReview.seen"))} ${suggested.map((k) => plain(photoLabelLine(label(k)))).join("; ")}`);
      return { d, suggested };
    };
    let { d, suggested } = show();
    if (!o.interactive || o.sureOnly) continue;
    const rl = o.readline();
    for (;;) {
      const answer = await rl.question(`    ${t("cliWrite.photoReview.ask", { chosen: d.picks.length && !d.out ? regs(d.picks) : "", hasChosen: d.picks.length && !d.out ? "yes" : "no" })} `);
      const next = answerFor(answer, d, suggested, resolverFor(p));
      if ("unknown" in next) {
        const day = photoDay(p.takenAt);
        const known = photoCandidatesAt(store, p.takenAt).map((c) => c.registration).filter((r): r is string => !!r);
        console.log(`    ${yellow(t("cliWrite.photoReview.unknown", { registrations: series(next.unknown), day: dayOf(p) }))}`);
        if (known.length) console.log(`    ${dim(series([...new Set(known)].sort()))}`);
        continue;
      }
      if (next !== d) {
        follow(p, d, next);
        decisions.set(p.file, next);
        ({ d, suggested } = describe(p));
        if (answer.trim() && answer.trim() !== "-" && answer.trim() !== "?") console.log(`    ${dim(t("cliWrite.photoReview.chosen"))} ${d.picks.map((k) => plain(photoLabelLine(label(k)))).join("; ")}`);
      }
      break;
    }
  }
  const matchedLines = photos.filter((p) => sure.has(p.file));
  if (!o.json && matchedLines.length) {
    console.log(`\n${bold(t("import.photos.matched"))} ${dim(t("cliWrite.photoReview.matchedNote"))}`);
    for (const p of matchedLines) {
      const d = decisions.get(p.file)!;
      console.log(`  ${p.source}  ${d.out ? yellow(t("import.photos.leftOut")) : regs(d.picks)}${kindNote(p)}`);
    }
  }

  const placed = photos.filter((p) => !decisions.get(p.file)!.out && decisions.get(p.file)!.picks.length);

  // Each aircraft's photo: as the file has it, then --picture, or asked at the terminal (docs/25, "The aircraft's photo").
  const readPhoto = (n: string) => w.storage.backend.readFile("photos", n);
  // Only a photo of the outside is an aircraft's photo.
  const newPictures: NewPicture[] = placed.filter((p) => kindOf(p) === "outside").map((p) => ({ file: p.file, source: p.source, takenAt: p.takenAt, pick: decisions.get(p.file)!.picks[0]!, look: () => lookFromStorage(p, readPhoto) }));
  let pictures = file.pictures ?? [];
  if (o.pictures.length) {
    const named = picturesNamed(o.pictures, newPictures, store, proposals, fixes);
    if ("error" in named) return fail(o.json, named.error);
    pictures = mergePictures(pictures, named);
  } else if (o.interactive && !o.sureOnly && !o.json) {
    const choices = pictureChoices(store, newPictures, proposals, fixes, readPhoto);
    if (choices.length) {
      const a = (await o.readline().question(`\n${t("cliWrite.pictures.chooseNow", { count: choices.length })} ${dim("[y/N]")} `)).trim().toLowerCase();
      if (a === "y" || a === "yes") pictures = mergePictures(pictures, await askPictures(choices, o.readline()));
    }
  }
  const shownPictures = pictures.filter((c) => placed.some((p) => p.file === c.file) || store.all("photos").some((p) => p.file === c.file));
  if (!o.json && shownPictures.length) {
    console.log(`\n${bold(t("cliWrite.pictures.title"))}`);
    for (const c of shownPictures) console.log(`  ${c.registration}  ${placed.find((p) => p.file === c.file)?.source ?? store.all("photos").find((p) => p.file === c.file)?.source ?? c.file}`);
  }
  const leftOut = photos.filter((p) => decisions.get(p.file)!.out);
  const waiting = photos.length - placed.length - leftOut.length;
  const shape = (p: InboxPhoto) => {
    const d = decisions.get(p.file)!;
    return {
      source: p.source,
      file: p.file,
      takenAt: p.takenAt,
      kind: kindOf(p),
      sure: sure.has(p.file),
      reading: photoReadingText(p, ref, fixes),
      note: p.reading?.note ?? null,
      state: d.out ? "left out" : d.picks.length ? "placed" : "to place",
      aircraft: d.out ? [] : d.picks.map((k) => ({ pick: k, ...label(k) })),
      seen: d.out ? [] : photoSuggestions(p, d.picks, fixes).map((k) => ({ pick: k, ...label(k) })),
    };
  };
  if (o.json && !o.yes) {
    printJson({ ok: true, file: name, photos: photos.map(shape), pictures: shownPictures, wouldImport: { photos: placed.length, leftOut: leftOut.length, waiting } });
    process.exit(EXIT.ok);
  }
  if (!o.json) console.log(`\n${t("import.photos.commit", { count: placed.length, out: leftOut.length, waiting })}`);
  if (!placed.length && !leftOut.length) {
    if (!o.json) console.log(t("cliWrite.photoReview.nothingChosen"));
    process.exit(EXIT.ok);
  }
  if (o.interactive) {
    const a = (await o.readline().question(`\n${t("cliWrite.photoReview.importQuestion", { count: placed.length, out: leftOut.length, place: w.storage.name })} ${dim("[y/N]")} `)).trim().toLowerCase();
    if (a !== "y" && a !== "yes") {
      console.log(t("cliWrite.review.notImported"));
      process.exit(EXIT.notFound);
    }
  }

  // The same file may have been imported or written again elsewhere while it was reviewed (docs/21, "One file in two
  // places"): the log is read again and the file looked for again first, and nothing is imported unless both are as
  // reviewed.
  await catchUp(w);
  const now = await place.read(name);
  if (!now) return fail(o.json, t("cliWrite.review.gone", { file: name }));
  if (now.length !== data.length || now.some((b, i) => b !== data[i])) return fail(o.json, t("cliWrite.photoReview.fileChanged", { file: name }));
  const inLogNow = new Set(store.all("photos").map((p) => p.file));
  if (photos.some((p) => inLogNow.has(p.file))) return fail(o.json, t("cliWrite.review.logChanged", { file: name }));

  // The import: one batch, the corrections chosen made and the new sightings chosen made once each, then sent.
  let batchId: string | null = null;
  let added = 0;
  if (placed.length) {
    const rows = placed.flatMap((p) => photoImportRows(p, decisions.get(p.file)!.picks, kindOf(p)));
    const r = importPhotos(store, ref, rows, { fileName: name, read: photos.length, newSightings: Object.fromEntries(proposals), fixes: Object.fromEntries(fixes), pictures });
    if (r.sightings || r.corrected) resolveAirframes(store, ref);
    batchId = r.batchId;
    added = new Set(r.added.map((x) => x.file)).size;
  }
  let sent: { sent: number; waiting: number };
  try {
    sent = await sendChanges(w);
  } catch (e) {
    return fail(o.json, t("cliWrite.review.sendFailed", { error: (e as Error).message }));
  }
  // The files of the photos left out leave the storage, unless a row of the log names them.
  const kept = new Set(store.all("photos").map((p) => p.file));
  for (const p of leftOut) {
    if (kept.has(p.file)) continue;
    for (const f of photoFileNames(p.file)) await w.storage.backend.removeFile("photos", f).catch(() => undefined);
  }
  // What is still to place waits in the inbox; a file with nothing left goes with its import.
  const rest = photos.filter((p) => !decisions.get(p.file)!.out && !decisions.get(p.file)!.picks.length);
  // A picture chosen among the photos still to place waits with them.
  const restPictures = pictures.filter((c) => rest.some((p) => p.file === c.file));
  // Each with its kind, as given here: a file before kinds is written as one of this version.
  if (rest.length) await place.write(name, new TextEncoder().encode(JSON.stringify({ ...file, version: PHOTOS_VERSION, photos: rest.map((p) => ({ ...p, kind: kindOf(p) })), pictures: restPictures.length ? restPictures : undefined }, null, 2) + "\n"));
  else if (batchId) await place.imported(name, batchId, data);
  else await place.remove(name);

  if (o.json) printJson({ ok: true, file: name, imported: { photos: added, batch: batchId }, leftOut: leftOut.length, waitingInFile: rest.length, notSentYet: sent.waiting, photos: photos.map(shape) });
  else {
    console.log(`\n${tc("cliWrite.photoReview.imported", { count: added, out: leftOut.length, place: w.storage.name }, { green })}`);
    if (rest.length) console.log(dim(t("cliWrite.photoReview.stillWaiting", { count: rest.length, file: name })));
    if (sent.waiting) console.log(yellow(t("cliWrite.review.notConfirmed", { count: sent.waiting })));
    if (o.more) console.log(dim(t("cliWrite.review.moreFiles", { count: o.more })));
  }
  process.exit(EXIT.ok);
}

const dayOf = (p: InboxPhoto) => {
  const day = photoDay(p.takenAt);
  return day ? dateOnly(day, { day: "numeric", month: "short", year: "numeric" }) : t("import.photos.noTime");
};
