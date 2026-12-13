// The user's own photos in the browser (docs/25, "Viewing"): read from the storage's photos/ directory through sync's
// access, only when on screen, a few at a time, and kept in the browser up to 300 MB, the least recently viewed
// dropped first, so a photo seen once opens at once and offline. On a share link they come from the link itself.

import { useEffect, useState } from "react";
import { PHOTO_SIZES, photoFileName, photoName, photoTakenAt, photoTimeAtPlace, readPhotoFacts, type Photo, type PhotoFacts, type PhotoSize } from "@touchdown/core";
import { useApp } from "../data/context.tsx";
import type { AppData } from "../data/app.ts";
import type { StoragePhotos } from "../data/sync.ts";
import { readQueue } from "./readQueue.ts";

const CACHE = "touchdown-photos";
const INDEX = "td-photo-index";
const KEEP_BYTES = 300_000_000;
const AT_ONCE = 6;
/**
 * A photo that could not be read (the storage not connected yet, a request that failed) is asked for again after these
 * waits, and when the browser comes back online, so it does not stay a blur.
 */
const AGAIN_MS = [1500, 4000, 10_000, 30_000];

export type PhotoState = { url: string | null; state: "loading" | "ready" | "missing" | "offline" };

/** Object URLs made this session, by file name, so a photo is decoded once per page; and their data, for its details. */
const urls = new Map<string, string>();
const blobs = new Map<string, Blob>();
const pending = new Map<string, Promise<string | null | "offline">>();
/**
 * The reads, AT_ONCE at a time, and two more for the photo open in the viewer, which goes before every thumbnail
 * still waiting (lib/readQueue.ts): a review of hundreds of photos asks for hundreds of thumbnails.
 */
const reads = readQueue(AT_ONCE, 2);

/** The review's choices kept in this browser, by photos file (components/PhotoReview.tsx). */
export const REVIEW_KEY = "td-photo-review:";

/** Remove the photos kept in this browser and the review's choices, with the browser's copy of the log. */
export async function forgetPhotos(): Promise<void> {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  for (const made of halved.values()) void made.then((url) => url && URL.revokeObjectURL(url));
  halved.clear();
  blobs.clear();
  facts.clear();
  try {
    await globalThis.caches?.delete(CACHE);
  } catch {
    // Storage the browser does not allow: there is nothing to remove.
  }
  try {
    localStorage.removeItem(INDEX);
    for (const k of Object.keys(localStorage)) if (k.startsWith(REVIEW_KEY)) localStorage.removeItem(k);
  } catch {
    // As above.
  }
}

/** When each kept file was last viewed, and its size: for dropping the oldest. */
function readIndex(): Record<string, [number, number]> {
  try {
    return JSON.parse(localStorage.getItem(INDEX) ?? "{}") as Record<string, [number, number]>;
  } catch {
    return {};
  }
}

function writeIndex(index: Record<string, [number, number]>) {
  try {
    localStorage.setItem(INDEX, JSON.stringify(index));
  } catch {
    // Not kept: the photos are read again next time.
  }
}

const keyOf = (name: string) => new Request(`/__photos/${name}`);

async function fromCache(name: string): Promise<Blob | null> {
  try {
    const hit = await (await caches.open(CACHE)).match(keyOf(name));
    if (!hit) return null;
    const index = readIndex();
    if (index[name]) {
      index[name] = [index[name][0], Date.now()];
      writeIndex(index);
    }
    return await hit.blob();
  } catch {
    return null;
  }
}

async function keep(name: string, blob: Blob): Promise<void> {
  try {
    const cache = await caches.open(CACHE);
    await cache.put(keyOf(name), new Response(blob, { headers: { "Content-Type": "image/jpeg" } }));
    const index = readIndex();
    index[name] = [blob.size, Date.now()];
    let total = Object.values(index).reduce((n, [bytes]) => n + bytes, 0);
    for (const [old] of Object.entries(index).sort((a, b) => a[1][1] - b[1][1])) {
      if (total <= KEEP_BYTES) break;
      if (old === name) continue;
      total -= index[old]![0];
      delete index[old];
      await cache.delete(keyOf(old));
    }
    writeIndex(index);
  } catch {
    // A private window or a full disk: shown, not kept.
  }
}

