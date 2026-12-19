// Records waiting to be added to the log (docs/21, "Getting a session to the web app"): sessions from
// `touchdown spot`, additions from `touchdown add` and changes from `touchdown edit` and the other changing commands
// (docs/34), one file each, in the inbox of the user's storage, read after each sync. In development the dev
// server's data/private/inbox/ is read as well (vite.config.ts). The user reviews a file on the Import page; once
// imported it leaves the inbox, and so does a file whose records are all in the log and whose changes are all done.

import { useEffect, useSyncExternalStore } from "react";
import { changeStatus, matchCandidates, photoFileNames, PHOTOS_SCHEMA, readInbox, readPhotosFile, sourceNeedsMoreAirports, type InboxChange, type InboxPhoto, type ParsedSource, type PhotosFile } from "@touchdown/core";
import { list, t } from "@touchdown/i18n";
import { dayMonthYear } from "../lib/format.ts";
import type { AppData } from "./app.ts";

export interface WaitingSession {
  name: string;
  /** In the user's storage, or in data/private/inbox/ through the dev server. */
  where: "storage" | "dev";
  /** When the file was last saved, in milliseconds. */
  modified: number;
  source: ParsedSource;
  /** Changes to records in the log (docs/34, "Change files"). */
  changes: InboxChange[];
  /** Records that are not in the log yet, or that would fill in or change a record there, and changes still to do. */
  waiting: number;
  flights: number;
  sightings: number;
  /** Changes still to do. */
  changing: number;
  /** A photos file from `touchdown photos` (docs/25): its photos not in the log yet. Its source holds no records. */
  photos: { file: PhotosFile; open: InboxPhoto[] } | null;
  /** The file as read, so a file saved again since is not removed with the import. */
  data: Uint8Array | null;
}

let current: WaitingSession[] = [];
const listeners = new Set<() => void>();
let running: Promise<void> | null = null;
const decoder = new TextDecoder();

/** The files as last read, by name; counted again against the log whenever it changes, without reading them again. */
interface InboxFile {
  json: unknown;
  where: WaitingSession["where"];
  modified: number;
  data: Uint8Array | null;
}
let files = new Map<string, InboxFile>();

// The dev server answers only requests that carry this header (vite.config.ts).
const HEADERS = { "X-Touchdown": "1" };

async function post(action: "imported" | "discard", name: string): Promise<void> {
  await fetch(`/__local/inbox/${action}?name=${encodeURIComponent(name)}`, { method: "POST", headers: HEADERS }).catch(() => null);
}

async function readFiles(app: AppData): Promise<Map<string, InboxFile>> {
  const out = new Map<string, InboxFile>();
  const inbox = app.sync?.inbox();
  if (inbox) {
    try {
      // Read at once: the storage's adapter sends as many requests at a time as it takes.
      const names = await inbox.list();
      const read = await Promise.all(names.map((name) => inbox.read(name)));
      names.forEach((name, i) => {
        const data = read[i];
        if (!data) return;
        try {
          out.set(name, { json: JSON.parse(decoder.decode(data)), where: "storage", modified: 0, data });
        } catch {
          // Being written, or not JSON: read again next time.
        }
      });
    } catch {
      // The storage could not be read now; the sync state says why, and the next sync tries again.
    }
  }
  if (import.meta.env.DEV) {
    const res = await fetch("/__local/inbox", { cache: "no-store", headers: HEADERS }).catch(() => null);
    if (res?.ok) {
      for (const f of (await res.json()) as { name: string; modified: number; file: unknown }[]) {
        if (!out.has(f.name)) out.set(f.name, { json: f.file, where: "dev", modified: f.modified, data: null });
      }
    }
  }
  return out;
}

