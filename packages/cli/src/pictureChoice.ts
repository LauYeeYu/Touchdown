// Choosing each aircraft's photo as photos come in (docs/25, "The aircraft's photo"): at `touchdown photos DIR` and at
// `touchdown review` of a photos file. For each aircraft with a choice to make, the photo it shows now and the new
// ones are listed, and the user keeps the one shown or takes another; `o` opens them on this computer to look at, as
// the terminal cannot show them. The choices go in the photos file (`pictures`) and are made with its import.

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Interface } from "node:readline/promises";
import { aircraftPicture, pickAirframe, pickRegistration, registrationMatchForm, type NewSighting, type Photo, type PhotoFix, type PhotoPick, type PhotoPicture, type Store } from "@touchdown/core";
import { dateTimeYearLabel } from "@touchdown/core/view";
import { t } from "@touchdown/i18n/cli";
import { privatePath } from "./paths.ts";
import { plain } from "./read.ts";
import { bold, dim, yellow } from "./term.ts";

/** A new photo of an aircraft: its subject's first pick, and where a copy of it can be looked at. */
export interface NewPicture {
  file: string;
  source: string;
  takenAt: string | null;
  pick: PhotoPick;
  /** A path on this computer to open it from, made when asked for. */
  look: () => Promise<string | null>;
}

/** An aircraft the new photos are of, with what it shows now. */
export interface PictureChoice {
  registration: string;
  /** The photo it shows now in the log, null for an aircraft with no photo there yet; `chosen` when one was chosen. */
  current: Photo | null;
  chosen: boolean;
  fresh: NewPicture[];
  lookCurrent: () => Promise<string | null>;
}

/** Where a photo from the storage is put to look at. */
const LOOK_DIR = privatePath("cache", "pictures");

/**
 * The aircraft the new photos are of, each with the photo it shows now, in the order of their first photo. Only those
 * with a choice to make: two photos or more once these are in.
 */
export function pictureChoices(store: Store, photos: NewPicture[], proposals: ReadonlyMap<PhotoPick, NewSighting>, fixes: ReadonlyMap<PhotoPick, PhotoFix> | undefined, read: (name: string) => Promise<Uint8Array | null>): PictureChoice[] {
  const by = new Map<string, PictureChoice & { airframe: string | null }>();
  for (const p of photos) {
    const reg = pickRegistration(store, p.pick, proposals, fixes);
    if (!reg) continue;
    const key = registrationMatchForm(reg);
    let c = by.get(key);
    if (!c) {
      const airframe = pickAirframe(store, p.pick, proposals, fixes);
      const current = airframe ? aircraftPicture(store, airframe) : null;
      c = { registration: reg, airframe, current, chosen: !!current && store.get("airframes", airframe!)?.picture === current.file, fresh: [], lookCurrent: async () => (current ? lookFromStorage(current, read) : null) };
      by.set(key, c);
    }
    c.fresh.push(p);
  }
  return [...by.values()].filter((c) => c.fresh.length + (c.current ? 1 : 0) > 1).map(({ airframe: _, ...c }) => c);
}

/** A photo's 2,048 px copy from the storage, saved to look at. */
export async function lookFromStorage(p: Pick<Photo, "file" | "source">, read: (name: string) => Promise<Uint8Array | null>): Promise<string | null> {
  const data = await read(`${p.file}-2048.jpg`).catch(() => null);
  if (!data) return null;
  mkdirSync(LOOK_DIR, { recursive: true });
  const path = join(LOOK_DIR, `${(p.source ?? p.file).replace(/\.jpe?g$/i, "")}-2048.jpg`);
  // A copy without metadata, but of the user's photo: only this user may read it.
  writeFileSync(path, data, { mode: 0o600 });
  return path;
}

/** Open files in this computer's viewer. */
function openFiles(paths: string[]) {
  if (!paths.length) return;
  if (process.platform === "darwin") spawn("open", paths, { stdio: "ignore", detached: true }).unref();
  else if (process.platform === "win32") for (const p of paths) spawn("cmd", ["/c", "start", "", p], { stdio: "ignore", detached: true }).unref();
  else for (const p of paths) spawn("xdg-open", [p], { stdio: "ignore", detached: true }).unref();
}

