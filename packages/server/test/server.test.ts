import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Locale } from "@touchdown/i18n";
import { handle, previewFile, safeNext, type Server, type TypePreviews } from "../src/index.ts";
import { sqliteFile } from "../src/node.ts";

const SITE = "https://touchdown.example";
const SETUP = "a-long-setup-secret-for-tests";
/** What the browser would send for a password: 32 bytes, base64url. Any value stands in for Argon2id here. */
const keyOf = (password: string) => Buffer.from(password.padEnd(32, "#").slice(0, 32)).toString("base64url");

function server(start = Date.parse("2026-10-24T09:00:00Z")) {
  let t = start;
  const served: string[] = [];
  const s: Server = {
    db: sqliteFile(":memory:"),
    config: { origins: [SITE], setupToken: SETUP },
    now: () => t,
    assets: {
      async fetch(req) {
        const path = new URL(req.url).pathname;
        served.push(path);
        return new Response(`file ${path}`, { headers: { "Content-Type": path.endsWith(".html") || !path.includes(".") ? "text/html" : "text/javascript" } });
      },
    },
  };
  return { s, served, tick: (ms: number) => (t += ms) };
}

type Jar = { cookie: string | null };

async function call(s: Server, jar: Jar, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/150.0", ...extra };
  if (method !== "GET") headers.Origin = SITE;
  if (jar.cookie) headers.Cookie = jar.cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await handle(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), s);
  for (const set of res.headers.getSetCookie()) {
    if (!set.startsWith("td_session=")) continue;
    jar.cookie = /Max-Age=0/.test(set) ? null : set.split(";")[0]!;
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // not JSON
  }
  return { status: res.status, json, text, res };
}

async function withOwner() {
  const t = server();
  const owner: Jar = { cookie: null };
  const r = await call(t.s, owner, "POST", "/auth/setup", { setupToken: SETUP, name: "Owner", email: "Owner@Example.org", key: keyOf("owner password") });
  expect(r.status).toBe(200);
  return { ...t, owner };
}

async function invite(s: Server, owner: Jar) {
  const r = await call(s, owner, "POST", "/auth/invites", { note: "Sam" });
  expect(r.status).toBe(200);
  return String(r.json.link).split("/join/")[1]!;
}

