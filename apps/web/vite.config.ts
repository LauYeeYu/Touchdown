import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { SECURITY_HEADERS } from "@touchdown/server/headers";
import { GOOGLE_CLIENT_ID } from "./src/config.ts";
import { policyHtml, type Policy } from "./policies.ts";

// Development only: serve the owner's local backup (written by `touchdown import … --out`) so an empty
// browser can load it. The file stays in data/private/ (git-ignored); it is never part of a build, and the
// dev server listens on 127.0.0.1 only.
const LOCAL_BACKUP = process.env.TOUCHDOWN_LOCAL_BACKUP ?? resolve(import.meta.dirname, "../../data/private/touchdown-backup.zip");

function localBackup(): Plugin {
  // When the browser last asked for a page with a hard refresh (Shift-reload sends "Cache-Control: no-cache").
  let hardReloadAt = 0;
  return {
    name: "touchdown-local-backup",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.method === "GET" && (req.headers.accept ?? "").includes("text/html") && /no-cache/.test(req.headers["cache-control"] ?? "")) hardReloadAt = Date.now();
        next();
      });
      server.middlewares.use("/__local/backup-info", (req, res) => {
        const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(local && existsSync(LOCAL_BACKUP) ? { modified: statSync(LOCAL_BACKUP).mtimeMs, hardReloadAt } : {}));
      });
      // Whether this request came with "no-cache": src/data/localBackup.ts tells a hard refresh from a browser
      // with its cache disabled by it.
      server.middlewares.use("/__local/cache-probe", (req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify({ noCache: /no-cache/.test(req.headers["cache-control"] ?? "") }));
      });
      server.middlewares.use("/__local/backup.zip", (req, res) => {
        const host = req.socket.remoteAddress ?? "";
        if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(host) || !existsSync(LOCAL_BACKUP)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Cache-Control", "no-store");
        res.end(readFileSync(LOCAL_BACKUP));
      });
    },
  };
}

// Development only: the inbox of spotting sessions (`touchdown spot` writes data/private/inbox/*.json). The app
// lists the sessions waiting; an imported one moves to inbox/imported/ (kept 30 days), a discarded one is deleted.
// With a storage chosen (`touchdown storage`), the inbox is in the user's storage instead and the app reads it after
// each sync (docs/21, "Getting a session to the web app"); this one is for a CLI without storage.
const INBOX = process.env.TOUCHDOWN_INBOX ?? resolve(import.meta.dirname, "../../data/private/inbox");
const LOCAL_PHOTOS = resolve(import.meta.dirname, "../../data/private/photos");
const IMPORTED_KEEP_DAYS = 30;

const fromThisComputer = (req: IncomingMessage) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");

function sendJson(res: ServerResponse, body: unknown, status = 200) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function localInbox(): Plugin {
  const imported = join(INBOX, "imported");
  const prune = () => {
    if (!existsSync(imported)) return;
    const before = Date.now() - IMPORTED_KEEP_DAYS * 86_400_000;
    for (const f of readdirSync(imported)) if (statSync(join(imported, f)).mtimeMs < before) rmSync(join(imported, f));
  };
  return {
    name: "touchdown-local-inbox",
    apply: "serve",
    configureServer(server) {
      // Photos in data/private/photos/, for trying the photos' pages and review without a storage (lib/photos.ts).
      server.middlewares.use("/__local/photos", (req, res) => {
        if (!fromThisComputer(req) || req.headers["x-touchdown"] !== "1") return sendJson(res, {}, 404);
        const name = basename(new URL(req.url ?? "/", "http://localhost").pathname);
        const path = join(LOCAL_PHOTOS, name);
        if (req.method !== "GET" || !/^[0-9a-f]{32}(-2048|-480)?\.jpg$/.test(name) || !existsSync(path)) return sendJson(res, {}, 404);
        res.setHeader("Content-Type", "image/jpeg");
        res.end(readFileSync(path));
      });
      server.middlewares.use("/__local/inbox", (req, res) => {
        // Only the app itself: a request from this computer, carrying the app's header (another site's page would
        // need a CORS preflight to send it, and the dev server allows none from other origins).
        if (!fromThisComputer(req) || req.headers["x-touchdown"] !== "1") return sendJson(res, {}, 404);
        const url = new URL(req.url ?? "/", "http://localhost");
        if (req.method === "GET" && url.pathname === "/") {
          prune();
          const names = existsSync(INBOX) ? readdirSync(INBOX).filter((f) => f.endsWith(".json")) : [];
          const files = names.map((name) => {
            const path = join(INBOX, name);
            try {
              return { name, modified: statSync(path).mtimeMs, file: JSON.parse(readFileSync(path, "utf8")) as unknown };
            } catch {
              return { name, modified: 0, file: null }; // being written: read again next time
            }
          });
          return sendJson(res, files);
        }
        const name = url.searchParams.get("name") ?? "";
        const path = join(INBOX, basename(name));
        if (req.method !== "POST" || basename(name) !== name || !name.endsWith(".json") || !existsSync(path)) return sendJson(res, { ok: false }, 404);
        if (url.pathname === "/imported") {
          mkdirSync(imported, { recursive: true });
          renameSync(path, join(imported, name));
          // The 30 days count from the import, not from when the session last saved.
          const now = new Date();
          utimesSync(join(imported, name), now, now);
        } else if (url.pathname === "/discard") rmSync(path);
        else return sendJson(res, { ok: false }, 404);
        sendJson(res, { ok: true });
      });
    },
  };
}