/** The files against the log as it is now. A file whose records are all in the log leaves the inbox. */
async function count(app: AppData): Promise<void> {
  const next: WaitingSession[] = [];
  for (const [name, f] of files) {
    if ((f.json as { schema?: unknown } | null)?.schema === PHOTOS_SCHEMA) {
      const read = readPhotosFile(f.json);
      if ("error" in read) continue;
      // A photo is in the log once a row names its file.
      const have = new Set(app.store.all("photos").map((p) => p.file));
      const open = read.photos.filter((p) => !have.has(p.file));
      if (!open.length) {
        files.delete(name);
        if (f.where === "storage") await removeIfSame(app, name, f.data);
        else await post("imported", name);
        continue;
      }
      const createdAt = Date.parse(read.createdAt);
      next.push({ name, where: f.where, modified: Number.isFinite(createdAt) ? createdAt : f.modified, source: { format: "touchdown_inbox", fileName: name, candidates: [], rowsRead: 0, agentChecker: read.checker }, changes: [], waiting: open.length, flights: 0, sightings: 0, changing: 0, photos: { file: read, open }, data: f.data });
      continue;
    }
    // A file that does not read (from another version of Touchdown) is left for next time.
    let r = readInbox(f.json, name, app.ref);
    if ("error" in r) continue;
    // An airport the tables loaded so far lack: read again with the small airfields (docs/13, "Airports").
    if (!app.airfieldsLoaded && sourceNeedsMoreAirports(r.source, app.ref) && (await app.loadAirfields())) {
      const again = readInbox(f.json, name, app.ref);
      if (!("error" in again)) r = again;
    }
    const open = matchCandidates(app.store, r.source.candidates).filter((m) => m.kind === "new" || m.kind === "update" || m.kind === "conflict");
    // A change still to do, or one whose record was changed since (the user decides): without copying the log.
    const changing = r.changes.filter((c) => {
      const s = changeStatus(app.store, app.ref, c, () => app.allFindings()).status;
      return s === "pending" || s === "changed";
    }).length;
    if (!open.length && !changing) {
      files.delete(name);
      if (f.where === "storage") await removeIfSame(app, name, f.data);
      else await post("imported", name);
      continue;
    }
    const flights = open.filter((m) => m.candidate.table === "flights").length;
    const createdAt = Date.parse((f.json as { createdAt?: string }).createdAt ?? "");
    next.push({ name, where: f.where, modified: Number.isFinite(createdAt) ? createdAt : f.modified, source: r.source, changes: r.changes, waiting: open.length + changing, flights, sightings: open.length - flights, changing, photos: null, data: f.data });
  }
  current = next.sort((a, b) => a.modified - b.modified);
  for (const l of listeners) l();
}

/** A waiting file read again with the reference data as it is now (an airport added since), or null if it is gone. */
export function readWaitingAgain(app: AppData, name: string): ParsedSource | null {
  const f = files.get(name);
  const r = f ? readInbox(f.json, name, app.ref) : null;
  return r && !("error" in r) ? r.source : null;
}

/** Reads the inbox again. */
export function refreshInbox(app: AppData): Promise<void> {
  running ??= readFiles(app)
    .then((f) => {
      files = f;
      return count(app);
    })
    .finally(() => (running = null));
  return running;
}

const SYNC_WAIT_MS = 20_000;
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Remove a file from the storage's inbox that holds nothing new, unless it was saved again since it was read (a
 * session from `touchdown spot` still saving): what was added waits, and the next look counts it.
 */
async function removeIfSame(app: AppData, name: string, data: Uint8Array | null): Promise<void> {
  const inbox = app.sync?.inbox();
  if (!inbox || !data) return;
  try {
    const now = await inbox.read(name);
    if (now && sameBytes(now, data)) await inbox.remove(name);
  } catch {
    // Left for the next look.
  }
}

/**
 * Before a file from the inbox is imported (docs/21, "One file in two places"): the log is synced, so what another
 * device or `touchdown review` imported from it meanwhile is in the log, and the file is read again. "gone": it left
 * the inbox, imported or discarded elsewhere, so nothing is imported. "changed": not the bytes `reviewed` (a photos
 * file written again with the photos still to place). Otherwise "same". A storage that cannot be read now says
 * "same": the import goes in, and sync merges it as any edit.
 */
export async function beforeImport(app: AppData, name: string, reviewed: Uint8Array | null = null): Promise<"same" | "changed" | "gone"> {
  // A sync that does not finish (another tab syncs, and was closed) holds the import no longer than this.
  await Promise.race([app.sync?.run().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, SYNC_WAIT_MS))]);
  const inbox = app.sync?.inbox();
  if (!inbox || files.get(name)?.where === "dev") return "same";
  let now: Uint8Array | null;
  try {
    now = await inbox.read(name);
  } catch {
    return "same";
  }
  if (!now) return "gone";
  return reviewed && !sameBytes(now, reviewed) ? "changed" : "same";
}

/** Imports from the inbox under way in this tab, each waiting for its sync (beforeImport) or writing the log. */
let importing = 0;
const importListeners = new Set<() => void>();
const tellImporting = () => {
  for (const l of importListeners) l();
};