/**
 * A photo's file as an object URL: kept in the browser, else read from the storage. Null when the file is gone.
 * `urgent` for a file the person is waiting on, such as the photo open in the viewer: it is read first.
 */
export function photoFileUrl(app: AppData, name: string, urgent = false): Promise<string | null | "offline"> {
  const made = urls.get(name);
  if (made) return Promise.resolve(made);
  let p = pending.get(name);
  if (p && urgent) reads.hurry(name);
  if (!p) {
    p = reads.run(name, async () => {
      let blob = await fromCache(name);
      if (!blob) {
        // Undefined: the storage could not be read now. Null: it has no such file.
        const data = await app.sync?.photos()?.read(name).catch(() => undefined);
        if (data === null) return null;
        if (data) {
          blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: "image/jpeg" });
          void keep(name, blob);
        } else {
          // In development, without a storage: data/private/photos/ through the dev server (vite.config.ts).
          if (!import.meta.env.DEV) return "offline" as const;
          const res = await fetch(`/__local/photos/${name}`, { headers: { "X-Touchdown": "1" } }).catch(() => null);
          if (!res?.ok) return "offline" as const;
          blob = await res.blob();
        }
      }
      const url = URL.createObjectURL(blob);
      urls.set(name, url);
      // The export's data, for the viewer's details; the copies carry no metadata.
      if (name === photoFileName(name.slice(0, 32), "original")) blobs.set(name, blob);
      return url;
    }, urgent)
      .catch(() => "offline" as const)
      .finally(() => pending.delete(name));
    pending.set(name, p);
  }
  return p;
}

/**
 * A photo at a size, as a URL to show: from the link on a share page, else read as above, first when `urgent` (the
 * viewer's photo), and back in its place among the others once the photo is no longer shown.
 */
export function usePhotoFile(photo: Pick<Photo, "file"> | null, size: PhotoSize, urgent = false): PhotoState {
  const { app } = useApp();
  const name = photo ? photoFileName(photo.file, size) : null;
  const link = name ? app.photoLink(name) : null;
  const [state, setState] = useState<PhotoState>(() => (link ? { url: link, state: "ready" } : name && urls.has(name) ? { url: urls.get(name)!, state: "ready" } : { url: null, state: "loading" }));
  useEffect(() => {
    if (!name) return;
    if (link) {
      setState({ url: link, state: "ready" });
      return;
    }
    let live = true;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      void photoFileUrl(app, name, urgent).then((url) => {
        if (!live) return;
        if (url === "offline" && tries < AGAIN_MS.length) timer = setTimeout(load, AGAIN_MS[tries++]);
        setState(url === "offline" ? { url: null, state: "offline" } : url ? { url, state: "ready" } : { url: null, state: "missing" });
      });
    };
    const online = () => {
      clearTimeout(timer);
      tries = 0;
      load();
    };
    setState(urls.has(name) ? { url: urls.get(name)!, state: "ready" } : { url: null, state: "loading" });
    load();
    window.addEventListener("online", online);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("online", online);
      if (urgent) reads.ease(name);
    };
  }, [app, name, link, urgent]);
  return state;
}

/**
 * A copy's size in pixels: its photo fitted inside the copy's edge, never made larger (core PHOTO_SIZES). A photo of no
 * known size gives 0 × 0, so its copy is shown as it is.
 */
export function copySize(photo: Pick<Photo, "width" | "height">, size: PhotoSize): [number, number] {
  const [w, h] = [photo.width ?? 0, photo.height ?? 0];
  const f = size === "original" ? 1 : Math.min(1, PHOTO_SIZES[size] / Math.max(w, h, 1));
  return [w * f, h * f];
}

