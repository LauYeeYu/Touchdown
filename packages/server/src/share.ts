// Share links (docs/32-modes-and-sharing.md, "Sharing"): the owner's /api/shares requests, and /p/<id>, the one route
// with user content outside the sign-in. A link reads the log live: when it is opened, the server lists the log's
// tables/ folder in the owner's Google Drive, reads only the files the link's kind needs (never one in private/), and
// sends what core's shareContent picks out of them. The result is kept under the versions of the files it came from.

import { SCHEMA_VERSION, SHARE_KINDS, SHARE_TABLES, shareContent, sharePhotos, shareTracks, upgradeTableFile, type ShareAnchor, type ShareContent, type ShareKind, type ShareTables, type TableFile } from "@touchdown/core/share";
import type { TableName } from "@touchdown/core";
import { t } from "@touchdown/i18n/server";
import { googleAccess, GoogleError } from "./google.ts";
import { b64url } from "./crypto.ts";
import { uniqueViolation } from "./db.ts";
import { body, checkOrigin, Fail, grantedStamps, json, siteOrigin, standardOn, storageKey, TERMS_VERSION, toUtcIso, type Server, type StorageRow } from "./handler.ts";

/**
 * What the server keeps a link's content in, under the versions of the files it came from, and the photos' files,
 * which never change under their names (docs/25, "Share links").
 */
export interface ShareCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  getBytes?(key: string): Promise<Uint8Array | null>;
  putBytes?(key: string, value: Uint8Array): Promise<void>;
}

/** A cache in this process's memory, for the Node server and tests; the Worker uses Cloudflare's. A few photos only. */
export function memoryCache(limit = 100, photos = 12): ShareCache {
  const m = new Map<string, string>();
  const b = new Map<string, Uint8Array>();
  return {
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => {
      m.set(k, v);
      while (m.size > limit) m.delete(m.keys().next().value!);
    },
    getBytes: async (k) => b.get(k) ?? null,
    putBytes: async (k, v) => {
      b.set(k, v);
      while (b.size > photos) b.delete(b.keys().next().value!);
    },
  };
}

const fallbackCache = memoryCache();

interface ShareRow {
  id: string;
  accountId: string;
  kind: ShareKind;
  subject: string;
  anchor: string | null;
  createdAt: string;
  timesOpened: number;
  lastOpenedAt: string | null;
  /** The fingerprint of its preview, when it has one (share_previews). */
  previewFingerprint?: string | null;
  /** A whole log's link shows its photos (1) or not (0); other links always show their records' photos. */
  photos: number;
}

/** A preview's image: a PNG of at most this many bytes, its words at most this long (docs/32, "Previews"). */
const PREVIEW_BYTES = 600_000;
const PREVIEW_TITLE = 160;
const PREVIEW_TEXT = 400;
const FINGERPRINT = /^[0-9a-f]{8,64}$/;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 128 random bits, base64url: 22 characters. */
const SHARE_ID = /^[A-Za-z0-9_-]{22}$/;
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const newShareId = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

const shareJson = (s: Server, url: URL, r: ShareRow) => ({
  id: r.id,
  url: `${siteOrigin(s, url)}/p/${r.id}`,
  kind: r.kind,
  subject: r.subject || null,
  anchor: r.anchor,
  createdAt: r.createdAt,
  timesOpened: r.timesOpened,
  lastOpenedAt: r.lastOpenedAt,
  previewFingerprint: r.previewFingerprint ?? null,
  photos: r.photos !== 0,
});

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Text for an HTML attribute, or a page's text. */
export const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---------- the owner's requests ----------

