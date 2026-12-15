// Photos' files that nothing uses any more (docs/25, "Removing"): left in the storage's photos/ directory by a photo
// taken off its records, or by an upload whose photos file never came. The user removes them from Settings or with
// `touchdown photos unused`. Several devices and the command line may be adding photos at the same moment, so a file
// is only unused when nothing could still come to name it.

import type { Store } from "../store.ts";
import { PHOTO_FILE_RE } from "./names.ts";

/** A file in photos/ as the storage lists it. */
export interface StoredPhotoFile {
  name: string;
  /** When it was last written, in milliseconds; unknown leaves the photo alone. */
  modified?: number;
  size?: number;
}

/** A photo whose files nothing uses: its name, the files it has in photos/, and the bytes they take. */
export interface UnusedPhoto {
  photo: string;
  files: string[];
  bytes: number;
}

const DAY = 86_400_000;
/** Files written this recently are left: an upload whose photos file or rows are still on their way. */
export const UNUSED_AFTER_DAYS = 7;
/** A photo taken off its records this recently keeps its files, so undoing that brings it back whole. */
export const REMOVED_KEPT_DAYS = 30;

const PHOTO_NAME_IN_TEXT = /[0-9a-f]{32}/g;

/**
 * The photos named anywhere in the files waiting in the inbox: a photos file's photos, a change file's photo for an
 * aircraft. Read as text, so a file of any kind or version keeps the photos it names.
 */
export function photosNamedIn(texts: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const text of texts) for (const m of text.matchAll(PHOTO_NAME_IN_TEXT)) out.add(m[0]);
  return out;
}

/**
 * The photos in photos/ that nothing uses: no photo of the log names them (one taken off its records in the last
 * REMOVED_KEPT_DAYS still does), no aircraft or flight shows them as its picture, no file in the inbox names them
 * (`waiting`, from photosNamedIn), and every one of their files was written more than UNUSED_AFTER_DAYS ago. The log
 * must be read after the inbox: a photo imported meanwhile is then in one or the other. Files whose names Touchdown
 * did not make are left alone.
 */
export function unusedPhotos(store: Store, files: StoredPhotoFile[], waiting: Set<string>, now: number): UnusedPhoto[] {
  const used = new Set(waiting);
  for (const p of store.allWithDeleted("photos")) {
    if (!p.deleted || now - (Date.parse(p.updatedAt) || 0) < REMOVED_KEPT_DAYS * DAY) used.add(p.file);
  }
  for (const a of store.all("airframes")) if (a.picture) used.add(a.picture);
  for (const f of store.all("flights")) if (f.picture) used.add(f.picture);

  const byPhoto = new Map<string, StoredPhotoFile[]>();
  for (const f of files) {
    const m = PHOTO_FILE_RE.exec(f.name);
    if (!m) continue;
    byPhoto.set(m[1]!, [...(byPhoto.get(m[1]!) ?? []), f]);
  }
  const out: UnusedPhoto[] = [];
  for (const [photo, list] of byPhoto) {
    if (used.has(photo)) continue;
    if (!list.every((f) => f.modified !== undefined && now - f.modified >= UNUSED_AFTER_DAYS * DAY)) continue;
    out.push({ photo, files: list.map((f) => f.name).sort(), bytes: list.reduce((n, f) => n + (f.size ?? 0), 0) });
  }
  return out.sort((a, b) => a.photo.localeCompare(b.photo));
}