/**
 * While `busy`, an import from the inbox is under way here. The reminder to confirm planned flights waits for it,
 * since the import may confirm them, and would otherwise ask about them until its sync is done.
 */
export function useImportUnderway(busy: boolean): void {
  useEffect(() => {
    if (!busy) return;
    importing++;
    tellImporting();
    return () => {
      importing--;
      tellImporting();
    };
  }, [busy]);
}

/** Whether an import from the inbox is under way in this tab. */
export function useImporting(): boolean {
  return useSyncExternalStore(
    (l) => {
      importListeners.add(l);
      return () => importListeners.delete(l);
    },
    () => importing > 0,
  );
}

/**
 * The file was imported: it leaves the inbox, kept with the import in the storage. A file saved again since it was
 * read stays, for the records added to it.
 */
export async function markImported(app: AppData, name: string, batchId: string): Promise<void> {
  const w = current.find((x) => x.name === name);
  if (w?.where === "storage" && w.data) {
    const inbox = app.sync?.inbox();
    try {
      const now = await inbox?.read(name);
      if (inbox && now && sameBytes(now, w.data)) await inbox.imported(name, batchId, w.data);
    } catch {
      // Left in the inbox; it holds nothing new now, so the next look removes it.
    }
  } else if (w?.where === "dev") await post("imported", name);
  await refreshInbox(app);
}

/**
 * The user does not want the file: it is deleted. A photos file's photos that are not in the log go too: their
 * files were uploaded for this file only. The same file may be under review elsewhere (docs/21, "One file in two
 * places"), so the log is synced and the file read again first, as before an import: a file saved again since it was
 * read is left as it is ("changed"), and so are the files of photos another device has imported from it meanwhile.
 */
export async function discardSession(app: AppData, name: string): Promise<"discarded" | "changed" | "gone"> {
  const w = current.find((x) => x.name === name);
  if (w?.where === "storage") {
    const state = await beforeImport(app, name, w.data);
    if (state !== "same") {
      await refreshInbox(app);
      return state;
    }
  }
  if (w?.photos) await removePhotoFiles(app, w.photos.open.map((p) => p.file));
  if (w?.where === "storage") await app.sync?.inbox()?.remove(name).catch(() => undefined);
  else if (w?.where === "dev") await post("discard", name);
  await refreshInbox(app);
  return "discarded";
}

/**
 * A photos file after its review: written again with the photos still to place, or removed when none are. Photos
 * files are always in the storage: `touchdown photos` needs one.
 */
export async function rewritePhotosFile(app: AppData, name: string, file: PhotosFile | null): Promise<void> {
  const inbox = app.sync?.inbox();
  if (inbox) {
    if (file && file.photos.length) await inbox.write(name, new TextEncoder().encode(JSON.stringify(file, null, 2) + "\n"));
    else await inbox.remove(name).catch(() => undefined);
  }
  await refreshInbox(app);
}

/** Remove photos' files from the storage, unless a photo in the log names them. */
export async function removePhotoFiles(app: AppData, files: string[]): Promise<void> {
  const photos = app.sync?.photos();
  if (!photos) return;
  const have = new Set(app.store.all("photos").map((p) => p.file));
  for (const file of files) if (!have.has(file)) for (const n of photoFileNames(file)) await photos.remove(n).catch(() => undefined);
}

/** The files waiting, oldest first, as last read. */
export const waitingNow = (): WaitingSession[] => current;

/** The files waiting, oldest first. */
export function useWaitingSessions(): WaitingSession[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

/**
 * Keeps the list up to date while the app is open: the files are read after every sync (when the app opens, after
 * edits, when the tab comes back into view, every few minutes) and counted again when the log changes. In
 * development the local inbox is also read when the tab comes back into view and every 30 seconds. Used once, in
 * the shell.
 */
export function useInboxWatcher(app: AppData, version: number): void {
  // An edit or an import may put the records of a file in the log: counted again without reading the files.
  useEffect(() => {
    if (files.size) void count(app);
  }, [app, version]);

  useEffect(() => {
    let synced = app.getSyncInfo()?.lastAt ?? null;
    const unsubscribe = app.subscribeSync(() => {
      const at = app.getSyncInfo()?.lastAt ?? null;
      if (at !== synced) {
        synced = at;
        void refreshInbox(app);
      }
    });
    void refreshInbox(app);
    if (!import.meta.env.DEV) return unsubscribe;
    const look = () => {
      if (document.visibilityState === "visible") void refreshInbox(app);
    };
    const timer = setInterval(look, 30_000);
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      unsubscribe();
      clearInterval(timer);
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [app]);
}

/** "2 flights and 1 sighting", "3 changes", "12 photos". */
export function recordsText(flights: number, sightings: number, changes = 0, photos = 0): string {
  const parts = [flights ? t("common.count.flights", { count: flights }) : null, sightings ? t("common.count.sightings", { count: sightings }) : null, changes ? t("common.count.changes", { count: changes }) : null, photos ? t("ui.photos.total", { count: photos }) : null].filter(Boolean) as string[];
  return parts.length ? list(parts) : t("data.inbox.nothing");
}

/** The commands that write change files (docs/34), by the name they give them. */
const CHANGE_FILE = /^(edit|delete|tracks?|aircraft|airframes|issues|undo|families|settings|stats|photo)-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})/;