/** /api/shares: the signed-in account's links. Needs a browser's session, not the command line's. */
export async function shareApi(request: Request, s: Server, url: URL, now: number, accountId: string): Promise<Response> {
  checkOrigin(request, s);
  const path = url.pathname.replace(/\/$/, "");
  const method = request.method;
  const nowIso = toUtcIso(now);

  if (method === "GET" && path === "/api/shares") {
    const rows = await s.db.all<ShareRow>(
      "SELECT shares.*, share_previews.fingerprint AS previewFingerprint FROM shares LEFT JOIN share_previews ON share_previews.shareId = shares.id WHERE shares.accountId = ? ORDER BY shares.createdAt DESC",
      [accountId],
    );
    const conn = await s.db.first<{ status: string }>("SELECT status FROM storage_connections WHERE accountId = ?", [accountId]);
    return json(200, { shares: rows.map((r) => shareJson(s, url, r)), storage: conn?.status ?? null });
  }

  if (method === "POST" && path === "/api/shares") {
    const b = await body(request);
    const kind = b.kind as ShareKind;
    if (!SHARE_KINDS.includes(kind)) throw new Fail(400, t("server.share.notKind"));
    const subject = kind === "log" ? "" : typeof b.subject === "string" && RECORD_ID.test(b.subject) ? b.subject : null;
    if (subject === null) throw new Fail(400, t("server.share.noSubject"));
    const anchor = kind === "aircraft" && typeof b.anchor === "string" && /^(flights|sightings)\/[A-Za-z0-9_-]{1,64}$/.test(b.anchor) ? b.anchor : null;

    const conn = await s.db.first<StorageRow>("SELECT * FROM storage_connections WHERE accountId = ?", [accountId]);
    if (!conn || !standardOn(s)) throw new Fail(409, t("server.share.needsStandard"));
    if (conn.status === "broken") throw new Fail(409, t("server.error.driveKeyBroken"));
    if (!(await s.db.first("SELECT accountId FROM consents WHERE accountId = ? AND termsVersion = ?", [accountId, TERMS_VERSION]))) {
      return json(409, { error: t("server.share.acceptTerms"), terms: TERMS_VERSION });
    }
    // The log's folder, found as the app finds it: the server reads the link's tables from there.
    if (!conn.location) {
      const token = await accessFor(s, conn, now);
      if (token === "broken") throw new Fail(409, t("server.error.driveKeyBroken"));
      if (!(await logFolder(s, conn, token))) throw new Fail(409, t("server.share.noLog"));
    }

    const existing = () => s.db.first<ShareRow>("SELECT * FROM shares WHERE accountId = ? AND kind = ? AND subject = ?", [accountId, kind, subject]);
    const before = await existing();
    if (before) return json(200, shareJson(s, url, before));
    const photos = b.photos === false ? 0 : 1;
    const row: ShareRow = { id: newShareId(), accountId, kind, subject, anchor, createdAt: nowIso, timesOpened: 0, lastOpenedAt: null, photos };
    let made: number;
    try {
      // Only for an account still there and not suspended: removing someone stops every link, one being made included.
      made = await s.db.run(
        "INSERT INTO shares (id, accountId, kind, subject, anchor, createdAt, timesOpened, lastOpenedAt, photos) SELECT ?, ?, ?, ?, ?, ?, 0, NULL, ? WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND suspendedAt IS NULL)",
        [row.id, accountId, kind, subject, anchor, nowIso, photos, accountId],
      );
    } catch (e) {
      // The same link made at the same moment, by another tab: that one is the link.
      const other = uniqueViolation(e) ? await existing() : null;
      if (other) return json(200, shareJson(s, url, other));
      throw e;
    }
    if (!made) throw new Fail(403, t("server.error.suspended"));
    return json(201, shareJson(s, url, row));
  }

  if (method === "DELETE" && path === "/api/shares") {
    const n = (await s.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM shares WHERE accountId = ?", [accountId]))?.n ?? 0;
    // The links and their previews together, so no preview is left without its link.
    await s.db.batch([
      { sql: "DELETE FROM share_previews WHERE shareId IN (SELECT id FROM shares WHERE accountId = ?)", params: [accountId] },
      { sql: "DELETE FROM shares WHERE accountId = ?", params: [accountId] },
    ]);
    return json(200, { stopped: n });
  }

  const one = path.match(/^\/api\/shares\/([A-Za-z0-9_-]{22})$/);
  // A whole log's link shows its photos or not (docs/25, "Share links"): the owner's choice in Share.
  if (one && method === "PUT") {
    const b = await body(request);
    if (typeof b.photos !== "boolean") throw new Fail(400, t("server.share.badOption"));
    const n = await s.db.run("UPDATE shares SET photos = ? WHERE id = ? AND accountId = ?", [b.photos ? 1 : 0, one[1]!, accountId]);
    if (!n) throw new Fail(404, t("server.error.notFound"));
    const row = await s.db.first<ShareRow>("SELECT shares.*, share_previews.fingerprint AS previewFingerprint FROM shares LEFT JOIN share_previews ON share_previews.shareId = shares.id WHERE shares.id = ?", [one[1]!]);
    return json(200, shareJson(s, url, row!));
  }
  if (one && method === "DELETE") {
    await s.db.batch([
      { sql: "DELETE FROM share_previews WHERE shareId = ? AND shareId IN (SELECT id FROM shares WHERE accountId = ?)", params: [one[1]!, accountId] },
      { sql: "DELETE FROM shares WHERE id = ? AND accountId = ?", params: [one[1]!, accountId] },
    ]);
    return json(200, { ok: true });
  }

  // A link's preview, made by the owner's browser: its words and a PNG of its map (docs/32, "Previews").
  const preview = path.match(/^\/api\/shares\/([A-Za-z0-9_-]{22})\/preview$/);
  if (preview && method === "PUT") {
    if (!(await s.db.first("SELECT id FROM shares WHERE id = ? AND accountId = ?", [preview[1]!, accountId]))) throw new Fail(404, t("server.error.notFound"));
    // The picture in base64 and the words, with room for JSON's escapes.
    const b = await body(request, Math.ceil(PREVIEW_BYTES / 3) * 4 + 4 * (PREVIEW_TITLE + PREVIEW_TEXT) + 1_000);
    const title = typeof b.title === "string" ? b.title.trim().slice(0, PREVIEW_TITLE) : "";
    const description = typeof b.description === "string" ? b.description.trim().slice(0, PREVIEW_TEXT) : "";
    const fingerprint = typeof b.fingerprint === "string" && FINGERPRINT.test(b.fingerprint) ? b.fingerprint : null;
    let image: Uint8Array | null = null;
    try {
      image = typeof b.image === "string" && b.image.length <= (PREVIEW_BYTES * 4) / 3 + 4 ? bytesOf(b.image) : null;
    } catch {
      image = null;
    }
    if (!title || !fingerprint || !image || image.length > PREVIEW_BYTES || PNG.some((byte, i) => image![i] !== byte)) throw new Fail(400, t("server.share.badPreview"));
    // Kept only while its link is: a link stopped while the picture was on its way keeps no preview (PRIVACY.md,
    // "Deleted with the link"). The link is looked for in the statement that saves it.
    const saved = await s.db.run(
      `INSERT INTO share_previews (shareId, title, description, image, fingerprint, updatedAt) SELECT ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM shares WHERE id = ? AND accountId = ?)
       ON CONFLICT (shareId) DO UPDATE SET title = excluded.title, description = excluded.description, image = excluded.image, fingerprint = excluded.fingerprint, updatedAt = excluded.updatedAt`,
      [preview[1]!, title, description, b.image as string, fingerprint, nowIso, preview[1]!, accountId],
    );
    if (!saved) throw new Fail(404, t("server.error.notFound"));
    return json(200, { ok: true });
  }

  throw new Fail(404, t("server.error.notFound"));
}

// ---------- opening a link ----------

const NOT_FOUND = () => json(404, { error: "not-found" });
const NOT_AVAILABLE = () => json(503, { error: "not-available" }, { "Retry-After": "60" });

/**
 * Requests to /p/ per address, per minute, in this instance of the server. A page of photos asks for each one, so
 * photos have their own allowance, larger.
 */
const PER_MINUTE = 120;
const PHOTOS_PER_MINUTE = 600;
const hits = new Map<string, { at: number; n: number }>();
function tooMany(request: Request, now: number, photo: boolean): boolean {
  const ip = request.headers.get("CF-Connecting-IP") ?? request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? "local";
  const key = `${photo ? "photo|" : ""}${ip}`;
  const h = hits.get(key);
  if (!h || now - h.at > 60_000) {
    hits.set(key, { at: now, n: 1 });
    if (hits.size > 10_000) hits.clear();
    return false;
  }
  return ++h.n > (photo ? PHOTOS_PER_MINUTE : PER_MINUTE);
}

/** The photo files each link may send, kept a minute in this instance, so a page of photos reads the log once. */
const photosAllowed = new Map<string, { at: number; files: Set<string> }>();
const ALLOWED_MS = 60_000;

/**
 * Flights whose tracks one request may ask for. Cloudflare's free plan lets a request make 50 calls to Google Drive,
 * the database and the cache together. A tracks request makes at most 29 besides its downloads, with nothing kept yet
 * and the content read again, so 15 track files leave room.
 */
const TRACKS_AT_ONCE = 15;
/** Track files read from Google Drive at the same time, for one request. */
const READS_AT_ONCE = 6;

/** A table file written by a newer version of the app than this server: the link waits until the server is updated. */
class NewerLog extends Error {}

/**
 * The rows of a table file as this version reads them. The server never writes the log or upgrades it: a file from an
 * older version is brought up to date here, in memory, as the app does when it reads one, and a newer one is refused.
 */
function rowsOf(text: string, table: TableName): Record<string, unknown>[] {
  const file = JSON.parse(text) as TableFile;
  if (typeof file.schemaVersion === "number" && file.schemaVersion > SCHEMA_VERSION) throw new NewerLog();
  return upgradeTableFile(file, table).rows ?? [];
}

/** Run `work` on every item, `n` at a time. */
async function inTurn<T>(items: T[], n: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

/**
 * /p/<id>: the share page, /p/<id>/content: what the link shows, /p/<id>/tracks?flights=a,b: the recorded tracks of
 * those of its flights that have one, read at once, /p/<id>/photos/<file>: a photo of its records (docs/25). Without a
 * session. A link that does not exist and one that was stopped answer the same, and so does a photo it does not show.
 */
export async function sharePage(request: Request, s: Server, url: URL, now: number, shareFiles: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: t("server.share.notAllowed") });
  const m = url.pathname.match(/^\/p\/([^/]+)(?:\/(content|tracks|preview\.png|photos\/([0-9a-f]{32}(?:-2048|-480)?\.jpg)))?\/?$/);
  const photo = m?.[3] ?? null;
  if (tooMany(request, now, !!photo)) return json(429, { error: t("server.share.tooMany") }, { "Retry-After": "60" });
  const id = m?.[1] && SHARE_ID.test(m[1]) ? m[1] : null;
  // A suspended owner's links answer as stopped ones do, and work again when the owner is reinstated (docs/33).
  const share = id ? await s.db.first<ShareRow & { ownerName: string }>("SELECT shares.*, accounts.name AS ownerName FROM shares JOIN accounts ON accounts.id = shares.accountId WHERE shares.id = ? AND accounts.suspendedAt IS NULL", [id]) : null;

  if (!m?.[2]) {
    // The page itself: the share page's own build, the same for every link, which then asks for the content. Asked for
    // whole, without the browser's If-None-Match: the files would answer 304 with no body, and the status here is the
    // link's own (404 for one that does not exist), so the browser would be sent an empty page and keep it.
    const headers = new Headers(request.headers);
    for (const h of ["If-None-Match", "If-Modified-Since"]) headers.delete(h);
    const page = await s.assets.fetch(new Request(new URL(`${shareFiles}share.html`, url), { headers }));
    const preview = share ? await s.db.first<{ title: string; description: string; fingerprint: string }>("SELECT title, description, fingerprint FROM share_previews WHERE shareId = ?", [share.id]) : null;
    if (!share || !preview || !page.ok) return new Response(page.body, { status: share ? 200 : 404, headers: page.headers });
    // The link's preview for chat apps, which read it from the page's head (Open Graph): its words and its picture.
    const image = `${siteOrigin(s, url)}/p/${share.id}/preview.png?v=${preview.fingerprint}`;
    const tags = [
      `<meta property="og:type" content="website">`,
      `<meta property="og:site_name" content="Touchdown">`,
      `<meta property="og:url" content="${attr(`${siteOrigin(s, url)}/p/${share.id}`)}">`,
      `<meta property="og:title" content="${attr(preview.title)}">`,
      preview.description ? `<meta property="og:description" content="${attr(preview.description)}">` : "",
      `<meta property="og:image" content="${attr(image)}">`,
      `<meta property="og:image:width" content="1200">`,
      `<meta property="og:image:height" content="630">`,
      `<meta name="twitter:card" content="summary_large_image">`,
    ].join("");
    const html = (await page.text()).replace(/<title>[^<]*<\/title>/, `<title>${attr(preview.title)}</title>`).replace("</head>", `${tags}</head>`);
    const out = new Headers(page.headers);
    for (const h of ["Content-Length", "ETag", "Content-Encoding"]) out.delete(h);
    return new Response(html, { status: 200, headers: out });
  }
  if (!share) return NOT_FOUND();
  if (m[2] === "preview.png") {
    const row = await s.db.first<{ image: string }>("SELECT image FROM share_previews WHERE shareId = ?", [share.id]);
    if (!row) return NOT_FOUND();
    return new Response(bytesOf(row.image), { status: 200, headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=3600" } });
  }
  const flights = m[2] === "tracks" ? [...new Set((url.searchParams.get("flights") ?? "").split(",").filter(Boolean))] : [];
  if (m[2] === "tracks" && (!flights.length || flights.length > TRACKS_AT_ONCE || !flights.every((f) => RECORD_ID.test(f)))) return json(400, { error: t("server.share.tracksAtOnce", { max: TRACKS_AT_ONCE }) });

  const conn = await s.db.first<StorageRow>("SELECT * FROM storage_connections WHERE accountId = ?", [share.accountId]);
  if (!conn || conn.status === "broken" || !standardOn(s)) return NOT_AVAILABLE();
  const cache = s.cache ?? fallbackCache;
  // A photo the link was just seen to show: from the cache, without reading the log again.
  const seen = photo ? photosAllowed.get(share.id) : null;
  if (photo && seen && now - seen.at < ALLOWED_MS) {
    if (!seen.files.has(photo)) return NOT_FOUND();
    const kept = await cache.getBytes?.(`photo|${conn.id}|${photo}`);
    if (kept) return photoResponse(kept);
  }
  try {
    const token = await accessFor(s, conn, now);
    if (token === "broken") return NOT_AVAILABLE();
    const place = await foldersOf(s, conn, token);
    if (!place) return NOT_AVAILABLE();
    const listed = new Map((await children(s, token, place.tables)).map((f) => [f.name, f] as const));
    const need = SHARE_TABLES[share.kind];
    const versions = need.map((t) => `${t}:${listed.get(`${t}.json`)?.version ?? "-"}`).join(",");
    const read = async (): Promise<ShareTables> => {
      const out: ShareTables = {};
      await Promise.all(
        need.map(async (t: TableName) => {
          const f = listed.get(`${t}.json`);
          if (f) out[t] = rowsOf(await download(s, token, f.id), t);
        }),
      );
      return out;
    };
    // The content, kept under the versions of the files it came from: the tracks' and photos' requests use it too.
    const withPhotos = share.kind !== "log" || share.photos !== 0;
    const key = `content|${share.id}|${share.kind}|${share.subject}|${share.anchor ?? ""}|${withPhotos ? "photos" : "none"}|${versions}`;
    let text = await cache.get(key);
    if (!text) {
      text = JSON.stringify(shareContent(share.kind, share.subject || null, (share.anchor as ShareAnchor | null) ?? null, await read(), { photos: withPhotos }));
      await cache.put(key, text);
    }

    if (photo) {
      // Only a file of a photo in the link's content; any other answers as a name that does not exist.
      const files = sharePhotos(JSON.parse(text) as ShareContent);
      photosAllowed.set(share.id, { at: now, files });
      if (photosAllowed.size > 1000) photosAllowed.delete(photosAllowed.keys().next().value!);
      if (!files.has(photo)) return NOT_FOUND();
      const ckey = `photo|${conn.id}|${photo}`;
      const kept = await cache.getBytes?.(ckey);
      if (kept) return photoResponse(kept);
      if (!place.photos) return NOT_FOUND();
      const [file] = await children(s, token, place.photos, `name = '${photo}'`);
      if (!file) return NOT_FOUND();
      const bytes = new Uint8Array(await (await drive(s, token, `${DRIVE}/${encodeURIComponent(file.id)}?alt=media`)).arrayBuffer());
      await cache.putBytes?.(ckey, bytes);
      return photoResponse(bytes);
    }

    if (m[2] === "content") {
      // Counted when the content is asked for, so a chat app's preview of the page is not.
      await s.db.run("UPDATE shares SET timesOpened = timesOpened + 1, lastOpenedAt = ? WHERE id = ?", [toUtcIso(now), share.id]);
      // A whole log is titled with its owner's name and shows the stamps the site's owner gave them, added here so that
      // the cache never keeps a name changed or a stamp given since.
      const granted = share.kind === "log" ? ((await grantedStamps(s, [share.accountId])).get(share.accountId) ?? []) : [];
      const body = share.kind === "log" ? `{"owner":${JSON.stringify(share.ownerName)},"granted":${JSON.stringify(granted)},${text.slice(1)}` : text;
      return new Response(body, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }

    // Only the tracks of flights the link shows; a flight outside it is left out, as one without a track is.
    const allowed = shareTracks(JSON.parse(text) as ShareContent);
    const wanted = flights.flatMap((f) => {
      const t = allowed.get(f);
      return t && RECORD_ID.test(t) ? [{ flightId: f, trackId: t }] : [];
    });
    let out = '{"tracks":{}}';
    if (wanted.length && place.tracks) {
      const names = wanted.map((w) => `name = '${w.trackId}.json'`).join(" or ");
      const files = new Map((await children(s, token, place.tracks, `(${names})`)).map((f) => [f.name, f] as const));
      const found = wanted.flatMap((w) => {
        const file = files.get(`${w.trackId}.json`);
        return file ? [{ ...w, file }] : [];
      });
      // The answer is kept whole, under the versions of its files: one call to the cache however many tracks it holds.
      const key = `tracks|${found.map((f) => `${f.flightId}:${f.file.id}:${f.file.version}`).join(",")}`;
      const kept = found.length ? await cache.get(key) : null;
      if (kept) out = kept;
      else if (found.length) {
        const tracks: Record<string, unknown[]> = {};
        await inTurn(found, READS_AT_ONCE, async (f) => {
          tracks[f.flightId] = rowsOf(await download(s, token, f.file.id), "track_points");
        });
        out = JSON.stringify({ tracks });
        await cache.put(key, out);
      }
    }
    return new Response(out, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    // Google down, the folder gone or out of reach, or a log written by a newer version: the page says the link is
    // not available right now.
    if (e instanceof GoogleError || e instanceof DriveError || e instanceof NewerLog || e instanceof TypeError || e instanceof SyntaxError) return NOT_AVAILABLE();
    throw e;
  }
}

// ---------- Google Drive, read only ----------

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";

class DriveError extends Error {}

interface DriveFile {
  id: string;
  name: string;
  version: string;
  mimeType: string;
  createdTime?: string;
}

/**
 * Short-lived access to the owner's Drive, kept in this instance's memory only, never stored. Kept by key, not by
 * connection: a key saved again (the user connected again after Google stopped the old one) is never answered with
 * access from the old one.
 */
const tokens = new Map<string, { token: string; until: number }>();

async function accessFor(s: Server, conn: StorageRow, now: number): Promise<string | "broken"> {
  const k = `${conn.id}|${conn.tokenIv}`;
  const kept = tokens.get(k);
  if (kept && kept.until > now) return kept.token;
  const access = await googleAccess(s.config.google!, await storageKey(s, conn), s.fetch ?? ((i, init) => fetch(i, init)));
  if (access === "broken") {
    // Only the key Google refused: one saved since stays as it is.
    await s.db.run("UPDATE storage_connections SET status = 'broken', statusAt = ? WHERE id = ? AND tokenIv = ?", [toUtcIso(now), conn.id, conn.tokenIv]);
    tokens.delete(k);
    return "broken";
  }
  // A minute's margin, so a token is never used as it expires.
  tokens.set(k, { token: access.accessToken, until: now + (access.expiresIn - 60) * 1000 });
  if (tokens.size > 1000) tokens.delete(tokens.keys().next().value!);
  return access.accessToken;
}

/** The mark the app puts on the Touchdown folder, so it is found wherever the user moves it (storage drive.ts). */
const MARK = "appProperties has { key='touchdown' and value='log' }";

/**
 * The log's folder in the owner's Drive: the one the connection keeps, else found by its mark (the oldest, as the app
 * uses) and kept on the connection.
 */
async function logFolder(s: Server, conn: StorageRow, token: string): Promise<string | null> {
  if (conn.location) return conn.location;
  const [found] = await children(s, token, null, `${MARK} and mimeType = '${FOLDER}'`);
  if (!found) return null;
  await s.db.run("UPDATE storage_connections SET location = ? WHERE id = ?", [found.id, conn.id]);
  conn.location = found.id;
  return found.id;
}

/** A photo's file, as it is: its name holds a hash of its content, so it is kept for good. */
function photoResponse(bytes: Uint8Array): Response {
  return new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" } });
}

/** The log's tables/, tracks/ and photos/ folders, by the connection; kept in memory. */
const folders = new Map<string, { location: string; tables: string; tracks: string; photos: string }>();

async function foldersOf(s: Server, conn: StorageRow, token: string): Promise<{ tables: string; tracks: string; photos: string } | null> {
  const location = await logFolder(s, conn, token);
  if (!location) return null;
  const kept = folders.get(conn.id);
  if (kept && kept.location === location) return kept;
  const subs = await children(s, token, location, `mimeType = '${FOLDER}'`);
  const tables = subs.find((f) => f.name === "tables")?.id;
  const tracks = subs.find((f) => f.name === "tracks")?.id ?? "";
  const photos = subs.find((f) => f.name === "photos")?.id ?? "";
  if (!tables) return null;
  const out = { location, tables, tracks, photos };
  folders.set(conn.id, out);
  return out;
}

async function drive(s: Server, token: string, url: string): Promise<Response> {
  const res = await (s.fetch ?? fetch)(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new DriveError(`Google Drive answered ${res.status}.`);
  return res;
}

/** Every file in a folder (or, with no parent, anywhere), with its version, oldest first: one request for tables/. */
async function children(s: Server, token: string, parent: string | null, also?: string): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let page = "";
  do {
    const q = [parent && `'${parent}' in parents`, "trashed = false", also].filter(Boolean).join(" and ");
    const params = new URLSearchParams({ q, fields: "nextPageToken,files(id,name,version,mimeType,createdTime)", pageSize: "1000", orderBy: "createdTime", spaces: "drive" });
    if (page) params.set("pageToken", page);
    const res = await drive(s, token, `${DRIVE}?${params}`);
    const b = (await res.json()) as { files?: DriveFile[]; nextPageToken?: string };
    out.push(...(b.files ?? []));
    page = b.nextPageToken ?? "";
  } while (page);
  return out.sort((a, b) => (a.createdTime ?? "").localeCompare(b.createdTime ?? ""));
}

async function download(s: Server, token: string, id: string): Promise<string> {
  return (await drive(s, token, `${DRIVE}/${encodeURIComponent(id)}?alt=media`)).text();
}