// Every stylesheet link in index.html carries the build's date and time in UTC (`?v=20261023T153012Z`), so a new
// deployment's CSS is fetched again instead of waiting on the browser's cache (docs/30, "Caching").
export function styleVersion(): Plugin {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return {
    name: "touchdown-style-version",
    transformIndexHtml: {
      order: "post",
      handler: (html) =>
        html.replace(/<link\b[^>]*>/g, (tag) => (/\brel="stylesheet"/.test(tag) ? tag.replace(/\bhref="(\/[^"?#]*)"/, `href="$1?v=${stamp}"`) : tag)),
    },
  };
}

// Development only: the real server (packages/server) answers /auth/ with its own database in data/private/, and
// the sign-in pages, the privacy policy and the terms open at their addresses, so signing in can be tried here. The rest of the dev server is not
// behind the sign-in; the Node server (`npm run serve`) is, like the hosted site.
const PRIVATE = resolve(import.meta.dirname, "../../data/private");
const SIGNIN_PAGES = /^\/(signin|setup|join\/[^/?]+|reset\/[^/?]+)\/?(\?.*)?$/;
const SHARE_PAGE = /^\/p\/[A-Za-z0-9_-]{22}\/?(\?.*)?$/;

function accounts(): Plugin {
  return {
    name: "touchdown-accounts",
    apply: "serve",
    async configureServer(server) {
      const { handle } = await import("@touchdown/server");
      const { sqliteFile } = await import("@touchdown/server/node");
      const dbFile = process.env.TOUCHDOWN_DEV_DB ?? join(PRIVATE, "dev-server.sqlite");
      mkdirSync(dirname(dbFile), { recursive: true });
      // The secret for /setup, made once and kept next to the database.
      const tokenFile = join(dirname(dbFile), "dev-setup-token.txt");
      if (!existsSync(tokenFile)) writeFileSync(tokenFile, randomBytes(24).toString("base64url") + "\n", { mode: 0o600 });
      const db = sqliteFile(dbFile);
      const port = server.config.server.port ?? 5173;
      // Signing in with Google and Standard mode need the web client's secret, kept next to the database
      // (data/private/google-client-secret.txt).
      const secretFile = join(dirname(dbFile), "google-client-secret.txt");
      const google = existsSync(secretFile) ? { clientId: GOOGLE_CLIENT_ID, clientSecret: readFileSync(secretFile, "utf8").trim() } : undefined;
      // Standard mode's storage keys are encrypted with a key made once, next to the database.
      const keyFile = join(dirname(dbFile), "dev-token-key.txt");
      if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
      const config = { origins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`], setupToken: readFileSync(tokenFile, "utf8").trim(), secureCookies: false, google, tokenKey: readFileSync(keyFile, "utf8").trim() };
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? "/";
        const policy = url.match(/^\/(privacy|terms)\/?(\?.*)?$/)?.[1] as Policy | undefined;
        if (policy) {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(policyHtml(policy, "/src/styles/app.css"));
          return;
        }
        if (SIGNIN_PAGES.test(url)) {
          req.url = "/signin.html";
          return next();
        }
        // A share link's page is the share page's own entry; its content and tracks come from the server (docs/32).
        if (SHARE_PAGE.test(url)) {
          req.url = "/share.html";
          return next();
        }
        if (!url.startsWith("/auth/") && !url.startsWith("/api/storage") && !url.startsWith("/api/shares") && !url.startsWith("/p/")) return next();
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
        const request = new Request(`http://${req.headers.host ?? "127.0.0.1:5173"}${url}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
        const response = await handle(request, { db, config, assets: { fetch: async () => new Response("Not found", { status: 404 }) } });
        res.statusCode = response.status;
        response.headers.forEach((v, k) => k !== "set-cookie" && res.setHeader(k, v));
        const cookies = response.headers.getSetCookie();
        if (cookies.length) res.setHeader("Set-Cookie", cookies);
        res.end(Buffer.from(await response.arrayBuffer()));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), styleVersion(), localBackup(), localInbox(), accounts()],
  server: { port: 5173, host: "127.0.0.1" },
  // The built app with the hosted site's headers, so its security policy can be tried locally.
  preview: { port: 4173, host: "127.0.0.1", headers: SECURITY_HEADERS },
  build: { target: "es2023", sourcemap: true },
});