describe("the gate", () => {
  it("sends a page to the sign-in, refuses files and API calls, and serves the sign-in pages", async () => {
    const { s, served } = server();
    const page = await handle(new Request(`${SITE}/aircraft/G-ABCD?tab=photos`, { headers: { Accept: "text/html" } }), s);
    expect(page.status).toBe(302);
    expect(page.headers.get("Location")).toBe(`${SITE}/signin?next=%2Faircraft%2FG-ABCD%3Ftab%3Dphotos`);
    expect((await handle(new Request(`${SITE}/assets/index-abc.js`), s)).status).toBe(401);
    expect((await handle(new Request(`${SITE}/api/lookup`), s)).status).toBe(401);
    expect(served).toEqual([]);

    for (const path of ["/signin", "/setup", "/join/abc", "/reset/abc"]) expect((await handle(new Request(SITE + path), s)).status).toBe(200);
    expect((await handle(new Request(`${SITE}/signin-files/assets/signin-1.js`), s)).status).toBe(200);
    expect(served).toEqual(["/signin-files/signin.html", "/signin-files/signin.html", "/signin-files/signin.html", "/signin-files/signin.html", "/signin-files/assets/signin-1.js"]);
    // The site's icon opens for the sign-in pages and an iPhone's home screen, the app's other icons and its manifest do not.
    for (const path of ["/favicon.svg", "/apple-touch-icon.png"]) expect((await handle(new Request(SITE + path), s)).status).toBe(200);
    for (const path of ["/icon-192.png", "/manifest.webmanifest"]) expect((await handle(new Request(SITE + path), s)).status).toBe(401);
    expect(page.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("serves the aircraft types pages to anyone, the same page with a session or without", async () => {
    const { s, served, owner } = await withOwner();
    const pages = ["/types", "/types/", "/types/A388", "/types/compare?a=A388&b=B752", "/types/manufacturers/mcdonnell-douglas", "/types/families/boeing-737"];
    for (const path of pages) {
      for (const jar of [{ cookie: null }, owner]) {
        const r = await call(s, jar, "GET", path, undefined, { Accept: "text/html" });
        expect(r.status, path).toBe(200);
        expect(r.res.headers.get("Cache-Control"), path).toBe("public, no-cache");
        // Nothing in the answer depends on who asks: no session is renewed on it.
        expect(r.res.headers.getSetCookie(), path).toEqual([]);
      }
    }
    expect(served.filter((f) => !f.startsWith("/types-files/previews/"))).toEqual(Array(pages.length * 2).fill("/types-files/types.html"));
    const file = await handle(new Request(`${SITE}/types-files/assets/types-1.js`), s);
    expect(file.status).toBe(200);
    expect(file.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    // Only the pages: anything else under /types, or another method, meets the sign-in.
    expect((await handle(new Request(`${SITE}/types/A388/photos`, { headers: { Accept: "text/html" } }), s)).status).toBe(302);
    expect((await handle(new Request(`${SITE}/types/manufacturers/Boeing/747`, { headers: { Accept: "text/html" } }), s)).status).toBe(302);
    expect((await handle(new Request(`${SITE}/types/families/boeing-737/B738`, { headers: { Accept: "text/html" } }), s)).status).toBe(302);
    expect((await handle(new Request(`${SITE}/types/A388`, { method: "POST", headers: { Origin: SITE } }), s)).status).toBe(401);
    expect((await handle(new Request(`${SITE}/types-files/%2e%2e%2findex.html`), s)).status).toBe(400);
  });

  it("gives the sign-in page, where a link to the site lands, the site's preview in the language asked for", async () => {
    const html = `<html><head><title>Touchdown</title>\n    <meta property="og:title" content="Touchdown" />\n<meta property="og:image" content="/signin-files/preview.png?v=1"></head><body></body></html>`;
    const assets = {
      async fetch(req: Request) {
        const path = new URL(req.url).pathname;
        return path === "/signin-files/signin.html" ? new Response(html, { headers: { "Content-Type": "text/html", ETag: '"abc"' } }) : new Response("Not found", { status: 404 });
      },
    };
    const s: Server = { db: sqliteFile(":memory:"), config: { origins: [SITE] }, assets };
    const meta = (text: string, p: string) => new RegExp(`<meta property="og:${p}" content="([^"]*)"`).exec(text)?.[1];
    // The site's front page sends a visitor to the sign-in page, which a chat app reads.
    const home = await handle(new Request(`${SITE}/`, { headers: { Accept: "text/html" } }), s);
    expect(home.headers.get("Location")).toBe(`${SITE}/signin?next=%2F`);
    const get = async (path: string, lang: string) => {
      const res = await handle(new Request(SITE + path, { headers: { Accept: "text/html", "Accept-Language": lang, "If-None-Match": '"abc"' } }), s);
      return { res, text: await res.text() };
    };
    const en = await get("/signin?next=%2F", "en-GB");
    expect(meta(en.text, "image")).toBe(`${SITE}/signin-files/preview.png?v=1`);
    expect(meta(en.text, "url")).toBe(`${SITE}/`);
    expect(meta(en.text, "description")).toBe("A personal log of the flights you have flown and the aircraft you have photographed.");
    expect(en.res.status).toBe(200);
    expect(en.res.headers.get("Vary")).toBe("Accept-Language");
    expect(en.res.headers.get("ETag")).toBeNull();
    // An invitation's page is the same page, in the language asked for.
    const de = await get("/join/abc", "de-DE,de;q=0.9");
    expect(meta(de.text, "description")).toBe("Ein persönliches Logbuch der Flüge, die du geflogen bist, und der Flugzeuge, die du fotografiert hast.");
  });

  it("gives each types page its own preview for chat apps, in the language asked for", async () => {
    const html = `<html><head><title>Aircraft types · Touchdown</title>\n    <meta property="og:title" content="Aircraft types · Touchdown" />\n    <meta property="og:description" content="Aircraft types." />\n</head><body></body></html>`;
    const files = new Map<string, TypePreviews>();
    const add = (lang: Locale, page: string, preview: TypePreviews[string]) => {
      const name = `/types-files/previews/${previewFile(lang, page)}`;
      files.set(name, { ...files.get(name), [page]: preview });
    };
    add("en-GB", "/types/A388", ["Airbus A380-800", "The Airbus A380-800 is 72.72 m long.", "A388.png?v=1"]);
    add("de-DE", "/types/A388", ["Airbus A380-800", "Die Airbus A380-800 ist 72,72 m lang.", "A388.png?v=1"]);
    add("en-GB", "/types/B744", ["Boeing 747-400", "", "B744.png?v=2"]);
    add("en-GB", "/types/XV15", ["Bell XV-15", "", "list.png?v=3"]);
    add("en-GB", "/types/compare", ["Compare aircraft types", "{first} and {second} seen from above, to one scale", "list.png?v=3"]);
    const assets = {
      async fetch(req: Request) {
        const path = new URL(req.url).pathname;
        if (path === "/types-files/types.html") return new Response(html, { headers: { "Content-Type": "text/html", ETag: '"abc"' } });
        return files.has(path) ? Response.json(files.get(path)) : new Response("Not found", { status: 404 });
      },
    };
    const s: Server = { db: sqliteFile(":memory:"), config: { origins: [SITE] }, assets };
    const get = async (path: string, lang = "en-GB") => {
      const res = await handle(new Request(SITE + path, { headers: { Accept: "text/html", "Accept-Language": lang } }), s);
      return { res, text: await res.text() };
    };
    const meta = (text: string, p: string) => new RegExp(`<meta property="og:${p}" content="([^"]*)">`).exec(text)?.[1];

    const a = await get("/types/a388/");
    expect(meta(a.text, "title")).toBe("Airbus A380-800");
    expect(meta(a.text, "image")).toBe(`${SITE}/types-files/previews/A388.png?v=1`);
    expect(meta(a.text, "url")).toBe(`${SITE}/types/A388`);
    expect(a.text).toContain("<title>Airbus A380-800</title>");
    // The file's own title and line are gone, so a chat app reads only the page's.
    expect(a.text.match(/og:title/g)).toHaveLength(1);
    expect(a.text).not.toContain("Aircraft types.");
    expect(a.res.headers.get("Vary")).toBe("Accept-Language");
    expect(a.res.headers.get("ETag")).toBeNull();
    expect(meta((await get("/types/A388", "de-DE,de;q=0.9")).text, "description")).toBe("Die Airbus A380-800 ist 72,72 m lang.");
    // A type without figures has no line, and Compare's names the two types asked for.
    expect(meta((await get("/types/B744")).text, "description")).toBeUndefined();
    const c = await get("/types/compare?a=A388&b=b744");
    expect(meta(c.text, "description")).toBe("Airbus A380-800 and Boeing 747-400 seen from above, to one scale");
    expect(meta(c.text, "url")).toBe(`${SITE}/types/compare?a=A388&amp;b=B744`);
    // Its picture shows the two, which the server draws, where both have their own; else it is the list's.
    expect(meta(c.text, "image")).toMatch(new RegExp(`^${SITE}/types-files/previews/compare/A388-B744\\.png\\?v=[0-9a-z]+$`));
    expect(meta((await get("/types/compare?a=A388&b=XV15")).text, "image")).toBe(`${SITE}/types-files/previews/list.png?v=3`);
    expect(meta((await get("/types/compare?a=A388")).text, "description")).toBeUndefined();
    expect(meta((await get("/types/compare?a=A388")).text, "image")).toBe(`${SITE}/types-files/previews/list.png?v=3`);
    // A page without a preview is the file as it is.
    expect((await get("/types/ZZZZ9")).text).toBe(html);
  });

  it("draws Compare's picture of two types for anyone, from their drawings", async () => {
    const square = (half: number) => [[-half, 0, half, 0, half, 2 * half, -half, 2 * half]];
    const files: Record<string, unknown> = {
      "/types-files/previews/compare.json": { width: 1200, height: 630, palette: Buffer.alloc(768).toString("base64"), levels: 128, logo: { x: 0, y: 0, w: 1, h: 1, pixels: "AA==" } },
      "/types-files/previews/drawings/A388.json": square(4000),
      "/types-files/previews/drawings/C172.json": square(500),
    };
    const served: string[] = [];
    const assets = {
      async fetch(req: Request) {
        const path = new URL(req.url).pathname;
        served.push(path);
        return path in files ? Response.json(files[path]) : new Response("Not found", { status: 404 });
      },
    };
    const s: Server = { db: sqliteFile(":memory:"), config: { origins: [SITE] }, assets };
    const res = await handle(new Request(`${SITE}/types-files/previews/compare/A388-C172.png?v=1`), s);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=86400");
    expect([...new Uint8Array(await res.arrayBuffer()).subarray(0, 4)]).toEqual([137, 80, 78, 71]);
    // A code without a drawing has no picture, and an address not written as the page writes it is a file like any other.
    expect((await handle(new Request(`${SITE}/types-files/previews/compare/A388-XV15.png`), s)).status).toBe(404);
    served.length = 0;
    expect((await handle(new Request(`${SITE}/types-files/previews/compare/a388-c172.png`), s)).status).toBe(404);
    expect(served).toEqual(["/types-files/previews/compare/a388-c172.png"]);
    expect((await handle(new Request(`${SITE}/types-files/previews/compare/A388-C172.png`, { method: "POST", headers: { Origin: SITE } }), s)).status).toBe(404);
  });

  it("refuses paths that hide dot segments or slashes in escapes", async () => {
    const { s, served } = server();
    for (const path of ["/signin-files/%2e%2e%2findex.html", "/signin-files/..%2f..%2fpackage.json", "/signin-files/a%5c..%5cindex.html"]) {
      expect((await handle(new Request(SITE + path), s)).status, path).toBe(400);
    }
    // An escaped dot segment on its own is resolved by the URL parser: this is /index.html, which needs a session.
    expect((await handle(new Request(`${SITE}/signin-files/%2E%2E/index.html`), s)).status).toBe(401);
    expect(served).toEqual([]);
  });

  it("only goes back to a path on this site after signing in", () => {
    expect(safeNext("/flights?year=2026")).toBe("/flights?year=2026");
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil.example", "", null]) expect(safeNext(bad)).toBe("/");
  });
});

describe("setting up the owner", () => {
  it("needs the setup secret, works once, and only from the site's own pages", async () => {
    const { s } = server();
    const jar: Jar = { cookie: null };
    expect((await call(s, jar, "GET", "/auth/site")).json).toMatchObject({ setupNeeded: true, signedIn: false });
    expect((await call(s, jar, "POST", "/auth/setup", { setupToken: "wrong-secret-wrong-secret", name: "O", email: "o@example.org", key: keyOf("x") })).status).toBe(403);
    const noOrigin = await handle(new Request(`${SITE}/auth/setup`, { method: "POST", body: JSON.stringify({ setupToken: SETUP, name: "O", email: "o@example.org", key: keyOf("x") }) }), s);
    expect(noOrigin.status).toBe(403);
    expect((await call(s, jar, "POST", "/auth/setup", { setupToken: SETUP, name: "Owner", email: "o@example.org", key: keyOf("pw") })).status).toBe(200);
    expect(jar.cookie).toMatch(/^td_session=/);
    expect((await call(s, jar, "GET", "/auth/me")).json).toMatchObject({ name: "Owner", email: "o@example.org", role: "owner", password: true, passwordChangedAt: expect.any(String) });
    expect((await call(s, { cookie: null }, "POST", "/auth/setup", { setupToken: SETUP, name: "Again", email: "a@example.org", key: keyOf("pw") })).status).toBe(404);
    expect((await call(s, jar, "GET", "/auth/site")).json).toMatchObject({ setupNeeded: false, signedIn: true });
  });
});

describe("signing in", () => {
  it("lets the right password in and gives one message for every wrong one", async () => {
    const { s, served } = await withOwner();
    const jar: Jar = { cookie: null };
    const wrong = await call(s, jar, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("not it") });
    const nobody = await call(s, jar, "POST", "/auth/signin", { email: "nobody@example.org", key: keyOf("not it") });
    expect([wrong.status, nobody.status]).toEqual([401, 401]);
    expect(wrong.json.error).toBe(nobody.json.error);
    expect((await call(s, jar, "POST", "/auth/signin", { email: " OWNER@example.org ", key: keyOf("owner password") })).status).toBe(200);
    const page = await call(s, jar, "GET", "/flights", undefined, { Accept: "text/html" });
    expect(page.status).toBe(200);
    expect(served.at(-1)).toBe("/flights");
    expect((await call(s, jar, "GET", "/api/lookup")).status).toBe(404);
  });

  it("answers in the browser's language, else in UK English", async () => {
    const { s } = await withOwner();
    const wrongIn = async (language?: string) => (await call(s, { cookie: null }, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("not it") }, language ? { "Accept-Language": language } : {})).json.error;
    expect(await wrongIn()).toBe("Wrong email or password.");
    expect(await wrongIn("de-CH,de;q=0.9,en;q=0.8")).toBe("E-Mail-Adresse oder Passwort falsch.");
    expect(await wrongIn("zh-HK,zh;q=0.9")).toBe("電子郵件地址或密碼錯誤。");
    expect(await wrongIn("zh-CN")).toBe("邮箱地址或密码错误。");
    expect(await wrongIn("fr-FR,fr;q=0.9")).toBe("Wrong email or password.");
  });

  it("makes each try wait after five wrong passwords", async () => {
    const { s, tick } = await withOwner();
    const jar: Jar = { cookie: null };
    for (let i = 0; i < 5; i++) expect((await call(s, jar, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("wrong") })).status).toBe(401);
    const locked = await call(s, jar, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("owner password") });
    expect(locked.status).toBe(429);
    expect(locked.res.headers.get("Retry-After")).toBe("30");
    tick(31_000);
    expect((await call(s, jar, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("owner password") })).status).toBe(200);
  });
});