/** Which command made the file, from the name it gave it. */
export const madeBy = (name: string) =>
  name.startsWith("photos-") ? "./touchdown photos" : name.startsWith("add-") ? "./touchdown add" : name.startsWith("import-") ? "./touchdown import" : CHANGE_FILE.test(name) ? `./touchdown ${CHANGE_FILE.exec(name)![1]}` : "./touchdown spot";

/** What made the file and when, from the name the command gives it: the day, the time ("23:37") and a file's name. */
function fileOrigin(name: string): { kind: "spot" | "sheet" | "file" | "added" | "changed" | "photos"; day: string; time: string; file: string } | null {
  const photos = /^photos-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})/.exec(name);
  if (photos) return { kind: "photos", day: dayMonthYear(photos[1]!), time: `${photos[2]}:${photos[3]}`, file: "" };
  const typed = /^spot-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})/.exec(name);
  if (typed) return { kind: "spot", day: dayMonthYear(typed[1]!), time: `${typed[2]}:${typed[3]}`, file: "" };
  const sheet = /^sheet-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})\d{2}-(.+)\.json$/.exec(name);
  if (sheet) return { kind: "sheet", day: dayMonthYear(sheet[1]!), time: `${sheet[2]}:${sheet[3]}`, file: sheet[4]! };
  const file = /^import-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})\d{2}-(.+?)(?:-\d+)?\.json$/.exec(name);
  if (file) return { kind: "file", day: dayMonthYear(file[1]!), time: `${file[2]}:${file[3]}`, file: file[4]! };
  const added = /^add-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})/.exec(name);
  if (added) return { kind: "added", day: dayMonthYear(added[1]!), time: `${added[2]}:${added[3]}`, file: "" };
  const changed = CHANGE_FILE.exec(name);
  if (changed) return { kind: "changed", day: dayMonthYear(changed[2]!), time: `${changed[3]}:${changed[4]}`, file: "" };
  return null;
}

/**
 * "Spotting session, 22 Oct 2026 at 23:37", "Spreadsheet spotting, read on …", "File flights.xlsx, read on …" or
 * "Added from the command line, 24 Oct 2026 at 10:15", from the name the command gives the file; the name itself
 * otherwise.
 */
export function sessionLabel(name: string): string {
  const o = fileOrigin(name);
  if (!o) return name;
  const { day, time, file } = o;
  if (o.kind === "spot") return t("data.inbox.label.spot", { day, time });
  if (o.kind === "sheet") return t("data.inbox.label.sheet", { file, day, time });
  if (o.kind === "file") return t("data.inbox.label.file", { file, day, time });
  if (o.kind === "added") return t("data.inbox.label.added", { day, time });
  if (o.kind === "photos") return t("data.inbox.label.photos", { day, time });
  return t("data.inbox.label.changed", { day, time });
}

/**
 * Where the records came from, in a sentence: "your spotting session of 22 Oct 2026 at 23:37", "the spreadsheet
 * spotting.xlsx (…)", "the command line on 24 Oct 2026 at 10:15".
 */
export function sessionPhrase(name: string): string {
  const o = fileOrigin(name);
  if (!o) return name;
  const { day, time, file } = o;
  if (o.kind === "spot") return t("data.inbox.phrase.spot", { day, time });
  if (o.kind === "sheet") return t("data.inbox.phrase.sheet", { file, day, time });
  if (o.kind === "file") return t("data.inbox.phrase.file", { file, day, time });
  return t("data.inbox.phrase.commandLine", { day, time });
}
