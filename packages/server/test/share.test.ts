// Share links on the server (docs/32-modes-and-sharing.md, "Sharing"): the owner makes and stops them; anyone with
// the address reads what the link shows, picked out of the owner's log in Google Drive when it is opened. The fake
// Drive here keeps a made-up log in the JSON tables layout and records every request, so the tests can check that a
// link never reads a file in private/.

import { describe, expect, it } from "vitest";
import { addPhotos, attachTrack, FILE_TABLES, photoFileNames, RefIndex, saveFlight, saveSighting, Store, stringifyTableFile, tableFilePath, toTableFile } from "@touchdown/core";
import { loadRefTables } from "@touchdown/refdata";
import { handle, memoryCache, TERMS_VERSION, type Server } from "../src/index.ts";
import { sealToken } from "../src/crypto.ts";
import { sqliteFile } from "../src/node.ts";

const SITE = "https://touchdown.example";
const SETUP = "a-long-setup-secret-for-tests";
const KEY = Buffer.alloc(32, 7).toString("base64");
const keyOf = (password: string) => Buffer.from(password.padEnd(32, "#").slice(0, 32)).toString("base64url");
const FOLDER_MIME = "application/vnd.google-apps.folder";
// Made-up private values that no link may show.
const TICKET = "0009990000401/1";
const BOOKING = "ZZ4PNR";
const ref = new RefIndex(loadRefTables());

type Jar = { cookie: string | null };

async function call(s: Server, jar: Jar, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { Accept: "application/json", ...extra };
  if (method !== "GET") headers.Origin = SITE;
  if (jar.cookie) headers.Cookie = jar.cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await handle(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), s);
  for (const set of res.headers.getSetCookie()) if (set.startsWith("td_session=")) jar.cookie = /Max-Age=0/.test(set) ? null : set.split(";")[0]!;
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // not JSON
  }
  return { status: res.status, json, text, res };
}

/** A Google Drive holding one Touchdown folder, answering the few requests the server makes. */
function fakeDrive() {
  const files = new Map<string, { id: string; name: string; parent: string; mimeType: string; version: number; content: string }>();
  let next = 0;
  const add = (parent: string, name: string, content: string, mimeType = "application/json") => {
    // As long as Google's ids are.
    const id = `fakeDriveFile${String(++next).padStart(20, "0")}`;
    files.set(id, { id, name, parent, mimeType, version: 1, content });
    return id;
  };
  const root = add("root", "Touchdown", "", FOLDER_MIME);
  const folder = (name: string) => [...files.values()].find((f) => f.parent === root && f.name === name)?.id ?? add(root, name, "", FOLDER_MIME);
  /** Write a file at a path in the Touchdown folder, as a device's sync does: a new version each time. */
  const write = (path: string, content: string) => {
    const [dir, name] = path.includes("/") ? (path.split("/") as [string, string]) : ["", path];
    const parent = dir ? folder(dir) : root;
    const f = [...files.values()].find((x) => x.parent === parent && x.name === name);
    if (f) {
      f.content = content;
      f.version++;
    } else add(parent, name, content);
  };
  const pathOf = (id: string) => {
    const f = files.get(id)!;
    const p = files.get(f.parent);
    return p && p.id !== root ? `${p.name}/${f.name}` : f.name;
  };
  const downloads: string[] = [];
  const lists: string[] = [];
  const drive = { marked: true };
  const handler = async (url: URL): Promise<Response> => {
    if (url.pathname === "/drive/v3/files") {
      const q = url.searchParams.get("q")!;
      // The Touchdown folder, found by the mark the app puts on it.
      if (q.includes("appProperties has { key='touchdown' and value='log' }")) {
        lists.push("(mark)");
        return Response.json({ files: drive.marked ? [{ id: root, name: "Touchdown", version: "1", mimeType: FOLDER_MIME, createdTime: "2026-01-01T00:00:00Z" }] : [] });
      }
      const parent = /'([^']+)' in parents/.exec(q)![1]!;
      // One name, or several joined with "or".
      const names = [...q.matchAll(/name = '([^']+)'/g)].map((x) => x[1]!);
      const onlyFolders = q.includes(`mimeType = '${FOLDER_MIME}'`);
      lists.push(files.get(parent)?.name ?? parent);
      const found = [...files.values()].filter((f) => f.parent === parent && (!names.length || names.includes(f.name)) && (!onlyFolders || f.mimeType === FOLDER_MIME));
      return Response.json({ files: found.map((f) => ({ id: f.id, name: f.name, version: String(f.version), mimeType: f.mimeType })) });
    }
    const m = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
    if (m && url.searchParams.get("alt") === "media") {
      const f = files.get(decodeURIComponent(m[1]!));
      if (!f) return new Response("not found", { status: 404 });
      downloads.push(pathOf(f.id));
      return new Response(f.content);
    }
    return new Response("not found", { status: 404 });
  };
  return { root, write, handler, downloads, lists, drive };
}