/**
 * How many times a copy `natural` pixels across is halved before it fills a box `box` CSS pixels across (as
 * `object-fit: cover` fills it) at `dpr` device pixels to the CSS pixel: as long as its half still covers the box. A
 * browser shrinking a photo three or four times over in one step skips pixels, so thin lines come out broken and edges
 * stepped (a 2,048 px copy in a card). Drawn at exactly half, each pixel is the mean of four, and the browser draws
 * the less than twice that is left smoothly.
 */
export function halvings(natural: [number, number], box: [number, number], dpr: number): number {
  const [w, h] = natural;
  const [bw, bh] = box;
  if (!(w > 0 && h > 0 && bw > 0 && bh > 0 && dpr > 0)) return 0;
  const scale = Math.max((bw * dpr) / w, (bh * dpr) / h);
  return Math.max(0, Math.floor(Math.log2(1 / scale)));
}

/** The copies made smaller (`halvedPhotoUrl`), by URL and times halved, kept for the page as `urls` are. */
const halved = new Map<string, Promise<string | null>>();

/** A photo's file at `url` halved `times` times, as a URL to show, or null if it could not be drawn. */
export function halvedPhotoUrl(url: string, times: number): Promise<string | null> {
  const key = `${url}#${times}`;
  let made = halved.get(key);
  if (!made) {
    made = (async () => {
      const img = new Image();
      img.src = url;
      await img.decode();
      let from: CanvasImageSource = img;
      let [w, h] = [img.naturalWidth, img.naturalHeight];
      for (let i = 0; i < times; i++) {
        [w, h] = [Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2))];
        const half = new OffscreenCanvas(w, h);
        const g = half.getContext("2d")!;
        g.imageSmoothingQuality = "high";
        g.drawImage(from, 0, 0, w, h);
        from = half;
      }
      return URL.createObjectURL(await (from as OffscreenCanvas).convertToBlob({ type: "image/jpeg", quality: 0.9 }));
    })().catch(() => null);
    halved.set(key, made);
  }
  return made;
}

/** What an export's metadata says (core readPhotoFacts) and its size, by file name. */
const facts = new Map<string, { facts: PhotoFacts; bytes: number }>();

/**
 * A photo's metadata, read from its export once that is in (the viewer reads it to show it): from this browser's copy,
 * or on a share link from the link. Null until then, and when it cannot be read.
 */
