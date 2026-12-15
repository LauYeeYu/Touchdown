// Photos' files that nothing uses any more (docs/25, "Removing"), found and removed from Settings › Data, as
// `touchdown photos unused` does from the command line. Other devices and the command line may be adding photos at the
// same moment, so the inbox is read before the log is synced: a photo imported elsewhere meanwhile is then named in one
// or the other. Nothing is looked at when a file of either could not be read.

import { photosNamedIn, unusedPhotos, type UnusedPhoto } from "@touchdown/core";
import type { AppData } from "./app.ts";

export type UnusedLook = { unused: UnusedPhoto[] } | { problem: "unreadable" | "notSynced" | "noRows" };

const decoder = new TextDecoder();

/** The photos whose files nothing uses, as the storage and the log are now. */
export async function findUnusedPhotos(app: AppData): Promise<UnusedLook> {
  const inbox = app.sync?.inbox();
  const photos = app.sync?.photos();
  if (!app.sync || !inbox || !photos) return { problem: "notSynced" };
  const texts: string[] = [];
  for (const name of await inbox.list()) {
    const data = await inbox.read(name).catch(() => null);
    if (!data) return { problem: "unreadable" };
    texts.push(decoder.decode(data));
  }
  await app.sync.run();
  const info = app.sync.info;
  if (info.state === "failed" || info.state === "offline" || info.state === "permission" || info.state === "update" || info.state === "full" || info.problems.length) return { problem: "notSynced" };
  const files = await photos.files();
  // A log that holds no photos though the storage holds their files may not have been read: a file removed is gone.
  if (files.length && !app.store.allWithDeleted("photos").length) return { problem: "noRows" };
  return { unused: unusedPhotos(app.store, files, photosNamedIn(texts), Date.now()) };
}

/**
 * Remove the files of the photos found, those still unused when looked for again now: the user may have taken a while
 * to say yes. Returns the photos removed.
 */
export async function removeUnusedPhotos(app: AppData, found: UnusedPhoto[]): Promise<UnusedLook> {
  const again = await findUnusedPhotos(app);
  const photos = app.sync?.photos();
  if ("problem" in again || !photos) return "problem" in again ? again : { problem: "notSynced" };
  const still = new Set(again.unused.map((u) => u.photo));
  const removed = found.filter((u) => still.has(u.photo));
  for (const u of removed) for (const f of u.files) await photos.remove(f);
  return { unused: removed };
}