/** A made-up log written to the fake Drive as the JSON tables backend lays it out. */
function writeLog(drive: ReturnType<typeof fakeDrive>, store: Store) {
  drive.write("manifest.json", JSON.stringify({ schema: "touchdown", schemaVersion: 7, backend: "json_tables", tables: {}, lastWriter: "dev_test" }));
  for (const t of FILE_TABLES) drive.write(tableFilePath(t), stringifyTableFile(toTableFile(store, t)));
  const points = toTableFile(store, "track_points");
  const byTrack = new Map<string, Record<string, unknown>[]>();
  for (const r of points.rows) byTrack.set(String(r.trackId), [...(byTrack.get(String(r.trackId)) ?? []), r]);
  for (const [trackId, rows] of byTrack) drive.write(`tracks/${trackId}.json`, stringifyTableFile({ ...points, rows }));
}

let connections = 0;

async function site() {
  let t = Date.parse("2026-10-24T09:00:00Z");
  const drive = fakeDrive();
  const google = { broken: false, refreshed: 0, methods: [] as string[] };
  const s: Server = {
    db: sqliteFile(":memory:"),
    config: { origins: [SITE], setupToken: SETUP, google: { clientId: "client", clientSecret: "secret" }, tokenKey: KEY },
    now: () => t,
    cache: memoryCache(),
    assets: { fetch: async (req) => new Response(`file ${new URL(req.url).pathname}`, { headers: { "Content-Type": "text/html" } }) },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.host === "oauth2.googleapis.com") {
        google.refreshed++;
        return google.broken ? Response.json({ error: "invalid_grant" }, { status: 400 }) : Response.json({ access_token: "access-1", expires_in: 3599 });
      }
      if (url.host === "www.googleapis.com") {
        expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer access-1");
        google.methods.push(init?.method ?? "GET");
        return drive.handler(url);
      }
      return new Response("not found", { status: 404 });
    },
  };
  const owner: Jar = { cookie: null };
  expect((await call(s, owner, "POST", "/auth/setup", { setupToken: SETUP, name: "Owner", email: "owner@example.org", key: keyOf("owner password") })).status).toBe(200);
  const me = (await call(s, owner, "GET", "/auth/me")).json;
  // Standard mode connected, as Settings does through Google (tested in server.test.ts).
  // A connection of its own, so what the server keeps in memory for one (its Drive access, its folders) starts empty.
  const id = `conn-${++connections}`;
  const sealed = await sealToken(KEY, JSON.stringify({ refresh_token: "refresh-1" }), `${id}|${me.id}`);
  await s.db.run(
    `INSERT INTO storage_connections (id, accountId, backend, format, location, externalAccount, scope, tokenCiphertext, tokenIv, tokenKeyId, tokenFormat, status, statusAt, createdAt, lastUsedAt)
     VALUES (?, ?, 'gdrive', 'json_tables', NULL, 'owner@gmail.example', 'drive.file', ?, ?, '1', 1, 'ok', ?, ?, NULL)`,
    [id, String(me.id), sealed.ciphertext, sealed.iv, "2026-10-24T09:00:00Z", "2026-10-24T09:00:00Z"],
  );
  await call(s, owner, "POST", "/api/storage/terms", { version: TERMS_VERSION });

  const store = new Store({ deviceId: "dev_test", now: () => t });
  const shared = saveFlight(store, ref, { scheduledDate: "2026-03-14", flightNumber: "XY401", fromRaw: "EGLL", toRaw: "KJFK", registrationRaw: "G-ZZSC", typeCode: "A359", seat: "12A", ticketNumber: TICKET, bookingRef: BOOKING }).row;
  const other = saveFlight(store, ref, { scheduledDate: "2026-04-02", flightNumber: "XY402", fromRaw: "KJFK", toRaw: "EGLL", registrationRaw: "G-ZZSC", typeCode: "A359" }).row;
  saveSighting(store, ref, { seenOn: "2026-05-01", airportRaw: "EGLL", registrationRaw: "G-ZZSC", typeCode: "A359" });
  const points = Array.from({ length: 5 }, (_, i) => ({ t: 1773500000 + i * 60, lat: 51.47 + i * 0.1, lon: -0.45 - i * 0.5, altitudeFt: 30000, groundSpeedKt: 450, headingDeg: 280 }));
  attachTrack(store, shared.id, points, { provider: "fr24_csv", attribution: "Track data: test", coverage: "partial" });
  attachTrack(store, other.id, points, { provider: "fr24_csv", attribution: "Track data: test", coverage: "partial" });
  writeLog(drive, store);
  return { s, owner, drive, google, store, shared, other, tick: (ms: number) => (t += ms) };
}