describe("sessions", () => {
  it("are extended once a day of use, end 30 days after the last use, and end on sign-out", async () => {
    const { s, owner, tick } = await withOwner();
    const first = owner.cookie;
    tick(3_600_000);
    expect((await call(s, owner, "GET", "/auth/me")).res.headers.get("Set-Cookie")).toBeNull();
    tick(25 * 3_600_000);
    const renewed = await call(s, owner, "GET", "/auth/me");
    expect(renewed.res.headers.get("Set-Cookie")).toMatch(/Max-Age=2592000; Secure/);
    expect(owner.cookie).toBe(first);
    tick(31 * 86_400_000);
    expect((await call(s, owner, "GET", "/auth/me")).status).toBe(401);

    const jar: Jar = { cookie: null };
    await call(s, jar, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("owner password") });
    const kept = jar.cookie;
    expect((await call(s, jar, "POST", "/auth/signout")).status).toBe(200);
    expect(jar.cookie).toBeNull();
    expect((await call(s, { cookie: kept }, "GET", "/auth/me")).status).toBe(401);
  });

  it("are listed, and the others end on request or with a new password", async () => {
    const { s, owner } = await withOwner();
    const phone: Jar = { cookie: null };
    await call(s, phone, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("owner password") }, { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/605.1" });
    const me = await call(s, owner, "GET", "/auth/me");
    expect((me.json.sessions as { device: string; current: boolean }[]).map((x) => [x.device, x.current]).sort()).toEqual([
      ["Chrome on macOS", true],
      ["Safari on iOS", false],
    ]);
    expect((await call(s, owner, "POST", "/auth/signout-others")).json).toEqual({ ended: 1 });
    expect((await call(s, phone, "GET", "/auth/me")).status).toBe(401);

    await call(s, phone, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("owner password") });
    expect((await call(s, owner, "POST", "/auth/password", { key: keyOf("not it"), newKey: keyOf("new password") })).status).toBe(401);
    expect((await call(s, owner, "POST", "/auth/password", { key: keyOf("owner password"), newKey: keyOf("new password") })).status).toBe(200);
    expect((await call(s, phone, "GET", "/auth/me")).status).toBe(401);
    expect((await call(s, owner, "GET", "/auth/me")).status).toBe(200);
    expect((await call(s, { cookie: null }, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("new password") })).status).toBe(200);
  });
});