const when = (takenAt: string | null) => (takenAt ? plain(dateTimeYearLabel(takenAt)) : t("import.photos.noTime"));

/**
 * Ask, aircraft by aircraft, which photo each shows. Enter keeps the one shown now: an aircraft whose photo was not
 * chosen would show its newest, one of the new photos, so the one shown now is chosen for it. For an aircraft with no
 * photo in the log, Enter leaves its newest. A number takes that photo, `o` opens them, `-` stops asking.
 */
export async function askPictures(choices: PictureChoice[], rl: Interface): Promise<PhotoPicture[]> {
  const out: PhotoPicture[] = [];
  console.log(`\n${bold(t("cliWrite.pictures.title"))} ${dim(t("cliWrite.pictures.lead"))}`);
  for (const c of choices) {
    const listed = [...(c.current ? [{ n: 0, file: c.current.file, source: c.current.source ?? c.current.file, takenAt: c.current.takenAt, note: t("cliWrite.pictures.now", { chosen: c.chosen ? "yes" : "no" }) }] : []), ...c.fresh.map((p, i) => ({ n: i + 1, file: p.file, source: p.source, takenAt: p.takenAt, note: t("cliWrite.pictures.new") }))];
    console.log(`\n  ${bold(c.registration)}`);
    for (const l of listed) console.log(`    ${String(l.n).padStart(2)}  ${l.source}  ${dim(`${when(l.takenAt)} · ${l.note}`)}`);
    const keep = c.current ? (c.current.source ?? c.current.file) : (c.fresh.at(-1)?.source ?? "");
    for (;;) {
      const a = (await rl.question(`    ${t("cliWrite.pictures.ask", { keep, inLog: c.current ? "yes" : "no" })} `)).trim().toLowerCase();
      if (a === "-") return out;
      if (a === "o") {
        const paths = (await Promise.all([c.lookCurrent(), ...c.fresh.map((p) => p.look())])).filter((x): x is string => !!x);
        openFiles(paths);
        if (!paths.length) console.log(`    ${yellow(t("cliWrite.pictures.noLook"))}`);
        continue;
      }
      if (!a) {
        if (c.current && !c.chosen) out.push({ registration: c.registration, file: c.current.file });
        break;
      }
      const n = Number(a);
      const hit = Number.isInteger(n) ? listed.find((l) => l.n === n) : undefined;
      if (!hit) {
        console.log(`    ${yellow(t("cliWrite.pictures.unknown", { answer: a }))}`);
        continue;
      }
      if (!(hit.n === 0 && c.chosen)) out.push({ registration: c.registration, file: hit.file });
      break;
    }
  }
  return out;
}

/**
 * `--picture PHOTO`, given again for more: each named photo, by its export's name, made its subject's aircraft's photo.
 * An error names a photo that is not among these or has no aircraft.
 */
export function picturesNamed(names: string[], photos: NewPicture[], store: Store, proposals: ReadonlyMap<PhotoPick, NewSighting>, fixes?: ReadonlyMap<PhotoPick, PhotoFix>): PhotoPicture[] | { error: string } {
  const stem = (s: string) => s.toLowerCase().replace(/\.jpe?g$/, "");
  const out: PhotoPicture[] = [];
  for (const name of names) {
    const p = photos.find((x) => stem(x.source) === stem(name) || x.file === name.toLowerCase());
    const reg = p ? pickRegistration(store, p.pick, proposals, fixes) : null;
    if (!p || !reg) return { error: t("cliWrite.pictures.notHere", { photo: name }) };
    const i = out.findIndex((c) => registrationMatchForm(c.registration) === registrationMatchForm(reg));
    if (i >= 0) out.splice(i, 1);
    out.push({ registration: reg, file: p.file });
  }
  return out;
}

/** The pictures a photos file holds and those just chosen: a later choice for an aircraft replaces an earlier one. */
export function mergePictures(before: PhotoPicture[], after: PhotoPicture[]): PhotoPicture[] {
  const by = new Map(before.map((c) => [registrationMatchForm(c.registration), c]));
  for (const c of after) by.set(registrationMatchForm(c.registration), c);
  return [...by.values()];
}
