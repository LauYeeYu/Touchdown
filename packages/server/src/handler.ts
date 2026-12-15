// The server's request handler (docs/33-accounts-and-sign-in.md): the gate in front of every page and file, the
// sign-in pages, and the /auth/ requests for accounts, sessions and invitations. Standard web Request and Response
// only, so the same code runs in a Cloudflare Worker and in Node.

import { AsyncLocalStorage } from "node:async_hooks";
import { localeOfHeader, t, useRequestLocale, type Locale } from "@touchdown/i18n/server";
import { b64url, hashToken, newSalt, openToken, passwordHash, randomToken, sameString, sealToken, sha256, TOKEN_RE } from "./crypto.ts";
import { siteId, uniqueViolation, type Database } from "./db.ts";
import { isGrantedStampId, type GrantedStamp } from "@touchdown/core/share";
import { clearGoogleCookie, DRIVE_FILE, GOOGLE_COOKIE, googleAccess, GoogleError, googleFinish, googlePurpose, googleRevoke, googleStart, type GoogleIdentity } from "./google.ts";
import { withHeaders } from "./headers.ts";
import { shareApi, sharePage, type ShareCache } from "./share.ts";
import { signinPage } from "./signin.ts";
import { COMPARE_PICTURE, comparePicture, TYPES_FILES, TYPES_PAGES, typesPage } from "./types.ts";

export { TYPES_FILES, TYPES_PAGES };

export interface ServerConfig {
  /** The site's addresses, such as https://touchdown.example.org; the first is used in links. */
  origins: string[];
  /** For /setup, the first account. */
  setupToken?: string;
  /** Sign-in with Google (step 4 of docs/33). */
  google?: { clientId: string; clientSecret: string };
  /** Mark cookies Secure. Off only for plain-http testing. */
  secureCookies?: boolean;
  /** Encrypts Standard mode's storage keys: 32 random bytes, base64. Standard is offered only with it and Google. */
  tokenKey?: string;
}

/**
 * The version of Standard mode's terms (docs/32, "Terms"); the app shows its text. Version 2 covers share links: a
 * link is made only once it is accepted.
 */
export const TERMS_VERSION = 2;

export interface Assets {
  fetch(request: Request): Promise<Response>;
}

export interface Server {
  db: Database;
  assets: Assets;
  config: ServerConfig;
  now?: () => number;
  /** For Google's token endpoint; tests pass their own. */
  fetch?: typeof fetch;
  /** Where a share link's content is kept under the versions of the files it came from (docs/32); memory if not given. */
  cache?: ShareCache;
}

/** A time as stored: ISO 8601 in UTC, to the second (2026-10-24T09:15:00Z). Compares correctly as text. */
export const toUtcIso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const newId = () => crypto.randomUUID();

const DAY = 86_400_000;
const SESSION_DAYS = 30;
const INVITE_DAYS = 7;
const RESET_HOURS = 24;
const FREE_TRIES = 5;
const COOKIE = "td_session";
/** The command line's session lasts until it is signed out (docs/33, "The command line"). */
const CLI_FOREVER = "9999-12-31T00:00:00Z";
const CLI_CODE_MINUTES = 5;
/** What a command-line session may ask for: who it is, signing out, and Standard mode's access to Google Drive. */
const CLI_ALLOWED = new Set(["GET /auth/me", "POST /auth/signout", "GET /api/storage", "POST /api/storage/token"]);
/** The sign-in pages' own build; everything in it may be fetched without a session. */
export const SIGNIN_FILES = "/signin-files/";
/** The site's icon, for the sign-in pages' tab and an iPhone's home screen, which may fetch it without the session cookie. */
const OPEN_ICONS = new Set(["/favicon.svg", "/apple-touch-icon.png"]);
/** The share page's own build (docs/32, "The public page"): code, styles and reference data, no user content. */
export const SHARE_FILES = "/share-files/";
const PUBLIC_PAGES = /^\/(signin|setup|join\/[^/]+|reset\/[^/]+)\/?$/;
/** The privacy policy and the terms: static pages built from PRIVACY.md and TERMS.md, open to anyone. */
const POLICY_PAGES = /^\/(privacy|terms)\/?$/;

interface Account {
  id: string;
  email: string;
  name: string;
  role: "owner" | "member";
  createdAt: string;
  lastSeenAt: string | null;
  failedSignins: number;
  lockedUntil: string | null;
  /** The interface's language chosen in the web app, a BCP 47 tag; null for none (the browser's then). */
  language: string | null;
  /** When the owner suspended the account: it cannot sign in, and its links stop, until reinstated. */
  suspendedAt: string | null;
}

interface Session {
  account: Account;
  tokenHash: string;
  /** The command line's session, sent as a bearer token rather than a cookie. */
  cli: boolean;
  /** A Set-Cookie value when the session was extended. */
  renewed: string | null;
}