describe("invitations", () => {
  it("make one account each, for 7 days, and only the owner makes them", async () => {
    const { s, owner, tick } = await withOwner();
    const t = await invite(s, owner);
    const sam: Jar = { cookie: null };
    expect((await call(s, sam, "GET", `/auth/invite/${t}`)).json).toMatchObject({ purpose: "join" });
    expect((await call(s, sam, "POST", "/auth/join", { invite: t, name: "Sam", email: "sam@example.org", key: keyOf("sam password") })).status).toBe(200);
    expect((await call(s, sam, "GET", "/auth/me")).json).toMatchObject({ name: "Sam", role: "member" });
    expect((await call(s, { cookie: null }, "POST", "/auth/join", { invite: t, name: "Eve", email: "eve@example.org", key: keyOf("x") })).status).toBe(410);
    expect((await call(s, sam, "POST", "/auth/invites", {})).status).toBe(403);
    expect((await call(s, sam, "GET", "/auth/people")).status).toBe(403);

    const late = await invite(s, owner);
    tick(7 * 86_400_000 + 1000);
    expect((await call(s, { cookie: null }, "POST", "/auth/join", { invite: late, name: "Late", email: "late@example.org", key: keyOf("x") })).status).toBe(410);
    const people = await call(s, owner, "GET", "/auth/people");
    expect((people.json.people as { name: string }[]).map((p) => p.name)).toEqual(["Owner", "Sam"]);
    expect(people.json.invites).toEqual([]);
  });

  it("is used once even when two people open it at the same moment", async () => {
    const { s, owner } = await withOwner();
    const t = await invite(s, owner);
    const results = await Promise.all(
      ["a", "b"].map((who) => call(s, { cookie: null }, "POST", "/auth/join", { invite: t, name: who, email: `${who}@example.org`, key: keyOf(who) })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
    expect(((await call(s, owner, "GET", "/auth/people")).json.people as unknown[]).length).toBe(2);
  });

  it("can be withdrawn, and an address cannot be used twice", async () => {
    const { s, owner } = await withOwner();
    const t = await invite(s, owner);
    const id = ((await call(s, owner, "GET", "/auth/people")).json.invites as { id: string }[])[0]!.id;
    expect((await call(s, { cookie: null }, "POST", "/auth/join", { invite: t, name: "Copy", email: "owner@example.org", key: keyOf("x") })).status).toBe(409);
    expect((await call(s, owner, "DELETE", `/auth/invites/${id}`)).status).toBe(200);
    expect((await call(s, { cookie: null }, "POST", "/auth/join", { invite: t, name: "Sam", email: "sam@example.org", key: keyOf("x") })).status).toBe(404);
  });
});

describe("the owner's people", () => {
  it("resets a forgotten password with a link, and removes someone at once", async () => {
    const { s, owner } = await withOwner();
    const t = await invite(s, owner);
    const sam: Jar = { cookie: null };
    await call(s, sam, "POST", "/auth/join", { invite: t, name: "Sam", email: "sam@example.org", key: keyOf("forgotten") });
    const samId = ((await call(s, owner, "GET", "/auth/people")).json.people as { id: string; name: string }[]).find((p) => p.name === "Sam")!.id;

    const reset = await call(s, owner, "POST", `/auth/people/${samId}/reset`);
    const rt = String(reset.json.link).split("/reset/")[1]!;
    expect((await call(s, { cookie: null }, "GET", `/auth/invite/${rt}`)).json).toMatchObject({ purpose: "reset", email: "sam@example.org" });
    const fresh: Jar = { cookie: null };
    expect((await call(s, fresh, "POST", "/auth/reset", { token: rt, key: keyOf("remembered") })).status).toBe(200);
    expect((await call(s, sam, "GET", "/auth/me")).status).toBe(401);
    expect((await call(s, { cookie: null }, "POST", "/auth/signin", { email: "sam@example.org", key: keyOf("forgotten") })).status).toBe(401);
    expect((await call(s, fresh, "GET", "/auth/me")).status).toBe(200);
    expect((await call(s, { cookie: null }, "POST", "/auth/reset", { token: rt, key: keyOf("again") })).status).toBe(410);

    expect((await call(s, owner, "DELETE", `/auth/people/${samId}`)).status).toBe(200);
    expect((await call(s, fresh, "GET", "/auth/me")).status).toBe(401);
    expect((await call(s, { cookie: null }, "POST", "/auth/signin", { email: "sam@example.org", key: keyOf("remembered") })).status).toBe(401);
    const ownerId = ((await call(s, owner, "GET", "/auth/me")).json.id as string);
    expect((await call(s, owner, "DELETE", `/auth/people/${ownerId}`)).status).toBe(400);
  });

  it("suspends someone, keeping their account to reinstate it", async () => {
    const { s, owner } = await withOwner();
    const t = await invite(s, owner);
    const sam: Jar = { cookie: null };
    await call(s, sam, "POST", "/auth/join", { invite: t, name: "Sam", email: "sam@example.org", key: keyOf("sam") });
    const samId = ((await call(s, owner, "GET", "/auth/people")).json.people as { id: string; name: string }[]).find((p) => p.name === "Sam")!.id;
    const reset = String((await call(s, owner, "POST", `/auth/people/${samId}/reset`)).json.link).split("/reset/")[1]!;

    expect((await call(s, owner, "POST", `/auth/people/${samId}/suspend`)).status).toBe(200);
    // Signed out everywhere, no way back in, and the reset link gone.
    expect((await call(s, sam, "GET", "/auth/me")).status).toBe(401);
    const refused = await call(s, { cookie: null }, "POST", "/auth/signin", { email: "sam@example.org", key: keyOf("sam") });
    expect(refused.status).toBe(403);
    expect(refused.json.error).toContain("suspended");
    expect((await call(s, { cookie: null }, "POST", "/auth/reset", { token: reset, key: keyOf("new") })).status).not.toBe(200);
    const listed = (await call(s, owner, "GET", "/auth/people")).json.people as { name: string; suspendedAt: string | null }[];
    expect(listed.find((p) => p.name === "Sam")?.suspendedAt).toBe("2026-10-24T09:00:00Z");
    expect(listed.find((p) => p.name === "Owner")?.suspendedAt).toBeNull();

    // Reinstated, the same account signs in again.
    expect((await call(s, owner, "POST", `/auth/people/${samId}/reinstate`)).status).toBe(200);
    expect((await call(s, sam, "POST", "/auth/signin", { email: "sam@example.org", key: keyOf("sam") })).status).toBe(200);
    expect((await call(s, sam, "GET", "/auth/me")).json.name).toBe("Sam");
    // Only the owner suspends, and not themselves.
    expect((await call(s, sam, "POST", `/auth/people/${samId}/suspend`)).status).toBe(403);
    const ownerId = (await call(s, owner, "GET", "/auth/me")).json.id as string;
    expect((await call(s, owner, "POST", `/auth/people/${ownerId}/suspend`)).status).toBe(400);
  });

  it("gives someone a stamp, which their account shows, takes it back, and forgets it with the account", async () => {
    const { s, owner, tick } = await withOwner();
    const t = await invite(s, owner);
    const sam: Jar = { cookie: null };
    await call(s, sam, "POST", "/auth/join", { invite: t, name: "Sam", email: "sam@example.org", key: keyOf("sam") });
    const samId = ((await call(s, owner, "GET", "/auth/people")).json.people as { id: string; name: string }[]).find((p) => p.name === "Sam")!.id;
    expect((await call(s, sam, "GET", "/auth/me")).json.stamps).toEqual([]);

    expect((await call(s, owner, "POST", `/auth/people/${samId}/stamps/alpha`)).status).toBe(200);
    tick(60_000);
    expect((await call(s, owner, "POST", `/auth/people/${samId}/stamps/translator`)).status).toBe(200);
    // Given again, it keeps its first date.
    expect((await call(s, owner, "POST", `/auth/people/${samId}/stamps/alpha`)).status).toBe(200);
    expect((await call(s, sam, "GET", "/auth/me")).json.stamps).toEqual([
      { id: "alpha", grantedAt: "2026-10-24T09:00:00Z" },
      { id: "translator", grantedAt: "2026-10-24T09:01:00Z" },
    ]);
    const listed = (await call(s, owner, "GET", "/auth/people")).json.people as { name: string; stamps: { id: string }[] }[];
    expect(listed.find((p) => p.name === "Sam")?.stamps.map((x) => x.id)).toEqual(["alpha", "translator"]);
    expect(listed.find((p) => p.name === "Owner")?.stamps).toEqual([]);

    expect((await call(s, owner, "DELETE", `/auth/people/${samId}/stamps/alpha`)).status).toBe(200);
    expect((await call(s, sam, "GET", "/auth/me")).json.stamps).toMatchObject([{ id: "translator" }]);
    // Only the owner gives one, only one of the list, and only to someone there is.
    expect((await call(s, sam, "POST", `/auth/people/${samId}/stamps/alpha`)).status).toBe(403);
    expect((await call(s, owner, "POST", `/auth/people/${samId}/stamps/queen`)).status).toBe(404);
    expect((await call(s, owner, "POST", "/auth/people/nobody/stamps/alpha")).status).toBe(404);

    expect((await call(s, owner, "DELETE", `/auth/people/${samId}`)).status).toBe(200);
    expect(await s.db.all("SELECT * FROM granted_stamps")).toEqual([]);
  });

  it("changes the email address only with the current password, and not to one in use", async () => {
    const { s, owner } = await withOwner();
    const t = await invite(s, owner);
    await call(s, { cookie: null }, "POST", "/auth/join", { invite: t, name: "Sam", email: "sam@example.org", key: keyOf("sam") });
    expect((await call(s, owner, "POST", "/auth/email", { key: keyOf("owner password"), email: "sam@example.org", newKey: keyOf("k") })).status).toBe(409);
    expect((await call(s, owner, "POST", "/auth/email", { key: keyOf("wrong"), email: "new@example.org", newKey: keyOf("k") })).status).toBe(401);
    expect((await call(s, owner, "POST", "/auth/email", { key: keyOf("owner password"), email: "new@example.org", newKey: keyOf("k") })).status).toBe(200);
    expect((await call(s, { cookie: null }, "POST", "/auth/signin", { email: "new@example.org", key: keyOf("k") })).status).toBe(200);
  });
});

describe("signing in with Google", () => {
  const CLIENT = "client-id.apps.googleusercontent.com";

  /** A site with Google configured, and Google's token endpoint played by the test. */
  async function googleSite() {
    const t = await withOwner();
    let claims: Record<string, unknown> = {};
    t.s.config.google = { clientId: CLIENT, clientSecret: "secret" };
    t.s.fetch = async (input, init) => {
      expect(String(input)).toBe("https://oauth2.googleapis.com/token");
      const form = new URLSearchParams(String(init?.body));
      expect(form.get("client_secret")).toBe("secret");
      expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
      return Response.json({ id_token: `${part({ alg: "RS256" })}.${part(claims)}.sig` });
    };
    /** Go through Google as `who`; returns where the browser ends up and the cookies it holds. */
    const through = async (start: string, who: { sub: string; email: string }, opts: { jar?: Jar; tamper?: (c: Record<string, unknown>) => void; otherBrowser?: boolean } = {}) => {
      const jar = opts.jar ?? { cookie: null };
      const begin = await handle(new Request(SITE + start, { headers: jar.cookie ? { Cookie: jar.cookie } : {} }), t.s);
      expect(begin.status).toBe(302);
      const to = new URL(begin.headers.get("Location")!);
      expect(to.origin + to.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      expect(to.searchParams.get("redirect_uri")).toBe(`${SITE}/auth/google/callback`);
      const state = to.searchParams.get("state")!;
      claims = { iss: "https://accounts.google.com", aud: CLIENT, sub: who.sub, email: who.email, email_verified: true, exp: Date.parse("2026-10-24T10:00:00Z") / 1000, nonce: to.searchParams.get("nonce") };
      opts.tamper?.(claims);
      const google = opts.otherBrowser ? "" : `td_google=${state}`;
      const cookie = [jar.cookie, google].filter(Boolean).join("; ");
      const back = await handle(new Request(`${SITE}/auth/google/callback?code=abc&state=${state}`, { headers: cookie ? { Cookie: cookie } : {} }), t.s);
      for (const c of back.headers.getSetCookie()) if (c.startsWith("td_session=")) jar.cookie = /Max-Age=0/.test(c) ? null : c.split(";")[0]!;
      return { location: new URL(back.headers.get("Location")!).pathname + new URL(back.headers.get("Location")!).search, jar };
    };
    return { ...t, through };
  }

  it("connects Google to an account in Settings, then signs in with it", async () => {
    const { s, owner, through } = await googleSite();
    expect((await through("/auth/google/start?link=1", { sub: "g-owner", email: "Owner@gmail.example" }, { jar: owner })).location).toBe("/settings");
    expect((await call(s, owner, "GET", "/auth/me")).json.google).toBe("owner@gmail.example");
    const fresh = await through("/auth/google/start?next=%2Fflights", { sub: "g-owner", email: "owner@gmail.example" });
    expect(fresh.location).toBe("/flights");
    expect((await call(s, fresh.jar, "GET", "/auth/me")).json.name).toBe("Owner");
    expect((await call(s, owner, "DELETE", "/auth/google")).status).toBe(200);
    expect((await through("/auth/google/start", { sub: "g-owner", email: "owner@gmail.example" })).location).toBe("/signin?error=google-no-account");
  });

  it("joins with an invitation and the name typed on the invitation page", async () => {
    const { s, owner, through } = await googleSite();
    const t = await invite(s, owner);
    const joined = await through(`/auth/google/start?invite=${t}&name=Sam%20Spotter`, { sub: "g-sam", email: "sam@gmail.example" });
    expect(joined.location).toBe("/");
    expect((await call(s, joined.jar, "GET", "/auth/me")).json).toMatchObject({ name: "Sam Spotter", email: "sam@gmail.example", password: false, google: "sam@gmail.example" });
    expect((await through(`/auth/google/start?invite=${t}&name=Eve`, { sub: "g-eve", email: "eve@gmail.example" })).location).toBe(`/join/${t}?error=invite`);
    // A Google account without a password cannot drop Google.
    expect((await call(s, joined.jar, "DELETE", "/auth/google")).status).toBe(400);
  });

  it("refuses a sign-in started in another browser, a wrong nonce, and a cancelled one", async () => {
    const { s, owner, through } = await googleSite();
    await through("/auth/google/start?link=1", { sub: "g-owner", email: "owner@gmail.example" }, { jar: owner });
    expect((await through("/auth/google/start", { sub: "g-owner", email: "owner@gmail.example" }, { otherBrowser: true })).location).toBe("/signin?error=google-expired");
    expect((await through("/auth/google/start", { sub: "g-owner", email: "owner@gmail.example" }, { tamper: (c) => (c.nonce = "other") })).location).toBe("/signin?error=google-failed");
    expect((await through("/auth/google/start", { sub: "g-owner", email: "owner@gmail.example" }, { tamper: (c) => (c.email_verified = false) })).location).toBe("/signin?error=google-failed");
    const cancelled = await handle(new Request(`${SITE}/auth/google/callback?error=access_denied`), s);
    expect(new URL(cancelled.headers.get("Location")!).search).toBe("?error=google-cancelled");
  });
});

describe("the command line", () => {
  const VERIFIER = "a-made-up-pkce-verifier-of-the-command-line-0123456789";
  const challengeOf = (v: string) => createHash("sha256").update(v).digest("base64url");

  /** What the command line sends: its bearer token, no cookie and no Origin. */
  async function asCli(s: Server, token: string, method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await handle(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), s);
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }

  async function exchange(s: Server, code: unknown, verifier = VERIFIER) {
    const res = await handle(new Request(`${SITE}/auth/cli/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, verifier }) }), s);
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  async function signedInCli() {
    const t = await withOwner();
    const approved = await call(t.s, t.owner, "POST", "/auth/cli/approve", { challenge: challengeOf(VERIFIER), system: "macOS" });
    expect(approved.status).toBe(200);
    const r = await exchange(t.s, approved.json.code);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ name: "Owner", email: "owner@example.org" });
    return { ...t, token: String(r.json.token) };
  }

  it("gives one session for a code sent twice at once", async () => {
    const t = await withOwner();
    const approved = await call(t.s, t.owner, "POST", "/auth/cli/approve", { challenge: challengeOf(VERIFIER), system: "macOS" });
    const sent = await Promise.all([exchange(t.s, approved.json.code), exchange(t.s, approved.json.code)]);
    expect(sent.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it("signs in with a one-time code and its PKCE verifier, and is listed with the browsers", async () => {
    const { s, owner, token, tick } = await signedInCli();
    expect((await asCli(s, token, "GET", "/auth/me")).json).toMatchObject({ email: "owner@example.org" });
    const me = await call(s, owner, "GET", "/auth/me");
    expect((me.json.sessions as { device: string; cli: boolean }[]).map((x) => [x.device, x.cli]).sort()).toEqual([
      ["Chrome on macOS", false],
      ["Command line on macOS", true],
    ]);
    // The session does not run out.
    tick(400 * 86_400_000);
    expect((await asCli(s, token, "GET", "/auth/me")).status).toBe(200);
  });

  it("does only what the command line needs", async () => {
    const { s, owner, token } = await signedInCli();
    expect((await asCli(s, token, "GET", "/api/storage")).status).toBe(200);
    expect((await asCli(s, token, "GET", "/auth/people")).status).toBe(403);
    expect((await asCli(s, token, "POST", "/auth/name", { name: "Someone" })).status).toBe(403);
    expect((await asCli(s, token, "POST", "/auth/language", { language: "de-DE" })).status).toBe(403);
    expect((await asCli(s, token, "POST", "/auth/cli/approve", { challenge: challengeOf(VERIFIER) })).status).toBe(403);
    expect((await asCli(s, token, "POST", "/api/storage/terms", { version: 2 })).status).toBe(403);
    expect((await asCli(s, token, "GET", "/settings")).status).toBe(401);
    // A command line's token is no cookie, and a browser's cookie token is no bearer token.
    expect((await call(s, { cookie: `td_session=${token}` }, "GET", "/auth/me")).status).toBe(401);
    expect((await asCli(s, owner.cookie!.split("=")[1]!, "GET", "/auth/me")).status).toBe(401);
  });

  it("takes a code once, only with its verifier, and only for a few minutes", async () => {
    const { s, owner, tick } = await withOwner();
    const approve = async () => String((await call(s, owner, "POST", "/auth/cli/approve", { challenge: challengeOf(VERIFIER), system: "Linux" })).json.code);
    const a = await approve();
    expect((await exchange(s, a, "another-verifier-that-is-long-enough-to-be-read-0000")).status).toBe(400);
    expect((await exchange(s, a)).status).toBe(400);
    const b = await approve();
    expect((await exchange(s, b)).status).toBe(200);
    expect((await exchange(s, b)).status).toBe(400);
    const c = await approve();
    tick(6 * 60_000);
    expect((await exchange(s, c)).status).toBe(400);
    // Allowing needs the browser's own page and session.
    const elsewhere = await handle(
      new Request(`${SITE}/auth/cli/approve`, { method: "POST", headers: { Cookie: owner.cookie!, Origin: "https://elsewhere.example", "Content-Type": "application/json" }, body: JSON.stringify({ challenge: challengeOf(VERIFIER) }) }),
      s,
    );
    expect(elsewhere.status).toBe(403);
    expect((await call(s, { cookie: null }, "POST", "/auth/cli/approve", { challenge: challengeOf(VERIFIER) })).status).toBe(401);
  });

  it("is signed out from Settings, or by itself", async () => {
    const { s, owner, token } = await signedInCli();
    const id = (await call(s, owner, "GET", "/auth/me")).json.sessions as { id: string; cli: boolean }[];
    expect((await call(s, owner, "POST", "/auth/sessions/end", { id: id.find((x) => x.cli)!.id })).json).toEqual({ ended: 1 });
    expect((await asCli(s, token, "GET", "/auth/me")).status).toBe(401);
    expect((await call(s, owner, "GET", "/auth/me")).status).toBe(200);

    const again = await call(s, owner, "POST", "/auth/cli/approve", { challenge: challengeOf(VERIFIER) });
    const second = String((await exchange(s, again.json.code)).json.token);
    expect((await asCli(s, second, "POST", "/auth/signout")).status).toBe(200);
    expect((await asCli(s, second, "GET", "/auth/me")).status).toBe(401);
  });
});

describe("the privacy policy and the terms", () => {
  it("open without a session, and with one", async () => {
    const { s, served } = server();
    for (const page of ["privacy", "terms"]) expect((await handle(new Request(`${SITE}/${page}`, { headers: { Accept: "text/html" } }), s)).status).toBe(200);
    expect(served).toEqual(["/signin-files/privacy.html", "/signin-files/terms.html"]);
  });
});

describe("Standard mode's storage key", () => {
  const CLIENT = "client-id.apps.googleusercontent.com";
  const KEY = Buffer.alloc(32, 7).toString("base64");

  async function standardSite() {
    const t = await withOwner();
    t.s.config.google = { clientId: CLIENT, clientSecret: "secret" };
    t.s.config.tokenKey = KEY;
    const google = { claims: {} as Record<string, unknown>, scope: "openid email https://www.googleapis.com/auth/drive.file", refresh: "refresh-1" as string | null, broken: false, revoked: [] as string[], refreshed: [] as string[] };
    t.s.fetch = async (input, init) => {
      const form = new URLSearchParams(String(init?.body));
      if (String(input) === "https://oauth2.googleapis.com/revoke") {
        google.revoked.push(form.get("token")!);
        return new Response(null, { status: 200 });
      }
      if (form.get("grant_type") === "refresh_token") {
        google.refreshed.push(form.get("refresh_token")!);
        return google.broken ? Response.json({ error: "invalid_grant" }, { status: 400 }) : Response.json({ access_token: "access-1", expires_in: 3599 });
      }
      const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
      return Response.json({ id_token: `${part({ alg: "RS256" })}.${part(google.claims)}.sig`, scope: google.scope, ...(google.refresh ? { refresh_token: google.refresh } : {}) });
    };
    /** Connect from Settings, through Google; returns where the browser ends up. */
    const connect = async (opts: { cancel?: boolean } = {}) => {
      const begin = await call(t.s, t.owner, "GET", "/api/storage/connect?next=%2Fsettings");
      if (begin.status !== 302) return { location: `${begin.status}` };
      const to = new URL(begin.res.headers.get("Location")!);
      if (to.host !== "accounts.google.com") return { location: to.pathname + to.search };
      expect(to.searchParams.get("access_type")).toBe("offline");
      expect(to.searchParams.get("prompt")).toBe("consent");
      expect(to.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/drive.file");
      const state = to.searchParams.get("state")!;
      google.claims = { iss: "https://accounts.google.com", aud: CLIENT, sub: "g-owner", email: "owner@gmail.example", email_verified: true, exp: Date.parse("2026-10-24T10:00:00Z") / 1000, nonce: to.searchParams.get("nonce") };
      const query = opts.cancel ? `error=access_denied&state=${state}` : `code=abc&state=${state}`;
      const back = await handle(new Request(`${SITE}/auth/google/callback?${query}`, { headers: { Cookie: `${t.owner.cookie}; td_google=${state}` } }), t.s);
      const loc = new URL(back.headers.get("Location")!);
      return { location: loc.pathname + loc.search };
    };
    return { ...t, google, connect };
  }

  it("needs the terms first, then keeps the key encrypted and gives the browser short-lived access", async () => {
    const { s, owner, google, connect } = await standardSite();
    expect((await call(s, owner, "GET", "/auth/site")).json.standard).toBe(true);
    expect((await call(s, owner, "GET", "/api/storage")).json).toMatchObject({ available: true, termsVersion: 2, accepted: false, acceptedAt: null, connected: false, connectedAt: null });
    expect((await connect()).location).toBe("/settings?storage-error=terms");
    expect((await call(s, owner, "POST", "/api/storage/terms", { version: 99 })).status).toBe(409);
    expect((await call(s, owner, "POST", "/api/storage/terms", { version: 2 })).status).toBe(200);
    expect((await connect()).location).toBe("/settings?storage=connected");
    const connected = (await call(s, owner, "GET", "/api/storage")).json;
    expect(connected).toMatchObject({ accepted: true, connected: true, account: "owner@gmail.example", status: "ok" });
    // Settings shows when the terms were accepted and the key made.
    expect(connected.acceptedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(connected.connectedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // The Google account connected for Standard also signs in from now on.
    expect((await call(s, owner, "GET", "/auth/me")).json.google).toBe("owner@gmail.example");

    const stored = (await s.db.first<{ tokenCiphertext: string; tokenIv: string }>("SELECT tokenCiphertext, tokenIv FROM storage_connections"))!;
    expect(JSON.stringify(stored)).not.toContain("refresh-1");

    const token = await call(s, owner, "POST", "/api/storage/token");
    expect(token.json).toMatchObject({ accessToken: "access-1", account: "owner@gmail.example" });
    expect(google.refreshed).toEqual(["refresh-1"]);
    expect(JSON.stringify(token.json)).not.toContain("refresh-1");

    // The command line, signed in, gets the same short-lived access, without a browser.
    const verifier = "a-made-up-pkce-verifier-of-the-command-line-0123456789";
    const approved = await call(s, owner, "POST", "/auth/cli/approve", { challenge: createHash("sha256").update(verifier).digest("base64url"), system: "Linux" });
    const signedIn = await handle(new Request(`${SITE}/auth/cli/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: approved.json.code, verifier }) }), s);
    const cli = String(((await signedIn.json()) as { token: string }).token);
    const forCli = await handle(new Request(`${SITE}/api/storage/token`, { method: "POST", headers: { Authorization: `Bearer ${cli}` } }), s);
    expect(await forCli.json()).toMatchObject({ accessToken: "access-1", account: "owner@gmail.example" });
  });

  it("leaves the Google sign-in alone when the account has one already", async () => {
    const { s, owner, connect } = await standardSite();
    const me = (await call(s, owner, "GET", "/auth/me")).json;
    await s.db.run("INSERT INTO google_identities (accountId, sub, email, linkedAt) VALUES (?, ?, ?, ?)", [String(me.id), "g-other", "other@gmail.example", "2026-10-24T09:00:00Z"]);
    await call(s, owner, "POST", "/api/storage/terms", { version: 2 });
    expect((await connect()).location).toBe("/settings?storage=connected");
    expect((await call(s, owner, "GET", "/auth/me")).json.google).toBe("other@gmail.example");
  });

  it("marks a key Google no longer accepts, and leaving revokes and deletes it", async () => {
    const { s, owner, google, connect } = await standardSite();
    await call(s, owner, "POST", "/api/storage/terms", { version: 2 });
    await connect();
    google.broken = true;
    expect((await call(s, owner, "POST", "/api/storage/token")).status).toBe(409);
    expect((await call(s, owner, "GET", "/api/storage")).json.status).toBe("broken");
    // Connecting again replaces the key in the same row.
    google.broken = false;
    google.refresh = "refresh-2";
    expect((await connect()).location).toBe("/settings?storage=connected");
    expect((await call(s, owner, "POST", "/api/storage/token")).status).toBe(200);
    expect(google.refreshed.at(-1)).toBe("refresh-2");

    expect((await call(s, owner, "POST", "/api/storage/disconnect")).status).toBe(200);
    expect(google.revoked).toEqual(["refresh-2"]);
    expect((await call(s, owner, "GET", "/api/storage")).json).toMatchObject({ connected: false, accepted: false, acceptedAt: null, connectedAt: null });
    expect((await call(s, owner, "POST", "/api/storage/token")).status).toBe(404);
  });

  it("keeps no key for an account suspended while its user was on Google's page", async () => {
    const { s, owner, google } = await standardSite();
    await call(s, owner, "POST", "/api/storage/terms", { version: 2 });
    const begin = await call(s, owner, "GET", "/api/storage/connect?next=%2Fsettings");
    const to = new URL(begin.res.headers.get("Location")!);
    const state = to.searchParams.get("state")!;
    google.claims = { iss: "https://accounts.google.com", aud: CLIENT, sub: "g-owner", email: "owner@gmail.example", email_verified: true, exp: Date.parse("2026-10-24T10:00:00Z") / 1000, nonce: to.searchParams.get("nonce") };
    // Meanwhile the account is suspended (the owner's own, here, set in the database: the page refuses it).
    await s.db.run("UPDATE accounts SET suspendedAt = ?", ["2026-10-24T09:30:00Z"]);
    const back = await handle(new Request(`${SITE}/auth/google/callback?code=abc&state=${state}`, { headers: { Cookie: `${owner.cookie}; td_google=${state}` } }), s);
    expect(new URL(back.headers.get("Location")!).search).toBe("?storage-error=failed");
    expect(await s.db.first("SELECT id FROM storage_connections")).toBeNull();
    expect(await s.db.first("SELECT sub FROM google_identities")).toBeNull();
  });

  it("does not mark a key saved since as broken when Google refuses the one before it", async () => {
    const { s, owner, google, connect } = await standardSite();
    await call(s, owner, "POST", "/api/storage/terms", { version: 2 });
    await connect();
    const fetcher = s.fetch!;
    s.fetch = async (input, init) => {
      if (new URLSearchParams(String(init?.body)).get("grant_type") === "refresh_token") {
        // The user connects again while Google is refusing the old key.
        await s.db.run("UPDATE storage_connections SET tokenIv = ?", ["saved-again"]);
        google.broken = true;
      }
      return fetcher(input, init);
    };
    expect((await call(s, owner, "POST", "/api/storage/token")).status).toBe(409);
    expect((await s.db.first<{ status: string }>("SELECT status FROM storage_connections"))?.status).toBe("ok");
  });

  it("says Google did not answer when its token endpoint fails for another reason", async () => {
    const { s, owner, connect } = await standardSite();
    await call(s, owner, "POST", "/api/storage/terms", { version: 2 });
    await connect();
    const realFetch = s.fetch!;
    s.fetch = async (input, init) => (new URLSearchParams(String(init?.body)).get("grant_type") === "refresh_token" ? Response.json({ error: "invalid_client" }, { status: 401 }) : realFetch(input, init));
    const r = await call(s, owner, "POST", "/api/storage/token");
    expect(r.status).toBe(502);
    expect((await call(s, owner, "GET", "/api/storage")).json.status).toBe("ok");
  });

  it("returns to the page it came from when Drive is unticked, no key is given, or the user cancels", async () => {
    const { s, owner, google, connect } = await standardSite();
    await call(s, owner, "POST", "/api/storage/terms", { version: 2 });
    google.scope = "openid email";
    expect((await connect()).location).toBe("/settings?storage-error=no-drive");
    google.scope = "openid email https://www.googleapis.com/auth/drive.file";
    google.refresh = null;
    expect((await connect()).location).toBe("/settings?storage-error=no-key");
    expect((await connect({ cancel: true })).location).toBe("/settings?storage-error=cancelled");
    expect((await call(s, owner, "GET", "/api/storage")).json.connected).toBe(false);
  });

  it("is not offered without the encryption key, and removing someone revokes theirs", async () => {
    const { s, owner, google, connect } = await standardSite();
    const t = await invite(s, owner);
    const sam: Jar = { cookie: null };
    await call(s, sam, "POST", "/auth/join", { invite: t, name: "Sam", email: "sam@example.org", key: keyOf("sam") });
    await call(s, sam, "POST", "/api/storage/terms", { version: 2 });
    const begin = await call(s, sam, "GET", "/api/storage/connect?next=%2F");
    const to = new URL(begin.res.headers.get("Location")!);
    google.claims = { iss: "https://accounts.google.com", aud: CLIENT, sub: "g-sam", email: "sam@gmail.example", email_verified: true, exp: Date.parse("2026-10-24T10:00:00Z") / 1000, nonce: to.searchParams.get("nonce") };
    await handle(new Request(`${SITE}/auth/google/callback?code=abc&state=${to.searchParams.get("state")}`, { headers: { Cookie: `${sam.cookie}; td_google=${to.searchParams.get("state")}` } }), s);
    expect((await call(s, sam, "GET", "/api/storage")).json.connected).toBe(true);
    const samId = ((await call(s, owner, "GET", "/auth/people")).json.people as { id: string; name: string }[]).find((p) => p.name === "Sam")!.id;
    await call(s, owner, "DELETE", `/auth/people/${samId}`);
    expect(google.revoked).toEqual(["refresh-1"]);
    expect(await s.db.first("SELECT id FROM storage_connections")).toBeNull();

    s.config.tokenKey = undefined;
    expect((await call(s, owner, "GET", "/auth/site")).json.standard).toBe(false);
    expect((await connect()).location).toBe("/settings?storage-error=unavailable");
  });

  it("keeps the language the account chose, for share links", async () => {
    const { s, owner } = await withOwner();
    expect((await call(s, owner, "GET", "/auth/me")).json).toMatchObject({ language: null });
    expect((await call(s, owner, "POST", "/auth/language", { language: "zh-TW" })).status).toBe(200);
    expect((await call(s, owner, "GET", "/auth/me")).json).toMatchObject({ language: "zh-TW" });
    expect((await call(s, owner, "POST", "/auth/language", { language: "Klingon please" })).status).toBe(400);
    expect((await call(s, owner, "POST", "/auth/language", { language: null })).status).toBe(200);
    expect((await call(s, owner, "GET", "/auth/me")).json).toMatchObject({ language: null });
    expect((await call(s, { cookie: null }, "POST", "/auth/language", { language: "de-DE" })).status).toBe(401);
  });

  it("upgrades a database made by the first version of the server", async () => {
    const db = sqliteFile(":memory:");
    await db.batch([
      { sql: "CREATE TABLE site (id TEXT PRIMARY KEY, createdAt TEXT NOT NULL, schemaVersion INTEGER NOT NULL)" },
      { sql: "INSERT INTO site VALUES ('old-site', '2026-10-24T00:00:00Z', 1)" },
      { sql: "CREATE TABLE google_logins (stateHash TEXT PRIMARY KEY, nonce TEXT NOT NULL, verifier TEXT NOT NULL, next TEXT, invite TEXT, name TEXT, linkAccountId TEXT, expiresAt TEXT NOT NULL)" },
      { sql: "CREATE TABLE sessions (tokenHash TEXT PRIMARY KEY, accountId TEXT NOT NULL, createdAt TEXT NOT NULL, lastUsedAt TEXT NOT NULL, expiresAt TEXT NOT NULL, device TEXT)" },
      { sql: "CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL, createdAt TEXT NOT NULL, lastSeenAt TEXT, failedSignins INTEGER NOT NULL DEFAULT 0, lockedUntil TEXT)" },
    ]);
    const s: Server = { db, config: { origins: [SITE] }, assets: { fetch: async () => new Response("") } };
    expect((await call(s, { cookie: null }, "GET", "/auth/site")).json.siteId).toBe("old-site");
    expect(await db.first("SELECT schemaVersion FROM site")).toEqual({ schemaVersion: 8 });
    await expect(db.first("SELECT stamp FROM granted_stamps LIMIT 1")).resolves.toBeNull();
    await expect(db.first("SELECT subject FROM shares LIMIT 1")).resolves.toBeNull();
    await expect(db.first("SELECT purpose FROM google_logins LIMIT 1")).resolves.toBeNull();
    await expect(db.first("SELECT kind FROM sessions LIMIT 1")).resolves.toBeNull();
    await expect(db.first("SELECT language FROM accounts LIMIT 1")).resolves.toBeNull();
    await expect(db.first("SELECT suspendedAt FROM accounts LIMIT 1")).resolves.toBeNull();
    await expect(db.first("SELECT photos FROM shares LIMIT 1")).resolves.toBeNull();
  });

  it("gives the links of a database from before photos the log's photos", async () => {
    const db = sqliteFile(":memory:");
    await db.batch([
      { sql: "CREATE TABLE site (id TEXT PRIMARY KEY, createdAt TEXT NOT NULL, schemaVersion INTEGER NOT NULL)" },
      { sql: "INSERT INTO site VALUES ('old-site', '2026-10-24T00:00:00Z', 7)" },
      { sql: "CREATE TABLE shares (id TEXT PRIMARY KEY, accountId TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, anchor TEXT, createdAt TEXT NOT NULL, timesOpened INTEGER NOT NULL DEFAULT 0, lastOpenedAt TEXT)" },
      { sql: "INSERT INTO shares VALUES ('AbCdEfGhIjKlMnOpQrStUv', 'acc', 'log', '', NULL, '2026-11-01T00:00:00Z', 0, NULL)" },
    ]);
    const s: Server = { db, config: { origins: [SITE] }, assets: { fetch: async () => new Response("") } };
    await call(s, { cookie: null }, "GET", "/auth/site");
    expect(await db.first("SELECT photos FROM shares")).toEqual({ photos: 1 });
  });
});