const make = (t: Awaited<ReturnType<typeof site>>, body: Record<string, unknown>) => call(t.s, t.owner, "POST", "/api/shares", body);
const open = (s: Server, path: string, ip = "203.0.113.7") => call(s, { cookie: null }, "GET", path, undefined, { "CF-Connecting-IP": ip });

describe("making share links", () => {
  it("needs Standard and the current terms, makes one link per thing, lists and stops them", async () => {
    const t = await site();
    await t.s.db.run("DELETE FROM consents");
    expect((await make(t, { kind: "flight", subject: t.shared.id })).json).toMatchObject({ terms: TERMS_VERSION });
    await call(t.s, t.owner, "POST", "/api/storage/terms", { version: TERMS_VERSION });

    expect((await make(t, { kind: "flight", subject: "../../etc" })).status).toBe(400);
    expect((await make(t, { kind: "boarding pass", subject: t.shared.id })).status).toBe(400);
    // No log in the Drive yet: no link.
    t.drive.drive.marked = false;
    expect((await make(t, { kind: "flight", subject: t.shared.id })).status).toBe(409);
    t.drive.drive.marked = true;
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    expect(made.status).toBe(201);
    expect(String(made.json.url)).toMatch(new RegExp(`^${SITE}/p/[A-Za-z0-9_-]{22}$`));
    expect((await make(t, { kind: "flight", subject: t.shared.id })).json.id).toBe(made.json.id);
    const log = await make(t, { kind: "log" });
    expect((await make(t, { kind: "log" })).json.id).toBe(log.json.id);
    expect(((await call(t.s, t.owner, "GET", "/api/shares")).json.shares as unknown[]).length).toBe(2);
    expect((await call(t.s, { cookie: null }, "GET", "/api/shares")).status).toBe(401);

    expect((await call(t.s, t.owner, "DELETE", `/api/shares/${made.json.id}`)).status).toBe(200);
    expect((await open(t.s, `/p/${made.json.id}/content`)).status).toBe(404);
    expect((await call(t.s, t.owner, "DELETE", "/api/shares")).json).toMatchObject({ stopped: 1 });
    expect((await call(t.s, t.owner, "GET", "/api/shares")).json.shares).toEqual([]);
  });

  it("shows a preview the owner's browser made to chat apps, and drops it with the link", async () => {
    const t = await site();
    t.s.assets = { fetch: async () => new Response("<html><head><title>Touchdown</title></head><body></body></html>", { headers: { "Content-Type": "text/html" } }) };
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    const id = made.json.id as string;
    // Without a preview, the page as built.
    expect((await open(t.s, `/p/${id}`)).text).not.toContain("og:image");
    expect((await open(t.s, `/p/${id}/preview.png`)).status).toBe(404);

    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const put = (body: Record<string, unknown>) => call(t.s, t.owner, "PUT", `/api/shares/${id}/preview`, body);
    expect((await put({ title: "XY401: London to New York", description: "14 Mar 2026", image: "bm90IGEgcG5n", fingerprint: "0a1b2c3d" })).status).toBe(400);
    expect((await put({ title: "XY401: London to New York", description: "14 Mar 2026 · <b>", image: png, fingerprint: "0a1b2c3d" })).status).toBe(200);
    // A real picture is tens of kilobytes, up to 600 KB. Larger is refused.
    const sized = (n: number) => Buffer.concat([Buffer.from(png, "base64"), Buffer.alloc(n)]).toString("base64");
    expect((await put({ title: "XY401: London to New York", image: sized(590_000), fingerprint: "0a1b2c3d" })).status).toBe(200);
    expect([400, 413]).toContain((await put({ title: "XY401: London to New York", image: sized(610_000), fingerprint: "0a1b2c3d" })).status);
    expect((await put({ title: "XY401: London to New York", description: "14 Mar 2026 · <b>", image: png, fingerprint: "0a1b2c3d" })).status).toBe(200);
    const page = await open(t.s, `/p/${id}`);
    expect(page.text).toContain(`<meta property="og:title" content="XY401: London to New York">`);
    expect(page.text).toContain("14 Mar 2026 · &lt;b&gt;");
    expect(page.text).toContain(`/p/${id}/preview.png?v=0a1b2c3d`);
    expect(page.text).toContain("<title>XY401: London to New York</title>");
    const image = await open(t.s, `/p/${id}/preview.png`);
    expect(image.res.headers.get("Content-Type")).toBe("image/png");
    // Opening the preview is not counted as opening the link.
    expect((await call(t.s, t.owner, "GET", "/api/shares")).json.shares).toMatchObject([{ previewFingerprint: "0a1b2c3d", timesOpened: 0 }]);

    await call(t.s, t.owner, "DELETE", `/api/shares/${id}`);
    expect(await t.s.db.first("SELECT shareId FROM share_previews")).toBeNull();
    expect((await open(t.s, `/p/${id}/preview.png`)).status).toBe(404);
  });

  it("keeps no preview for a link stopped while its picture was on its way", async () => {
    const t = await site();
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    const id = made.json.id as string;
    // The owner stops the link just after the preview's request found it.
    const first = t.s.db.first.bind(t.s.db);
    let stopped = false;
    t.s.db = {
      ...t.s.db,
      first: async <T,>(sql: string, params?: (string | number | null)[]) => {
        const r = await first<T>(sql, params);
        if (!stopped && sql.startsWith("SELECT id FROM shares WHERE id = ?")) {
          stopped = true;
          await t.s.db.run("DELETE FROM shares WHERE id = ?", [id]);
        }
        return r;
      },
    };
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    expect((await call(t.s, t.owner, "PUT", `/api/shares/${id}/preview`, { title: "XY401: London to New York", image: png, fingerprint: "0a1b2c3d" })).status).toBe(404);
    expect(await t.s.db.first("SELECT shareId FROM share_previews")).toBeNull();
  });

  it("stops a suspended owner's links, and opens them again when reinstated", async () => {
    const t = await site();
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    await t.s.db.run("UPDATE accounts SET suspendedAt = ?", ["2026-10-24T09:00:00Z"]);
    expect((await open(t.s, `/p/${made.json.id}`)).status).toBe(404);
    expect((await open(t.s, `/p/${made.json.id}/content`)).json).toEqual({ error: "not-found" });
    await t.s.db.run("UPDATE accounts SET suspendedAt = NULL");
    expect((await open(t.s, `/p/${made.json.id}/content`)).status).toBe(200);
  });

  it("stops every link when the owner leaves Standard", async () => {
    const t = await site();
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    await call(t.s, t.owner, "POST", "/api/storage/disconnect");
    expect((await open(t.s, `/p/${made.json.id}/content`)).status).toBe(404);
    expect(await t.s.db.first("SELECT id FROM shares")).toBeNull();
  });
});