export function usePhotoFacts(photo: Pick<Photo, "file"> | null, ready: boolean): { facts: PhotoFacts; bytes: number } | null {
  const { app } = useApp();
  const name = photo ? photoFileName(photo.file, "original") : null;
  const [state, setState] = useState(() => (name ? (facts.get(name) ?? null) : null));
  useEffect(() => {
    if (!name) return setState(null);
    const known = facts.get(name);
    if (known) return setState(known);
    setState(null);
    if (!ready) return;
    let live = true;
    const link = app.photoLink(name);
    const blob = blobs.get(name);
    void (async () => {
      const data = blob ?? (link ? await fetch(link).then((r) => (r.ok ? r.blob() : null)) : null);
      if (!data) return;
      // The metadata is at the start of the file, before the image.
      const got = { facts: readPhotoFacts(new Uint8Array(await data.slice(0, 512 * 1024).arrayBuffer())), bytes: data.size };
      facts.set(name, got);
      if (live) setState(got);
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [app, name, ready]);
  return state;
}

/** Why adding photos failed, for the message. */
export class PhotoAddFailed extends Error {
  constructor(readonly reason: "noStorage" | "full" | "unreadable" | "failed", readonly file?: string) {
    super(reason);
  }
}

async function jpegOf(bitmap: ImageBitmap, edge: number | null, quality: number): Promise<{ blob: Blob; width: number; height: number }> {
  const f = edge ? Math.min(1, edge / Math.max(bitmap.width, bitmap.height)) : 1;
  const width = Math.max(1, Math.round(bitmap.width * f));
  const height = Math.max(1, Math.round(bitmap.height * f));
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(bitmap, 0, 0, width, height);
  return { blob: await canvas.convertToBlob({ type: "image/jpeg", quality }), width, height };
}

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

/** A photo's 2,048 px and 480 px copies, made here without its metadata. */
async function copiesOf(bitmap: ImageBitmap): Promise<{ display: Uint8Array; thumb: Uint8Array }> {
  return { display: await bytesOf((await jpegOf(bitmap, PHOTO_SIZES.display, 0.84)).blob), thumb: await bytesOf((await jpegOf(bitmap, PHOTO_SIZES.thumb, 0.8)).blob) };
}

/**
 * A photo's export put back in the storage from a backup that holds the photos' files (docs/25, "Backups"), with its
 * two copies made again, as `addPhotoFiles` makes them. `name` is the export's name in photos/.
 */
export async function putBackPhoto(photos: StoragePhotos, name: string, original: Uint8Array): Promise<void> {
  const bitmap = await createImageBitmap(new Blob([original as BlobPart], { type: "image/jpeg" }), { imageOrientation: "from-image" });
  try {
    const base = name.replace(/\.jpg$/, "");
    const { display, thumb } = await copiesOf(bitmap);
    await photos.write(photoFileName(base, "original"), original);
    await photos.write(photoFileName(base, "display"), display);
    await photos.write(photoFileName(base, "thumb"), thumb);
  } finally {
    bitmap.close();
  }
}

/**
 * Photos chosen on a record's page (docs/25, "Adding photos in the web app"), as `touchdown photos` adds them: a JPEG
 * goes to the storage as it is, with its metadata, beside a 2,048 px and a 480 px copy made here without any; a photo
 * in another format is kept as a JPEG of its full size. Then the rows, after the record's own photos, each dated at the
 * record's airport when the camera kept another time zone (core photoTimeAtPlace).
 */
export async function addPhotoFiles(app: AppData, owner: { table: "flights" | "sightings"; id: string }, files: File[], progress: (done: number) => void): Promise<number> {
  const photos = app.sync?.photos();
  if (!photos) throw new PhotoAddFailed("noStorage");
  const rows = [];
  let done = 0;
  for (const file of files) {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      throw new PhotoAddFailed("unreadable", file.name);
    }
    try {
      const jpeg = file.type === "image/jpeg" || /\.jpe?g$/i.test(file.name);
      const original = jpeg ? await bytesOf(file) : await bytesOf((await jpegOf(bitmap, null, 0.92)).blob);
      const facts = readPhotoFacts(original);
      const base = await photoName(original);
      const { display, thumb } = await copiesOf(bitmap);
      const tiny = (await jpegOf(bitmap, 24, 0.5)).blob;
      const preview = await new Promise<string>((done) => {
        const r = new FileReader();
        r.onload = () => done(String(r.result));
        r.readAsDataURL(tiny);
      });
      try {
        await photos.write(photoFileName(base, "original"), original);
        await photos.write(photoFileName(base, "display"), display);
        await photos.write(photoFileName(base, "thumb"), thumb);
      } catch (e) {
        throw new PhotoAddFailed((e as Error).name === "StorageFull" ? "full" : "failed", file.name);
      }
      rows.push({ ownerTable: owner.table, ownerId: owner.id, file: base, width: bitmap.width, height: bitmap.height, bytes: original.length + display.length + thumb.length, takenAt: photoTimeAtPlace(app.store, app.ref, photoTakenAt(facts), owner), source: file.name.slice(0, 300), preview });
    } finally {
      bitmap.close();
    }
    progress(++done);
  }
  return app.addPhotos(rows).length;
}