// No TypeScript-only syntax in this package (such as constructor parameter properties): the Node server runs it
// with Node's own type stripping.
export class Fail extends Error {
  readonly status: number;
  readonly headers: Record<string, string>;
  constructor(status: number, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

// ---------- small helpers ----------

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
}

function cookieOf(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/** The bearer token the command line sends, if any. */
function bearerOf(request: Request): string | null {
  const h = request.headers.get("Authorization");
  return h?.startsWith("Bearer ") ? h.slice(7).trim() : null;
}

/** Changes from a browser must come from the site's own pages. A bearer token is never sent by a browser on its own. */
export function checkOrigin(request: Request, s: Server) {
  if (request.method === "GET" || request.method === "HEAD" || bearerOf(request)) return;
  const origin = request.headers.get("Origin");
  if (!origin || !s.config.origins.includes(origin)) throw new Fail(403, t("server.error.notFromHere"));
}

/** The command line may only do what CLI_ALLOWED lists. */
function checkCli(session: Session | null, method: string, path: string) {
  if (session?.cli && !CLI_ALLOWED.has(`${method} ${path}`)) throw new Fail(403, t("server.error.notForCli"));
}

function sessionCookie(token: string, s: Server, maxAgeS: number): string {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${s.config.secureCookies === false ? "" : "; Secure"}`;
}

function plainPath(path: string): boolean {
  if (/%2f|%5c/i.test(path)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return false;
  }
  return !decoded.split("/").includes("..") && !decoded.includes("\\");
}

/** The site's own address for this request: the one it came to, when it is one of the site's. */
export function siteOrigin(s: Server, url: URL): string {
  return s.config.origins.includes(url.origin) ? url.origin : (s.config.origins[0] ?? url.origin);
}

/** Where to go after signing in: a path on this site, nothing else. */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

function email(v: unknown): string {
  const e = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Fail(400, t("server.error.email"));
  return e;
}

function name(v: unknown): string {
  const n = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!n || n.length > 80) throw new Fail(400, t("server.error.name"));
  return n;
}

/** A language tag as the web app sends it ("zh-TW"), or null for none. */
function language(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string" || v.length > 20 || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(v)) throw new Fail(400, t("server.error.language"));
  return v;
}

function key(v: unknown): string {
  if (typeof v !== "string" || !TOKEN_RE.test(v)) throw new Fail(400, t("server.error.passwordUnread"));
  return v;
}

function token(v: unknown): string {
  if (typeof v !== "string" || !TOKEN_RE.test(v)) throw new Fail(404, t("server.error.linkInvalid"));
  return v;
}

/** A request's JSON object, of at most `limit` characters: 10,000, enough for every request but a link's preview. */
export async function body(request: Request, limit = 10_000): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > limit) throw new Fail(413, t("server.error.tooLarge"));
  try {
    const v = JSON.parse(text || "{}") as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new Fail(400, t("server.error.notJson"));
}

/** A short label for "signed in on": browser and system, nothing more. */
export function deviceLabel(ua: string | null): string {
  if (!ua) return t("server.device.unknown");
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : t("server.device.aBrowser");
  const system = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : t("server.device.otherSystem");
  return t("server.device.browserOn", { browser, system });
}

// ---------- the handler ----------

/** The language of the request being answered: its Accept-Language, not a setting (docs/31, "Language"). */
const requestLanguage = new AsyncLocalStorage<Locale>();
let languages: Promise<void> | null = null;

export async function handle(request: Request, s: Server): Promise<Response> {
  // Every language's messages, loaded once; each request's are made in its own.
  languages ??= useRequestLocale(() => requestLanguage.getStore());
  await languages;
  return requestLanguage.run(localeOfHeader(request.headers.get("Accept-Language")), () => answer(request, s));
}

async function answer(request: Request, s: Server): Promise<Response> {
  const now = (s.now ?? Date.now)();
  const url = new URL(request.url);
  const path = url.pathname;
  // The gate decides by path, so a path must mean what it says: no dot segments or slashes hidden in escapes.
  if (!plainPath(path)) return withHeaders(json(400, { error: t("server.error.badAddress") }), "/");
  try {
    const site = await siteId(s.db, randomToken, toUtcIso(now));
    if (path.startsWith("/auth/")) return withHeaders(await auth(request, s, url, now, site), path);
    // A share link's page and content, and the share page's own files: open without a session (docs/32).
    if (path === "/p" || path.startsWith("/p/")) return withHeaders(await sharePage(request, s, url, now, SHARE_FILES), path);
    if (path.startsWith(SHARE_FILES)) return withHeaders(await s.assets.fetch(request), path);
    // The aircraft types pages and their files: the same for everyone, so they are answered before any session is
    // looked up, and nothing in the answer depends on who asks.
    if (TYPES_PAGES.test(path) && (request.method === "GET" || request.method === "HEAD")) return withHeaders(await typesPage(request, s, url), path);
    const pair = COMPARE_PICTURE.exec(path);
    if (pair && (request.method === "GET" || request.method === "HEAD")) return withHeaders(await comparePicture(s, url, pair[1]!, pair[2]!), path);
    if (path.startsWith(TYPES_FILES)) return withHeaders(await s.assets.fetch(request), path);

    const session = await currentSession(request, s, now);
    const done = (res: Response) => {
      const out = withHeaders(res, path);
      if (session?.renewed) out.headers.append("Set-Cookie", session.renewed);
      return out;
    };
    const policy = path.match(POLICY_PAGES)?.[1];
    if (policy) return done(await s.assets.fetch(new Request(new URL(`${SIGNIN_FILES}${policy}.html`, url), { headers: request.headers })));
    if (PUBLIC_PAGES.test(path)) {
      if (session && path.startsWith("/signin")) return done(Response.redirect(new URL(safeNext(url.searchParams.get("next")), url).toString(), 302));
      return done(await signinPage(request, s, url));
    }
    if (path.startsWith(SIGNIN_FILES) || OPEN_ICONS.has(path)) return done(await s.assets.fetch(request));
    // The command line's session opens its few requests, not the app's pages and files.
    if (session?.cli && !path.startsWith("/api/")) return withHeaders(json(401, { error: t("server.error.signIn") }), path);
    if (!session) {
      const page = request.method === "GET" && (request.headers.get("Accept") ?? "").includes("text/html");
      if (page) return withHeaders(Response.redirect(new URL(`/signin?next=${encodeURIComponent(path + url.search)}`, url).toString(), 302), path);
      return withHeaders(json(401, { error: t("server.error.signIn") }), path);
    }
    if (path.startsWith("/api/storage")) return done(await storage(request, s, url, now, session));
    if (path === "/api/shares" || path.startsWith("/api/shares/")) {
      checkCli(session, request.method, path);
      return done(await shareApi(request, s, url, now, session.account.id));
    }
    if (path.startsWith("/api/")) return done(json(404, { error: t("server.error.notFound") }));
    return done(await s.assets.fetch(request));
  } catch (e) {
    if (e instanceof Fail) return withHeaders(json(e.status, { error: e.message }, e.headers), path);
    throw e;
  }
}

// ---------- sessions ----------

async function currentSession(request: Request, s: Server, now: number): Promise<Session | null> {
  const bearer = bearerOf(request);
  const t = bearer ?? cookieOf(request, COOKIE);
  if (!t || !TOKEN_RE.test(t)) return null;
  const tokenHash = await hashToken(t);
  const row = await s.db.first<Account & { sCreatedAt: string; lastUsedAt: string; expiresAt: string; kind: string | null }>(
    `SELECT a.*, s.lastUsedAt, s.expiresAt, s.kind FROM sessions s JOIN accounts a ON a.id = s.accountId WHERE s.tokenHash = ?`,
    [tokenHash],
  );
  // A suspended account's sessions end when it is suspended. One made at that moment ends here.
  if (!row || row.suspendedAt) return null;
  // A command line's token works only as a bearer token, a browser's only as its cookie.
  const cli = row.kind === "cli";
  if (cli !== !!bearer) return null;
  const nowIso = toUtcIso(now);
  if (row.expiresAt <= nowIso) {
    await s.db.run("DELETE FROM sessions WHERE tokenHash = ?", [tokenHash]);
    return null;
  }
  const { lastUsedAt: _l, expiresAt: _e, sCreatedAt: _c, kind: _k, ...account } = row;
  let renewed: string | null = null;
  // Extended at most once a day, so most requests cost one read. The command line's session does not run out.
  if (Date.parse(row.lastUsedAt) < now - DAY) {
    await s.db.batch([
      { sql: "UPDATE sessions SET lastUsedAt = ?, expiresAt = ? WHERE tokenHash = ?", params: [nowIso, cli ? CLI_FOREVER : toUtcIso(now + SESSION_DAYS * DAY), tokenHash] },
      { sql: "UPDATE accounts SET lastSeenAt = ? WHERE id = ?", params: [nowIso, account.id] },
    ]);
    if (!cli) renewed = sessionCookie(t, s, SESSION_DAYS * 86_400);
  }
  return { account, tokenHash, cli, renewed };
}

/** Whether an account is suspended (docs/33, "Suspending and removing"). */
async function suspended(s: Server, accountId: string): Promise<boolean> {
  return !!(await s.db.first<{ suspendedAt: string | null }>("SELECT suspendedAt FROM accounts WHERE id = ?", [accountId]))?.suspendedAt;
}

/** A session is made only for an account that is there and not suspended, checked in the statement that makes it. */
const SESSION_FOR_ACTIVE = "WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND suspendedAt IS NULL)";

/**
 * A new session for the account; returns the Set-Cookie value. A suspended account gets none, also when it is
 * suspended at this moment: a session made then would work again once the account is reinstated.
 */
async function startSession(s: Server, accountId: string, request: Request, now: number): Promise<string> {
  const token = randomToken();
  const nowIso = toUtcIso(now);
  const made = await s.db.run(`INSERT INTO sessions (tokenHash, accountId, createdAt, lastUsedAt, expiresAt, device) SELECT ?, ?, ?, ?, ?, ? ${SESSION_FOR_ACTIVE}`, [
    await hashToken(token),
    accountId,
    nowIso,
    nowIso,
    toUtcIso(now + SESSION_DAYS * DAY),
    deviceLabel(request.headers.get("User-Agent")),
    accountId,
  ]);
  if (!made) throw new Fail(403, t("server.error.suspended"));
  await s.db.run("UPDATE accounts SET lastSeenAt = ?, failedSignins = 0, lockedUntil = NULL WHERE id = ?", [nowIso, accountId]);
  return sessionCookie(token, s, SESSION_DAYS * 86_400);
}

// ---------- /auth/ ----------

async function auth(request: Request, s: Server, url: URL, now: number, site: string): Promise<Response> {
  const path = url.pathname;
  const method = request.method;
  const nowIso = toUtcIso(now);
  // The command line exchanges its one-time code here; it holds no cookie, so there is nothing to forge.
  if (method === "POST" && path === "/auth/cli/token") return cliToken(request, s, now);
  // Anything that changes something must come from the site's own pages.
  checkOrigin(request, s);
  const session = await currentSession(request, s, now);
  checkCli(session, method, path);
  const signedIn = () => {
    if (!session) throw new Fail(401, t("server.error.signIn"));
    return session;
  };
  const owner = () => {
    const me = signedIn();
    if (me.account.role !== "owner") throw new Fail(403, t("server.error.ownerOnly"));
    return me;
  };
  const withRenewal = (res: Response) => {
    if (session?.renewed) res.headers.append("Set-Cookie", session.renewed);
    return res;
  };

  if (method === "GET" && path === "/auth/site") {
    const ownerRow = await s.db.first("SELECT id FROM accounts WHERE role = 'owner' LIMIT 1");
    return withRenewal(json(200, { siteId: site, setupNeeded: !ownerRow, google: !!s.config.google, standard: standardOn(s), signedIn: !!session }));
  }

  if (method === "POST" && path === "/auth/setup") {
    const b = await body(request);
    if (await s.db.first("SELECT id FROM accounts WHERE role = 'owner' LIMIT 1")) throw new Fail(404, t("server.error.notFound"));
    const expected = s.config.setupToken ?? "";
    if (expected.length < 16 || typeof b.setupToken !== "string" || !sameString(b.setupToken, expected)) throw new Fail(403, t("server.error.setupSecret"));
    const id = await createAccount(s, { email: email(b.email), name: name(b.name), role: "owner", key: key(b.key) }, nowIso);
    return json(200, { ok: true }, { "Set-Cookie": await startSession(s, id, request, now) });
  }

  if (method === "POST" && path === "/auth/signin") {
    const b = await body(request);
    const e = email(b.email);
    const k = key(b.key);
    const row = await s.db.first<Account & { salt: string | null; hash: string | null }>(
      "SELECT a.*, p.salt, p.hash FROM accounts a LEFT JOIN password_credentials p ON p.accountId = a.id WHERE a.email = ?",
      [e],
    );
    const wrong = new Fail(401, t("server.error.wrongPassword"));
    if (!row) {
      await passwordHash(newSalt(), k); // about the same work as for an existing account
      throw wrong;
    }
    // Each try is counted, and the wait it would bring set, before the password is checked: tries made at the same moment
    // each take their own count, so they cannot all pass before the first one sets the wait. A right password clears
    // both (startSession).
    let tries = { failedSignins: row.failedSignins, lockedUntil: row.lockedUntil };
    for (let attempt = 0; ; attempt++) {
      if (tries.lockedUntil && tries.lockedUntil > nowIso) {
        const s2 = Math.ceil((Date.parse(tries.lockedUntil) - now) / 1000);
        throw new Fail(429, s2 < 90 ? t("server.error.lockedSeconds", { seconds: s2 }) : t("server.error.lockedMinutes", { minutes: Math.ceil(s2 / 60) }), { "Retry-After": String(s2) });
      }
      const failed = tries.failedSignins + 1;
      const wait = failed >= FREE_TRIES ? Math.min(30_000 * 2 ** (failed - FREE_TRIES), 15 * 60_000) : 0;
      const counted = await s.db.run("UPDATE accounts SET failedSignins = ?, lockedUntil = ? WHERE id = ? AND failedSignins = ? AND (lockedUntil IS NULL OR lockedUntil <= ?)", [
        failed,
        wait ? toUtcIso(now + wait) : null,
        row.id,
        tries.failedSignins,
        nowIso,
      ]);
      if (counted) break;
      // Another try took this count first: read the count again.
      const again = await s.db.first<{ failedSignins: number; lockedUntil: string | null }>("SELECT failedSignins, lockedUntil FROM accounts WHERE id = ?", [row.id]);
      if (!again || attempt >= 20) throw wrong;
      tries = again;
    }
    if (!row.salt || !row.hash || !sameString(await passwordHash(row.salt, k), row.hash)) throw wrong;
    return json(200, { ok: true }, { "Set-Cookie": await startSession(s, row.id, request, now) });
  }

  const inviteMatch = path.match(/^\/auth\/invite\/([^/]+)$/);
  if (method === "GET" && inviteMatch) {
    const inv = await openInvite(s, token(inviteMatch[1]), null, nowIso);
    const acc = inv.accountId ? await s.db.first<Account>("SELECT * FROM accounts WHERE id = ?", [inv.accountId]) : null;
    return json(200, { purpose: inv.purpose, email: acc?.email ?? null, name: acc?.name ?? null });
  }

  if (method === "POST" && path === "/auth/join") {
    const b = await body(request);
    const t = token(b.invite);
    const inv = await openInvite(s, t, "join", nowIso);
    const id = await createAccount(s, { email: email(b.email), name: name(b.name), role: "member", key: key(b.key) }, nowIso, inv.id);
    return json(200, { ok: true }, { "Set-Cookie": await startSession(s, id, request, now) });
  }

  if (method === "POST" && path === "/auth/reset") {
    const b = await body(request);
    const inv = await openInvite(s, token(b.token), "reset", nowIso);
    const k = key(b.key);
    const salt = newSalt();
    const hash = await passwordHash(salt, k);
    // The link is taken in one statement, only while it is still open: of two pages sending it at once, one sets the
    // password. A link withdrawn meanwhile (a new one made, the account suspended) sets nothing.
    if (!(await s.db.run("UPDATE invites SET usedAt = ?, usedBy = ? WHERE id = ? AND usedAt IS NULL", [nowIso, inv.accountId, inv.id]))) throw new Fail(410, t("server.error.linkUsed"));
    await s.db.batch([
      { sql: "INSERT OR REPLACE INTO password_credentials (accountId, salt, hash, updatedAt) VALUES (?, ?, ?, ?)", params: [inv.accountId, salt, hash, nowIso] },
      // A new password ends every session.
      { sql: "DELETE FROM sessions WHERE accountId = ?", params: [inv.accountId] },
    ]);
    return json(200, { ok: true }, { "Set-Cookie": await startSession(s, inv.accountId!, request, now) });
  }

  if (method === "POST" && path === "/auth/signout") {
    if (session) await s.db.run("DELETE FROM sessions WHERE tokenHash = ?", [session.tokenHash]);
    return json(200, { ok: true }, { "Set-Cookie": sessionCookie("", s, 0) });
  }

  if (method === "POST" && path === "/auth/signout-others") {
    const me = signedIn();
    const n = await s.db.run("DELETE FROM sessions WHERE accountId = ? AND tokenHash <> ?", [me.account.id, me.tokenHash]);
    return withRenewal(json(200, { ended: n }));
  }

  // One device signed out from Settings, by its id from /auth/me.
  if (method === "POST" && path === "/auth/sessions/end") {
    const me = signedIn();
    const b = await body(request);
    const id = typeof b.id === "string" ? b.id : "";
    const n = await s.db.run("DELETE FROM sessions WHERE accountId = ? AND tokenHash = ?", [me.account.id, id]);
    if (id === me.tokenHash) return json(200, { ended: n }, { "Set-Cookie": sessionCookie("", s, 0) });
    return withRenewal(json(200, { ended: n }));
  }

  // The user allows the command line on their computer (the page /cli/login): a one-time code for its challenge,
  // which the page passes to the command line on 127.0.0.1 and which it exchanges at /auth/cli/token.
  if (method === "POST" && path === "/auth/cli/approve") {
    const me = signedIn();
    const b = await body(request);
    if (typeof b.challenge !== "string" || !TOKEN_RE.test(b.challenge)) throw new Fail(400, t("server.error.cliRequest"));
    const system = typeof b.system === "string" && ["macOS", "Windows", "Linux"].includes(b.system) ? b.system : t("server.device.otherSystem");
    const code = randomToken();
    await s.db.batch([
      { sql: "DELETE FROM cli_logins WHERE expiresAt <= ?", params: [nowIso] },
      {
        sql: "INSERT INTO cli_logins (codeHash, accountId, challenge, system, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?)",
        params: [await hashToken(code), me.account.id, b.challenge, system, nowIso, toUtcIso(now + CLI_CODE_MINUTES * 60_000)],
      },
    ]);
    return withRenewal(json(200, { code }));
  }

  if (method === "GET" && path === "/auth/me") {
    const me = signedIn();
    const a = me.account;
    const [pw, google, sessions, stamps] = await Promise.all([
      s.db.first<{ updatedAt: string }>("SELECT updatedAt FROM password_credentials WHERE accountId = ?", [a.id]),
      s.db.first<{ email: string }>("SELECT email FROM google_identities WHERE accountId = ?", [a.id]),
      s.db.all<{ tokenHash: string; device: string; createdAt: string; lastUsedAt: string; kind: string | null }>("SELECT tokenHash, device, createdAt, lastUsedAt, kind FROM sessions WHERE accountId = ? ORDER BY lastUsedAt DESC", [a.id]),
      grantedStamps(s, [a.id]),
    ]);
    return withRenewal(
      json(200, {
        id: a.id,
        name: a.name,
        email: a.email,
        language: a.language ?? null,
        role: a.role,
        password: !!pw,
        passwordChangedAt: pw?.updatedAt ?? null,
        google: google?.email ?? null,
        // A session's id is the hash of its token, which does not open it.
        sessions: sessions.map((x) => ({ id: x.tokenHash, device: x.device, cli: x.kind === "cli", createdAt: x.createdAt, lastUsedAt: x.lastUsedAt, current: x.tokenHash === me.tokenHash })),
        stamps: stamps.get(a.id) ?? [],
      }),
    );
  }

  // The language chosen in the web app's Settings, kept with the account so a share link opens in it (docs/33).
  if (method === "POST" && path === "/auth/language") {
    const me = signedIn();
    const b = await body(request);
    await s.db.run("UPDATE accounts SET language = ? WHERE id = ?", [language(b.language), me.account.id]);
    return withRenewal(json(200, { ok: true }));
  }

  if (method === "POST" && path === "/auth/name") {
    const me = signedIn();
    const b = await body(request);
    await s.db.run("UPDATE accounts SET name = ? WHERE id = ?", [name(b.name), me.account.id]);
    return withRenewal(json(200, { ok: true }));
  }

  if (method === "POST" && (path === "/auth/password" || path === "/auth/email")) {
    const me = signedIn();
    const b = await body(request);
    const cred = await s.db.first<{ salt: string; hash: string }>("SELECT salt, hash FROM password_credentials WHERE accountId = ?", [me.account.id]);
    // Setting a first password (an account made with Google) needs no current one.
    if (cred && !sameString(await passwordHash(cred.salt, key(b.key)), cred.hash)) throw new Fail(401, t("server.error.currentPassword"));
    const newKey = key(b.newKey);
    const salt = newSalt();
    const hash = await passwordHash(salt, newKey);
    // Every statement holds only while the password is still the one just checked: of two changes sent at once, one goes
    // in whole (the address and the key made from it together) and the other changes nothing and is told, so neither
    // ends the session of the browser that made the other.
    const accountId = me.account.id;
    const still = cred ? { sql: "EXISTS (SELECT 1 FROM password_credentials WHERE accountId = ? AND hash = ?)", params: [accountId, cred.hash] } : { sql: "NOT EXISTS (SELECT 1 FROM password_credentials WHERE accountId = ?)", params: [accountId] };
    const statements: { sql: string; params: (string | number | null)[] }[] = [];
    if (path === "/auth/email") {
      const e = email(b.email);
      const taken = await s.db.first<{ id: string }>("SELECT id FROM accounts WHERE email = ?", [e]);
      if (taken && taken.id !== accountId) throw new Fail(409, t("server.error.emailTaken"));
      statements.push({ sql: `UPDATE accounts SET email = ? WHERE id = ? AND ${still.sql}`, params: [e, accountId, ...still.params] });
    }
    statements.push(
      cred
        ? { sql: "UPDATE password_credentials SET salt = ?, hash = ?, updatedAt = ? WHERE accountId = ? AND hash = ?", params: [salt, hash, nowIso, accountId, cred.hash] }
        : { sql: "INSERT INTO password_credentials (accountId, salt, hash, updatedAt) VALUES (?, ?, ?, ?) ON CONFLICT (accountId) DO NOTHING", params: [accountId, salt, hash, nowIso] },
      { sql: "DELETE FROM sessions WHERE accountId = ? AND tokenHash <> ? AND EXISTS (SELECT 1 FROM password_credentials WHERE accountId = ? AND hash = ?)", params: [accountId, me.tokenHash, accountId, hash] },
    );
    try {
      await s.db.batch(statements);
    } catch (err) {
      // The address taken by an account made at the same moment.
      if (uniqueViolation(err)) throw new Fail(409, t("server.error.emailTaken"));
      throw err;
    }
    if ((await s.db.first<{ hash: string }>("SELECT hash FROM password_credentials WHERE accountId = ?", [accountId]))?.hash !== hash) throw new Fail(409, t("server.error.passwordChanged"));
    return withRenewal(json(200, { ok: true }));
  }

  // ---------- Google ----------

  if (method === "GET" && path === "/auth/google/start") {
    const google = s.config.google;
    if (!google) throw new Fail(404, t("server.error.noGoogle"));
    const invite = url.searchParams.get("invite");
    const typed = url.searchParams.get("name")?.trim().replace(/\s+/g, " ").slice(0, 80) || null;
    const start = await googleStart(s.db, google, siteOrigin(s, url), {
      purpose: "signin",
      next: safeNext(url.searchParams.get("next")),
      invite: invite && TOKEN_RE.test(invite) ? invite : null,
      name: typed,
      linkAccountId: url.searchParams.get("link") ? signedIn().account.id : null,
    }, now, s.config.secureCookies !== false);
    return new Response(null, { status: 302, headers: { Location: start.location, "Set-Cookie": start.cookie, "Cache-Control": "no-store" } });
  }

  if (method === "GET" && path === "/auth/google/callback") {
    const google = s.config.google;
    if (!google) throw new Fail(404, t("server.error.noGoogle"));
    const go = (to: string, cookie?: string) => {
      const res = new Response(null, { status: 302, headers: { Location: new URL(to, url).toString(), "Cache-Control": "no-store" } });
      res.headers.append("Set-Cookie", clearGoogleCookie(s.config.secureCookies !== false));
      if (cookie) res.headers.append("Set-Cookie", cookie);
      return res;
    };
    const started = await googlePurpose(s.db, url);
    const storageBack = (code: string) => withParam(safeNext(started?.next), "storage-error", code);
    let identity: GoogleIdentity;
    let login;
    let refreshToken: string | null;
    let scope: string;
    try {
      ({ identity, login, refreshToken, scope } = await googleFinish(s.db, google, siteOrigin(s, url), url, cookieOf(request, GOOGLE_COOKIE), now, s.fetch ?? ((i, init) => fetch(i, init))));
    } catch (e) {
      if (e instanceof GoogleError) return go(started?.purpose === "storage" ? storageBack(e.problem) : `/signin?error=google-${e.problem}`);
      throw e;
    }

    if (login.purpose === "storage") {
      if (!login.linkAccountId || !standardOn(s)) return go(storageBack("failed"));
      // The user may untick Drive on Google's screen, and Google gives a lasting key only with consent.
      if (!scope.split(" ").includes(DRIVE_FILE)) return go(storageBack("no-drive"));
      if (!refreshToken) return go(storageBack("no-key"));
      // An account removed or suspended while the user was on Google's page keeps no key.
      if (!(await saveStorageKey(s, login.linkAccountId, identity.email, scope, refreshToken, nowIso))) return go(storageBack("failed"));
      // The Google account connected for Standard also signs in, unless the account has one already or another
      // account uses this one: one statement, so a sign-in linked at the same moment is not replaced.
      await s.db.run(
        `INSERT INTO google_identities (accountId, sub, email, linkedAt) SELECT ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND suspendedAt IS NULL)
           AND NOT EXISTS (SELECT 1 FROM google_identities WHERE accountId = ? OR sub = ?)`,
        [login.linkAccountId, identity.sub, identity.email, nowIso, login.linkAccountId, login.linkAccountId, identity.sub],
      );
      return go(withParam(safeNext(login.next), "storage", "connected"));
    }
    const owner = await s.db.first<{ accountId: string }>("SELECT accountId FROM google_identities WHERE sub = ?", [identity.sub]);

    if (login.linkAccountId) {
      if (owner && owner.accountId !== login.linkAccountId) return go("/settings?error=google-taken");
      try {
        // Only for an account still there, and never over another account's sign-in linked meanwhile.
        await s.db.run(
          `INSERT INTO google_identities (accountId, sub, email, linkedAt) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND suspendedAt IS NULL)
           ON CONFLICT (accountId) DO UPDATE SET sub = excluded.sub, email = excluded.email, linkedAt = excluded.linkedAt`,
          [login.linkAccountId, identity.sub, identity.email, nowIso, login.linkAccountId],
        );
      } catch (e) {
        if (uniqueViolation(e)) return go("/settings?error=google-taken");
        throw e;
      }
      return go("/settings");
    }

    if (login.invite) {
      const back = `/join/${login.invite}`;
      if (owner) return go(`${back}?error=google-taken`);
      let inviteId: string;
      try {
        inviteId = (await openInvite(s, login.invite, "join", nowIso)).id;
        const id = await createAccount(s, { email: identity.email, name: login.name ?? identity.email.split("@")[0]!, role: "member", google: identity }, nowIso, inviteId);
        return go("/", await startSession(s, id, request, now));
      } catch (e) {
        if (e instanceof Fail) return go(`${back}?error=${e.status === 409 ? "email-taken" : "invite"}`);
        throw e;
      }
    }

    if (!owner) return go("/signin?error=google-no-account");
    if (await suspended(s, owner.accountId)) return go("/signin?error=suspended");
    return go(safeNext(login.next), await startSession(s, owner.accountId, request, now));
  }

  if (method === "DELETE" && path === "/auth/google") {
    const me = signedIn();
    if (!(await s.db.first("SELECT accountId FROM password_credentials WHERE accountId = ?", [me.account.id]))) throw new Fail(400, t("server.error.passwordFirst"));
    await s.db.run("DELETE FROM google_identities WHERE accountId = ?", [me.account.id]);
    return withRenewal(json(200, { ok: true }));
  }

  // ---------- owner ----------

  if (method === "GET" && path === "/auth/people") {
    owner();
    const people = await s.db.all<Account & { hasPassword: number; googleEmail: string | null }>(
      `SELECT a.*, (p.accountId IS NOT NULL) AS hasPassword, g.email AS googleEmail
       FROM accounts a LEFT JOIN password_credentials p ON p.accountId = a.id LEFT JOIN google_identities g ON g.accountId = a.id
       ORDER BY a.role = 'owner' DESC, a.name`,
    );
    const invites = await s.db.all<{ id: string; note: string | null; createdAt: string; expiresAt: string }>(
      "SELECT id, note, createdAt, expiresAt FROM invites WHERE purpose = 'join' AND usedAt IS NULL AND expiresAt > ? ORDER BY createdAt DESC",
      [nowIso],
    );
    const stamps = await grantedStamps(s, people.map((p) => p.id));
    return withRenewal(
      json(200, {
        people: people.map((p) => ({ id: p.id, name: p.name, email: p.email, role: p.role, password: !!p.hasPassword, google: p.googleEmail, createdAt: p.createdAt, lastSeenAt: p.lastSeenAt, suspendedAt: p.suspendedAt, stamps: stamps.get(p.id) ?? [] })),
        invites,
      }),
    );
  }

  if (method === "POST" && path === "/auth/invites") {
    const me = owner();
    const b = await body(request);
    const note = typeof b.note === "string" ? b.note.trim().slice(0, 80) || null : null;
    const link = await makeInvite(s, url, "join", null, note, me.account.id, now, INVITE_DAYS * DAY);
    return withRenewal(json(200, link));
  }

  const inviteDelete = path.match(/^\/auth\/invites\/([^/]+)$/);
  if (method === "DELETE" && inviteDelete) {
    owner();
    await s.db.run("DELETE FROM invites WHERE id = ? AND usedAt IS NULL", [inviteDelete[1]!]);
    return withRenewal(json(200, { ok: true }));
  }

  const personReset = path.match(/^\/auth\/people\/([^/]+)\/reset$/);
  if (method === "POST" && personReset) {
    const me = owner();
    const acc = await s.db.first<Account>("SELECT * FROM accounts WHERE id = ?", [personReset[1]!]);
    if (!acc) throw new Fail(404, t("server.error.noPerson"));
    // One open reset link per person: a new one replaces the old.
    await s.db.run("DELETE FROM invites WHERE purpose = 'reset' AND accountId = ? AND usedAt IS NULL", [acc.id]);
    return withRenewal(json(200, await makeInvite(s, url, "reset", acc.id, null, me.account.id, now, RESET_HOURS * 3_600_000)));
  }

  // Suspending keeps everything of the account (its storage key, terms and links) but lets it do nothing: its sessions
  // and open reset links end, it cannot sign in, and its links answer as stopped ones do. Reinstating undoes it.
  const personSuspend = path.match(/^\/auth\/people\/([^/]+)\/(suspend|reinstate)$/);
  if (method === "POST" && personSuspend) {
    const me = owner();
    const id = personSuspend[1]!;
    if (id === me.account.id) throw new Fail(400, t("server.error.ownerStays"));
    if (!(await s.db.first("SELECT id FROM accounts WHERE id = ?", [id]))) throw new Fail(404, t("server.error.noPerson"));
    if (personSuspend[2] === "reinstate") await s.db.run("UPDATE accounts SET suspendedAt = NULL WHERE id = ?", [id]);
    else {
      await s.db.batch([
        { sql: "UPDATE accounts SET suspendedAt = ? WHERE id = ?", params: [nowIso, id] },
        { sql: "DELETE FROM sessions WHERE accountId = ?", params: [id] },
        { sql: "DELETE FROM cli_logins WHERE accountId = ?", params: [id] },
        { sql: "DELETE FROM google_logins WHERE linkAccountId = ?", params: [id] },
        { sql: "DELETE FROM invites WHERE purpose = 'reset' AND accountId = ? AND usedAt IS NULL", params: [id] },
      ]);
    }
    return withRenewal(json(200, { ok: true }));
  }

  // A stamp the owner gives a person, or takes back (docs/24, "Stamps the owner gives"): one of core's list, the owner
  // included. Giving one already given keeps its first date.
  const personStamp = path.match(/^\/auth\/people\/([^/]+)\/stamps\/([^/]+)$/);
  if ((method === "POST" || method === "DELETE") && personStamp) {
    const me = owner();
    const id = personStamp[1]!;
    const stamp = personStamp[2]!;
    if (!isGrantedStampId(stamp)) throw new Fail(404, t("server.error.notFound"));
    if (!(await s.db.first("SELECT id FROM accounts WHERE id = ?", [id]))) throw new Fail(404, t("server.error.noPerson"));
    if (method === "POST") await s.db.run("INSERT OR IGNORE INTO granted_stamps (accountId, stamp, grantedAt, grantedBy) VALUES (?, ?, ?, ?)", [id, stamp, nowIso, me.account.id]);
    else await s.db.run("DELETE FROM granted_stamps WHERE accountId = ? AND stamp = ?", [id, stamp]);
    return withRenewal(json(200, { ok: true }));
  }

  const personDelete = path.match(/^\/auth\/people\/([^/]+)$/);
  if (method === "DELETE" && personDelete) {
    const me = owner();
    const id = personDelete[1]!;
    if (id === me.account.id) throw new Fail(400, t("server.error.ownerStays"));
    // Their sessions and sign-ins under way end first, so nothing of theirs is made while Google revokes the key.
    await s.db.batch([
      { sql: "DELETE FROM sessions WHERE accountId = ?", params: [id] },
      { sql: "DELETE FROM cli_logins WHERE accountId = ?", params: [id] },
      { sql: "DELETE FROM google_logins WHERE linkAccountId = ?", params: [id] },
    ]);
    await dropStorageKey(s, id);
    await removeAccount(s, id);
    return withRenewal(json(200, { ok: true }));
  }

  throw new Fail(404, t("server.error.notFound"));
}

/** A new account, with a password key or a Google identity (or both). */
/**
 * The command line exchanges the one-time code for its session, proving with the PKCE verifier that it is the program
 * that asked. The code works once and for a few minutes. Returns the session token, which the command line keeps.
 */
async function cliToken(request: Request, s: Server, now: number): Promise<Response> {
  const b = await body(request);
  const code = typeof b.code === "string" && TOKEN_RE.test(b.code) ? b.code : null;
  const verifier = typeof b.verifier === "string" && /^[A-Za-z0-9._~-]{43,128}$/.test(b.verifier) ? b.verifier : null;
  if (!code || !verifier) throw new Fail(400, t("server.error.cliSigninUnread"));
  const codeHash = await hashToken(code);
  const row = await s.db.first<{ accountId: string; challenge: string; system: string; expiresAt: string }>("SELECT accountId, challenge, system, expiresAt FROM cli_logins WHERE codeHash = ?", [codeHash]);
  // Whoever deletes the code takes it: a code sent twice at once gives one session.
  const taken = await s.db.run("DELETE FROM cli_logins WHERE codeHash = ?", [codeHash]);
  const nowIso = toUtcIso(now);
  if (!row || !taken || row.expiresAt <= nowIso || !sameString(b64url(await sha256(verifier)), row.challenge)) throw new Fail(400, t("server.error.cliSigninExpired"));
  const a = await s.db.first<{ name: string; email: string; suspendedAt: string | null }>("SELECT name, email, suspendedAt FROM accounts WHERE id = ?", [row.accountId]);
  if (!a) throw new Fail(400, t("server.error.accountGone"));
  if (a.suspendedAt) throw new Fail(403, t("server.error.suspended"));
  const session = randomToken();
  const made = await s.db.run(`INSERT INTO sessions (tokenHash, accountId, createdAt, lastUsedAt, expiresAt, device, kind) SELECT ?, ?, ?, ?, ?, ?, 'cli' ${SESSION_FOR_ACTIVE}`, [
    await hashToken(session),
    row.accountId,
    nowIso,
    nowIso,
    CLI_FOREVER,
    t("server.device.cli", { system: row.system }),
    row.accountId,
  ]);
  if (!made) throw new Fail(403, t("server.error.suspended"));
  await s.db.run("UPDATE accounts SET lastSeenAt = ? WHERE id = ?", [nowIso, row.accountId]);
  return json(200, { token: session, name: a.name, email: a.email });
}

async function createAccount(
  s: Server,
  a: { email: string; name: string; role: "owner" | "member"; key?: string; google?: GoogleIdentity },
  nowIso: string,
  inviteId?: string,
): Promise<string> {
  if (await s.db.first("SELECT id FROM accounts WHERE email = ?", [a.email])) throw new Fail(409, t("server.error.accountExists"));
  const id = newId();
  // The owner is made only while there is none, in the statement that makes it: two setups at once make one.
  const statements: { sql: string; params: (string | number | null)[] }[] = [
    a.role === "owner"
      ? { sql: "INSERT INTO accounts (id, email, name, role, createdAt) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE role = 'owner')", params: [id, a.email, a.name, a.role, nowIso] }
      : { sql: "INSERT INTO accounts (id, email, name, role, createdAt) VALUES (?, ?, ?, ?, ?)", params: [id, a.email, a.name, a.role, nowIso] },
  ];
  if (a.key) {
    const salt = newSalt();
    statements.push({ sql: "INSERT INTO password_credentials (accountId, salt, hash, updatedAt) VALUES (?, ?, ?, ?)", params: [id, salt, await passwordHash(salt, a.key), nowIso] });
  }
  if (a.google) statements.push({ sql: "INSERT INTO google_identities (accountId, sub, email, linkedAt) VALUES (?, ?, ?, ?)", params: [id, a.google.sub, a.google.email, nowIso] });
  // Marking the invitation used in the same transaction, only while it is still open, makes it single-use even
  // when two people open it at once.
  if (inviteId) statements.push({ sql: "UPDATE invites SET usedAt = ?, usedBy = ? WHERE id = ? AND usedAt IS NULL", params: [nowIso, id, inviteId] });
  try {
    await s.db.batch(statements);
  } catch (e) {
    // The address, or the Google account, taken by an account made at the same moment.
    if (uniqueViolation(e)) throw new Fail(409, t("server.error.accountExists"));
    throw e;
  }
  if (a.role === "owner" && !(await s.db.first("SELECT id FROM accounts WHERE id = ?", [id]))) {
    await removeAccount(s, id);
    throw new Fail(404, t("server.error.notFound"));
  }
  if (inviteId) {
    const used = await s.db.first<{ usedBy: string }>("SELECT usedBy FROM invites WHERE id = ?", [inviteId]);
    if (used?.usedBy !== id) {
      await removeAccount(s, id);
      throw new Fail(410, t("server.error.inviteUsed"));
    }
  }
  return id;
}

/** The stamps the owner gave each of these accounts, oldest first, by account. Ids no longer in core's list are left out. */
export async function grantedStamps(s: Server, accountIds: string[]): Promise<Map<string, GrantedStamp[]>> {
  const out = new Map<string, GrantedStamp[]>();
  if (!accountIds.length) return out;
  const rows = await s.db.all<{ accountId: string; stamp: string; grantedAt: string }>(
    `SELECT accountId, stamp, grantedAt FROM granted_stamps WHERE accountId IN (${accountIds.map(() => "?").join(", ")}) ORDER BY grantedAt`,
    accountIds,
  );
  for (const r of rows) if (isGrantedStampId(r.stamp)) out.set(r.accountId, [...(out.get(r.accountId) ?? []), { id: r.stamp, grantedAt: r.grantedAt }]);
  return out;
}

async function removeAccount(s: Server, id: string) {
  await s.db.batch([
    { sql: "DELETE FROM sessions WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM cli_logins WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM google_logins WHERE linkAccountId = ?", params: [id] },
    { sql: "DELETE FROM password_credentials WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM google_identities WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM invites WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM storage_connections WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM consents WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM granted_stamps WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM share_previews WHERE shareId IN (SELECT id FROM shares WHERE accountId = ?)", params: [id] },
    { sql: "DELETE FROM shares WHERE accountId = ?", params: [id] },
    { sql: "DELETE FROM accounts WHERE id = ?", params: [id] },
  ]);
}

async function makeInvite(s: Server, url: URL, purpose: "join" | "reset", accountId: string | null, note: string | null, createdBy: string, now: number, validMs: number) {
  const t = randomToken();
  const id = newId();
  const expiresAt = toUtcIso(now + validMs);
  await s.db.run("INSERT INTO invites (id, tokenHash, purpose, accountId, note, createdBy, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
    id,
    await hashToken(t),
    purpose,
    accountId,
    note,
    createdBy,
    toUtcIso(now),
    expiresAt,
  ]);
  const base = s.config.origins[0] ?? url.origin;
  return { id, link: `${base}/${purpose}/${t}`, expiresAt };
}

async function openInvite(s: Server, invite: string, purpose: "join" | "reset" | null, nowIso: string) {
  const inv = await s.db.first<{ id: string; purpose: "join" | "reset"; accountId: string | null; expiresAt: string; usedAt: string | null }>(
    "SELECT id, purpose, accountId, expiresAt, usedAt FROM invites WHERE tokenHash = ?",
    [await hashToken(invite)],
  );
  if (!inv || (purpose && inv.purpose !== purpose)) throw new Fail(404, t("server.error.linkInvalid"));
  if (inv.usedAt) throw new Fail(410, t("server.error.linkUsed"));
  if (inv.expiresAt <= nowIso) throw new Fail(410, t("server.error.linkExpired"));
  return inv;
}

// ---------- Standard mode: the storage key (docs/32, "Connecting storage") ----------

export const standardOn = (s: Server) => !!(s.config.google && s.config.tokenKey);

function withParam(path: string, key: string, value: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;
}

export interface StorageRow {
  id: string;
  accountId: string;
  /** The log's folder in the storage (a Google Drive folder id), told by the app when it makes a link. */
  location: string | null;
  externalAccount: string | null;
  tokenCiphertext: string;
  tokenIv: string;
  status: "ok" | "broken";
  /** When the key in use was made: connecting again makes a new one. */
  createdAt: string;
}

/** Save the account's key; false when the account is gone or suspended, which keeps none. */
async function saveStorageKey(s: Server, accountId: string, externalAccount: string, scope: string, refreshToken: string, nowIso: string): Promise<boolean> {
  // One connection per account: connecting again replaces the key in the same row. The old key is not revoked,
  // because with Google that would also end the new one (it belongs to the same grant).
  const existing = await s.db.first<{ id: string; location: string | null }>("SELECT id, location FROM storage_connections WHERE accountId = ?", [accountId]);
  const id = existing?.id ?? newId();
  const sealed = await sealToken(s.config.tokenKey!, JSON.stringify({ refresh_token: refreshToken }), `${id}|${accountId}`);
  const saved = await s.db.run(
    `INSERT OR REPLACE INTO storage_connections
      (id, accountId, backend, format, location, externalAccount, scope, tokenCiphertext, tokenIv, tokenKeyId, tokenFormat, status, statusAt, createdAt, lastUsedAt)
     SELECT ?, ?, 'gdrive', 'json_tables', ?, ?, ?, ?, ?, '1', 1, 'ok', ?, ?, NULL WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND suspendedAt IS NULL)`,
    // Connecting again keeps the log's folder, so the links work again at once.
    [id, accountId, existing?.location ?? null, externalAccount, scope, sealed.ciphertext, sealed.iv, nowIso, nowIso, accountId],
  );
  return saved > 0;
}

export async function storageKey(s: Server, row: StorageRow): Promise<string> {
  const plain = await openToken(s.config.tokenKey!, { ciphertext: row.tokenCiphertext, iv: row.tokenIv }, `${row.id}|${row.accountId}`);
  return (JSON.parse(plain) as { refresh_token: string }).refresh_token;
}

/** Revoke the account's key with Google and delete it, with the terms accepted. */
async function dropStorageKey(s: Server, accountId: string) {
  const row = await s.db.first<StorageRow>("SELECT * FROM storage_connections WHERE accountId = ?", [accountId]);
  if (row && s.config.tokenKey) {
    try {
      await googleRevoke(await storageKey(s, row), s.fetch ?? ((i, init) => fetch(i, init)));
    } catch {
      // a key that cannot be opened cannot be used either; it is deleted below
    }
  }
  await s.db.batch([
    { sql: "DELETE FROM storage_connections WHERE accountId = ?", params: [accountId] },
    { sql: "DELETE FROM consents WHERE accountId = ?", params: [accountId] },
    // Leaving Standard stops every link at once (docs/32, "Changing mode"), and their previews go with them.
    { sql: "DELETE FROM share_previews WHERE shareId IN (SELECT id FROM shares WHERE accountId = ?)", params: [accountId] },
    { sql: "DELETE FROM shares WHERE accountId = ?", params: [accountId] },
  ]);
}

async function storage(request: Request, s: Server, url: URL, now: number, session: Session): Promise<Response> {
  const path = url.pathname;
  const method = request.method;
  const me = session.account;
  const nowIso = toUtcIso(now);
  checkOrigin(request, s);
  checkCli(session, method, path);
  const row = await s.db.first<StorageRow>("SELECT * FROM storage_connections WHERE accountId = ?", [me.id]);

  if (method === "GET" && path === "/api/storage") {
    const consent = await s.db.first<{ acceptedAt: string }>("SELECT acceptedAt FROM consents WHERE accountId = ? AND termsVersion = ?", [me.id, TERMS_VERSION]);
    // The dates for Settings (docs/32, "Settings in Standard mode"): when the current terms were accepted, and when the
    // key in use was made.
    return json(200, {
      available: standardOn(s),
      termsVersion: TERMS_VERSION,
      accepted: !!consent,
      acceptedAt: consent?.acceptedAt ?? null,
      connected: !!row,
      account: row?.externalAccount ?? null,
      connectedAt: row?.createdAt ?? null,
      status: row?.status ?? null,
    });
  }

  if (method === "POST" && path === "/api/storage/terms") {
    const b = await body(request);
    if (b.version !== TERMS_VERSION) throw new Fail(409, t("server.error.termsChanged"));
    await s.db.run("INSERT OR IGNORE INTO consents (accountId, termsVersion, acceptedAt) VALUES (?, ?, ?)", [me.id, TERMS_VERSION, nowIso]);
    return json(200, { ok: true });
  }

  if (method === "GET" && path === "/api/storage/connect") {
    const back = safeNext(url.searchParams.get("next"));
    const goBack = (code: string) => new Response(null, { status: 302, headers: { Location: new URL(withParam(back, "storage-error", code), url).toString(), "Cache-Control": "no-store" } });
    if (!standardOn(s)) return goBack("unavailable");
    if (!(await s.db.first("SELECT accountId FROM consents WHERE accountId = ? AND termsVersion = ?", [me.id, TERMS_VERSION]))) return goBack("terms");
    const start = await googleStart(s.db, s.config.google!, siteOrigin(s, url), { purpose: "storage", next: back, invite: null, name: null, linkAccountId: me.id }, now, s.config.secureCookies !== false);
    return new Response(null, { status: 302, headers: { Location: start.location, "Set-Cookie": start.cookie, "Cache-Control": "no-store" } });
  }

  if (method === "POST" && path === "/api/storage/token") {
    if (!row) throw new Fail(404, t("server.error.notConnected"));
    if (row.status === "broken" || !standardOn(s)) throw new Fail(409, t("server.error.driveKeyBroken"));
    let access: Awaited<ReturnType<typeof googleAccess>>;
    try {
      access = await googleAccess(s.config.google!, await storageKey(s, row), s.fetch ?? ((i, init) => fetch(i, init)));
    } catch (e) {
      // Google down or refusing for another reason than the key: the app shows "Not synced" and tries again later.
      if (e instanceof GoogleError || e instanceof TypeError) throw new Fail(502, t("server.error.googleSilent"));
      throw e;
    }
    if (access === "broken") {
      // Only the key Google refused: one saved since (the user connected again meanwhile) stays as it is.
      await s.db.run("UPDATE storage_connections SET status = 'broken', statusAt = ? WHERE id = ? AND tokenIv = ?", [nowIso, row.id, row.tokenIv]);
      throw new Fail(409, t("server.error.driveKeyBroken"));
    }
    await s.db.run("UPDATE storage_connections SET lastUsedAt = ? WHERE id = ?", [nowIso, row.id]);
    return json(200, { accessToken: access.accessToken, expiresAt: toUtcIso(now + access.expiresIn * 1000), account: row.externalAccount });
  }

  if (method === "POST" && path === "/api/storage/disconnect") {
    await dropStorageKey(s, me.id);
    return json(200, { ok: true });
  }

  throw new Fail(404, t("server.error.notFound"));
}