describe("requests at the same moment", () => {
  const signin = (s: Server, password: string) => call(s, { cookie: null }, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf(password) });

  it("counts every wrong password sent at once, so they cannot all pass before the wait starts", async () => {
    const { s } = await withOwner();
    const tries = await Promise.all(Array.from({ length: 10 }, () => signin(s, "wrong")));
    expect(tries.filter((r) => r.status === 401)).toHaveLength(5);
    expect(tries.filter((r) => r.status === 429)).toHaveLength(5);
    expect((await signin(s, "owner password")).status).toBe(429);
  });

  it("sets one password from a reset link sent twice at once", async () => {
    const { s, owner } = await withOwner();
    const t = await invite(s, owner);
    await call(s, { cookie: null }, "POST", "/auth/join", { invite: t, name: "Sam", email: "sam@example.org", key: keyOf("forgotten") });
    const samId = ((await call(s, owner, "GET", "/auth/people")).json.people as { id: string; name: string }[]).find((p) => p.name === "Sam")!.id;
    const rt = String((await call(s, owner, "POST", `/auth/people/${samId}/reset`)).json.link).split("/reset/")[1]!;
    const sent = await Promise.all(["first", "second"].map((p) => call(s, { cookie: null }, "POST", "/auth/reset", { token: rt, key: keyOf(p) })));
    expect(sent.map((r) => r.status).sort()).toEqual([200, 410]);
    const won = sent[0]!.status === 200 ? "first" : "second";
    expect((await call(s, { cookie: null }, "POST", "/auth/signin", { email: "sam@example.org", key: keyOf(won) })).status).toBe(200);
  });

  it("takes one of two password changes sent at once, and keeps that browser signed in", async () => {
    const { s, owner } = await withOwner();
    const other: Jar = { cookie: null };
    await call(s, other, "POST", "/auth/signin", { email: "owner@example.org", key: keyOf("owner password") });
    const changes = await Promise.all(
      [owner, other].map((jar, i) => call(s, jar, "POST", "/auth/password", { key: keyOf("owner password"), newKey: keyOf(`new password ${i}`) })),
    );
    expect(changes.map((r) => r.status).sort()).toEqual([200, 409]);
    const i = changes[0]!.status === 200 ? 0 : 1;
    expect((await call(s, [owner, other][i]!, "GET", "/auth/me")).status).toBe(200);
    expect((await signin(s, `new password ${i}`)).status).toBe(200);
  });

  it("makes one owner from two setups sent at once", async () => {
    const { s } = server();
    const sent = await Promise.all(
      ["one@example.org", "two@example.org"].map((email) => call(s, { cookie: null }, "POST", "/auth/setup", { setupToken: SETUP, name: "Owner", email, key: keyOf("owner password") })),
    );
    expect(sent.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await s.db.all("SELECT id FROM accounts")).toHaveLength(1);
    expect(await s.db.all("SELECT accountId FROM password_credentials")).toHaveLength(1);
  });

  it("brings an older database up to date once when two instances start at the same moment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "touchdown-server-"));
    const path = join(dir, "server.sqlite");
    await sqliteFile(path).batch([
      { sql: "CREATE TABLE site (id TEXT PRIMARY KEY, createdAt TEXT NOT NULL, schemaVersion INTEGER NOT NULL)" },
      { sql: "INSERT INTO site VALUES ('old-site', '2026-10-24T00:00:00Z', 5)" },
      { sql: "CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL, createdAt TEXT NOT NULL, lastSeenAt TEXT, failedSignins INTEGER NOT NULL DEFAULT 0, lockedUntil TEXT, language TEXT)" },
    ]);
    const instance = (): Server => ({ db: sqliteFile(path), config: { origins: [SITE] }, assets: { fetch: async () => new Response("") } });
    const answers = await Promise.all([instance(), instance()].map((s) => call(s, { cookie: null }, "GET", "/auth/site")));
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    rmSync(dir, { recursive: true, force: true });
  });
});