describe("opening a share link", () => {
  it("serves the page, and the same not-found for a link that never existed", async () => {
    const t = await site();
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    const page = await open(t.s, `/p/${made.json.id}`);
    expect(page.status).toBe(200);
    expect(page.text).toBe("file /share-files/share.html");
    expect(page.res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(page.res.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(page.res.headers.get("Cache-Control")).toContain("no-transform");
    // No analytics and no Google on a shared page.
    expect(page.res.headers.get("Content-Security-Policy")).not.toContain("cloudflareinsights");
    expect(page.res.headers.get("Content-Security-Policy")).not.toContain("google");
    const missing = await open(t.s, "/p/AAAAAAAAAAAAAAAAAAAAAA");
    expect(missing.status).toBe(404);
    expect(missing.text).toBe(page.text);
    expect((await open(t.s, "/p/AAAAAAAAAAAAAAAAAAAAAA/content")).json).toEqual({ error: "not-found" });
    expect((await open(t.s, "/share-files/assets/share-1.js")).status).toBe(200);
  });

  it("sends the whole page to a browser that has it already, so a reload never gets an empty one", async () => {
    const t = await site();
    const made = await make(t, { kind: "log" });
    // The static files answer a matching If-None-Match with 304 and no body, as Cloudflare's do.
    const PAGE = "<!doctype html><title>Shared from Touchdown</title>";
    t.s.assets = { fetch: async (req) => (req.headers.get("If-None-Match") === '"v1"' ? new Response(null, { status: 304, headers: { ETag: '"v1"' } }) : new Response(PAGE, { headers: { "Content-Type": "text/html", ETag: '"v1"' } })) };
    const again = (path: string) => call(t.s, { cookie: null }, "GET", path, undefined, { "CF-Connecting-IP": "203.0.113.9", "If-None-Match": '"v1"' });
    const page = await again(`/p/${made.json.id}`);
    expect(page.status).toBe(200);
    expect(page.text).toBe(PAGE);
    const missing = await again("/p/AAAAAAAAAAAAAAAAAAAAAA");
    expect(missing.status).toBe(404);
    expect(missing.text).toBe(PAGE);
  });

  it("sends only what the link shows, never reads private/, and counts the opening", async () => {
    const t = await site();
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    const r = await open(t.s, `/p/${made.json.id}/content`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ format: "touchdown-share", kind: "flight", subject: t.shared.id, gone: false });
    const tables = r.json.tables as Record<string, Record<string, unknown>[]>;
    expect(tables.flights).toEqual([expect.objectContaining({ flightNumber: "XY401", seat: "12A" })]);
    expect(r.text).not.toContain(TICKET);
    expect(r.text).not.toContain(BOOKING);
    expect(r.text).not.toContain("XY402");
    expect(t.drive.downloads.every((p) => p.startsWith("tables/"))).toBe(true);
    expect(t.drive.lists).not.toContain("private");
    expect((await call(t.s, t.owner, "GET", "/api/shares")).json.shares).toMatchObject([{ timesOpened: 1, lastOpenedAt: "2026-10-24T09:00:00Z" }]);
    // The page alone (a chat app's preview) is not counted.
    await open(t.s, `/p/${made.json.id}`);
    expect((await call(t.s, t.owner, "GET", "/api/shares")).json.shares).toMatchObject([{ timesOpened: 1 }]);
  });

  it("names the owner of a whole log as their account names them, and nobody on any other link", async () => {
    const t = await site();
    const log = await make(t, { kind: "log" });
    const flight = await make(t, { kind: "flight", subject: t.shared.id });
    expect((await open(t.s, `/p/${log.json.id}/content`)).json).toMatchObject({ owner: "Owner", kind: "log" });
    const one = await open(t.s, `/p/${flight.json.id}/content`);
    expect(one.json.owner).toBeUndefined();
    expect(one.text).not.toContain("Owner");
    // A new name, in any script, shows at once and as written, though the log's files have not changed.
    expect((await call(t.s, t.owner, "POST", "/auth/name", { name: "  ليلى   O'Brien-陈 " })).status).toBe(200);
    const read = t.drive.downloads.length;
    expect((await open(t.s, `/p/${log.json.id}/content`)).json).toMatchObject({ owner: "ليلى O'Brien-陈", kind: "log" });
    expect(t.drive.downloads.length).toBe(read);
  });

  it("shows the stamps the site's owner gave on a whole log, as they are now, and on no other link", async () => {
    const t = await site();
    const log = await make(t, { kind: "log" });
    const flight = await make(t, { kind: "flight", subject: t.shared.id });
    expect((await open(t.s, `/p/${log.json.id}/content`)).json.granted).toEqual([]);
    const me = (await call(t.s, t.owner, "GET", "/auth/me")).json.id as string;
    expect((await call(t.s, t.owner, "POST", `/auth/people/${me}/stamps/alpha`)).status).toBe(200);
    // Given after the content was cached, it shows at once.
    expect((await open(t.s, `/p/${log.json.id}/content`)).json.granted).toMatchObject([{ id: "alpha" }]);
    expect((await open(t.s, `/p/${flight.json.id}/content`)).json.granted).toBeUndefined();
  });

  it("shows the log as it is now: cached until a file changes, then read again", async () => {
    const t = await site();
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    await open(t.s, `/p/${made.json.id}/content`);
    const read = t.drive.downloads.length;
    await open(t.s, `/p/${made.json.id}/content`);
    expect(t.drive.downloads.length).toBe(read);

    // An edit reaches the storage, from any device.
    t.tick(60_000);
    saveFlight(t.store, ref, { ...t.store.get("flights", t.shared.id)!, seat: "30K" }, t.shared.id);
    writeLog(t.drive, t.store);
    const after = await open(t.s, `/p/${made.json.id}/content`);
    expect(t.drive.downloads.length).toBeGreaterThan(read);
    expect((after.json.tables as Record<string, Record<string, unknown>[]>).flights![0]).toMatchObject({ seat: "30K" });

    // Deleted: the link stays, and says so.
    t.store.remove("flights", t.shared.id);
    writeLog(t.drive, t.store);
    expect((await open(t.s, `/p/${made.json.id}/content`)).json).toMatchObject({ gone: true, tables: {} });
  });

  it("says a link is not available when the key no longer works, and works again once connected", async () => {
    const t = await site();
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    await t.s.db.run("UPDATE storage_connections SET status = 'broken'");
    const r = await open(t.s, `/p/${made.json.id}/content`);
    expect(r.status).toBe(503);
    expect(r.json).toEqual({ error: "not-available" });
    await t.s.db.run("UPDATE storage_connections SET status = 'ok'");
    expect((await open(t.s, `/p/${made.json.id}/content`)).status).toBe(200);
  });

  it("gives the tracks of the flights the link shows, many in one request", async () => {
    const t = await site();
    const flight = await make(t, { kind: "flight", subject: t.shared.id });
    const one = await open(t.s, `/p/${flight.json.id}/tracks?flights=${t.shared.id},${t.other.id}`);
    expect(one.status).toBe(200);
    const tracks = one.json.tracks as Record<string, unknown[]>;
    expect(Object.keys(tracks)).toEqual([t.shared.id]);
    expect(tracks[t.shared.id]).toHaveLength(5);
    const log = await make(t, { kind: "log" });
    const both = (await open(t.s, `/p/${log.json.id}/tracks?flights=${t.shared.id},${t.other.id}`)).json.tracks as Record<string, unknown[]>;
    expect(Object.keys(both).sort()).toEqual([t.shared.id, t.other.id].sort());
    expect(t.drive.downloads.every((p) => p.startsWith("tables/") || p.startsWith("tracks/"))).toBe(true);
    // Asking for tracks is not an opening.
    expect(((await call(t.s, t.owner, "GET", "/api/shares")).json.shares as { timesOpened: number }[]).every((x) => x.timesOpened === 0)).toBe(true);
    // Nothing asked for, too many at once, or not an id: refused.
    expect((await open(t.s, `/p/${log.json.id}/tracks`)).status).toBe(400);
    expect((await open(t.s, `/p/${log.json.id}/tracks?flights=${Array.from({ length: 16 }, (_, i) => `f${i}`).join(",")}`)).status).toBe(400);
    expect((await open(t.s, `/p/${log.json.id}/tracks?flights=a'b`)).status).toBe(400);
  });

  it("answers the most tracks a request may ask for within Cloudflare's 50 calls, and from the cache when asked again", async () => {
    const t = await site();
    const points = [0, 1, 2].map((i) => ({ t: 1773500000 + i * 60, lat: 51.47 + i * 0.1, lon: -0.45 - i * 0.5, altitudeFt: 30000, groundSpeedKt: 450, headingDeg: 280 }));
    const flights = Array.from({ length: 15 }, (_, i) => {
      const f = saveFlight(t.store, ref, { scheduledDate: `2026-06-${String(i + 1).padStart(2, "0")}`, flightNumber: `XY${500 + i}`, fromRaw: "EGLL", toRaw: "KJFK", registrationRaw: "G-ZZSC", typeCode: "A359" }).row;
      attachTrack(t.store, f.id, points, { provider: "fr24_csv", attribution: "Track data: test", coverage: "partial" });
      return f.id;
    });
    writeLog(t.drive, t.store);
    const log = await make(t, { kind: "log" });
    // Every call the server makes from here on: to Google, to the database and to the cache.
    let calls = 0;
    const counted = <T extends object>(o: T): T => new Proxy(o, { get: (x, k) => (typeof (x as never)[k] === "function" ? (...a: unknown[]) => (calls++, (x as never as Record<PropertyKey, (...a: unknown[]) => unknown>)[k]!(...a)) : (x as never)[k]) });
    const fetcher = t.s.fetch!;
    t.s.fetch = (i, init) => (calls++, fetcher(i, init));
    t.s.db = counted(t.s.db);
    t.s.cache = counted(t.s.cache!);
    const ask = () => open(t.s, `/p/${log.json.id}/tracks?flights=${flights.join(",")}`);
    const first = await ask();
    expect(first.status).toBe(200);
    expect(Object.keys(first.json.tracks as object).sort()).toEqual([...flights].sort());
    // Fewer than 50 even here, where the server's tables check and the Touchdown folder's search count too.
    expect(calls).toBeLessThan(50);
    const downloads = t.drive.downloads.length;
    calls = 0;
    expect((await ask()).text).toBe(first.text);
    expect(t.drive.downloads.length).toBe(downloads);
    expect(calls).toBeLessThan(10);
  });

  it("reads a log an older version wrote without changing it, and waits on one a newer version wrote", async () => {
    const t = await site();
    const made = await make(t, { kind: "flight", subject: t.shared.id });
    // flights.json as version 4 wrote it: no versionVector column yet.
    const file = toTableFile(t.store, "flights");
    const old = { ...file, schemaVersion: 4, columns: file.columns.filter((c) => c !== "versionVector"), rows: file.rows.map(({ versionVector: _, ...r }) => r) };
    t.drive.write("tables/flights.json", stringifyTableFile(old));
    const r = await open(t.s, `/p/${made.json.id}/content`);
    expect(r.status).toBe(200);
    expect((r.json.tables as Record<string, unknown[]>).flights).toEqual([expect.objectContaining({ flightNumber: "XY401" })]);
    // The server only ever reads the owner's Drive.
    expect(t.google.methods.every((m) => m === "GET")).toBe(true);

    t.drive.write("tables/flights.json", stringifyTableFile({ ...file, schemaVersion: 99 }));
    const newer = await open(t.s, `/p/${made.json.id}/content`);
    expect(newer.status).toBe(503);
    expect(newer.json).toEqual({ error: "not-available" });
  });

  it("sends a photo of the records a link shows, and the same not-found for any other file", async () => {
    const t = await site();
    const sighting = t.store.all("sightings")[0]!;
    const [shown, other] = ["a".repeat(32), "b".repeat(32)];
    addPhotos(t.store, [{ ownerTable: "sightings", ownerId: sighting.id, file: shown, width: 6000, height: 4000 }]);
    // A photo of a record the link does not show, in the same directory.
    addPhotos(t.store, [{ ownerTable: "flights", ownerId: t.other.id, file: other, width: 6000, height: 4000 }]);
    writeLog(t.drive, t.store);
    for (const f of [...photoFileNames(shown), ...photoFileNames(other)]) t.drive.write(`photos/${f}`, `jpeg ${f}`);
    const link = (await make(t, { kind: "sighting", subject: sighting.id })).json;
    const content = (await open(t.s, `/p/${link.id}/content`)).json as { tables: { photos?: { file: string }[] } };
    expect(content.tables.photos?.map((p) => p.file)).toEqual([shown]);
    for (const f of photoFileNames(shown)) {
      const r = await open(t.s, `/p/${link.id}/photos/${f}`);
      expect([r.status, r.text, r.res.headers.get("Content-Type"), r.res.headers.get("Cache-Control")]).toEqual([200, `jpeg ${f}`, "image/jpeg", "public, max-age=31536000, immutable"]);
    }
    // Asked again: from the cache, with nothing more read from Google Drive.
    const downloads = t.drive.downloads.length;
    expect((await open(t.s, `/p/${link.id}/photos/${shown}-480.jpg`)).status).toBe(200);
    expect(t.drive.downloads.length).toBe(downloads);
    for (const path of [`photos/${other}.jpg`, `photos/${"c".repeat(32)}.jpg`, "photos/../tables/flights.json", `photos/${shown}-999.jpg`]) {
      const r = await open(t.s, `/p/${link.id}/${path}`);
      expect([path, r.status]).toEqual([path, 404]);
    }
    // A flight's link sends the aircraft's photo it shows, the sighting's as the newest, and none of its other photos.
    const flightLink = (await make(t, { kind: "flight", subject: t.shared.id })).json;
    const flight = (await open(t.s, `/p/${flightLink.id}/content`)).json as { tables: { photos?: unknown[]; sightings?: unknown[] }; picture?: { file: string } | null };
    expect([flight.tables.photos, flight.tables.sightings, flight.picture?.file]).toEqual([[], undefined, shown]);
    expect((await open(t.s, `/p/${flightLink.id}/photos/${shown}-2048.jpg`)).status).toBe(200);
    expect((await open(t.s, `/p/${flightLink.id}/photos/${other}.jpg`)).status).toBe(404);
    // A link to another aircraft's flight never sends it.
    const elsewhere = saveFlight(t.store, ref, { scheduledDate: "2026-06-02", flightNumber: "XY403", fromRaw: "EGLL", toRaw: "LFPG", registrationRaw: "G-ZZSD", typeCode: "A320" }).row;
    writeLog(t.drive, t.store);
    const elsewhereLink = (await make(t, { kind: "flight", subject: elsewhere.id })).json;
    expect(((await open(t.s, `/p/${elsewhereLink.id}/content`)).json as { picture?: unknown }).picture).toBeNull();
    expect((await open(t.s, `/p/${elsewhereLink.id}/photos/${shown}.jpg`)).status).toBe(404);
  });

  it("shows a whole log's photos unless its owner turns them off", async () => {
    const t = await site();
    const sighting = t.store.all("sightings")[0]!;
    const file = "d".repeat(32);
    addPhotos(t.store, [{ ownerTable: "sightings", ownerId: sighting.id, file }]);
    writeLog(t.drive, t.store);
    t.drive.write(`photos/${file}-480.jpg`, "jpeg");
    const link = (await make(t, { kind: "log" })).json;
    expect(link.photos).toBe(true);
    expect(((await open(t.s, `/p/${link.id}/content`)).json as { tables: { photos?: unknown[] } }).tables.photos).toHaveLength(1);
    expect((await open(t.s, `/p/${link.id}/photos/${file}-480.jpg`, "198.51.100.20")).status).toBe(200);
    const off = await call(t.s, t.owner, "PUT", `/api/shares/${link.id}`, { photos: false });
    expect(off.json.photos).toBe(false);
    expect(((await open(t.s, `/p/${link.id}/content`)).json as { tables: { photos?: unknown[] } }).tables.photos).toBeUndefined();
    // Another address, or a minute later, finds the photo gone with the option.
    t.tick(61_000);
    expect((await open(t.s, `/p/${link.id}/photos/${file}-480.jpg`, "198.51.100.21")).status).toBe(404);
    expect((await call(t.s, t.owner, "PUT", `/api/shares/${link.id}`, { photos: "no" })).status).toBe(400);
  });

  it("limits how often one address may ask", async () => {
    const t = await site();
    const statuses: number[] = [];
    for (let i = 0; i < 125; i++) statuses.push((await open(t.s, "/p/AAAAAAAAAAAAAAAAAAAAAA", "198.51.100.9")).status);
    expect(statuses.slice(0, 120).every((x) => x === 404)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    expect((await open(t.s, "/p/AAAAAAAAAAAAAAAAAAAAAA", "198.51.100.10")).status).toBe(404);
  });
});
