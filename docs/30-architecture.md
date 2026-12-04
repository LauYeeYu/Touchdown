# 30 Architecture

How the parts fit together. Built on the decisions in [12](12-storage-and-sync.md) (user-owned JSON storage) and [22](22-agent-verification.md) (local agent check).

## Components

```
                    ┌──────────────────────────────────────────┐
                    │ Web app (static, runs in the browser)    │
                    │  UI · local store (IndexedDB) · sync     │
                    │  core: model, identity, checks, stats    │
                    └───┬───────────────┬──────────────┬───────┘
                        │               │              │
          user's storage│      lookups  │              │ check request/result files
                        ▼               ▼              ▼
              ┌──────────────┐  ┌───────────────┐  ┌──────────────────────────┐
              │ Google Drive │  │ Lookup service│  │ Companion CLI (user's PC)│
              │ (or other)   │  │ (stateless)   │  │  core + claude / codex   │
              └──────────────┘  └──────┬────────┘  └──────────────────────────┘
                                       ▼
                              external data providers (13)
```

| Component | Runs where | Holds user data? | Status |
|-----------|-----------|------------------|--------|
| Web app | Static files served behind the sign-in; code runs in the browser | Only in the browser and the user's storage | Built |
| Core package | Inside the web app, the share page, the CLI and the server | No | Built |
| Storage package | Inside the web app and the CLI | Moves the user's rows between the local store and the chosen backend | Built (generic, schema-driven; see 12) |
| Companion CLI | User's computer | Reads the log from the user's storage and writes its inbox; `review` writes the log ([34](34-command-line.md)) | Built |
| Lookup service | Cloudflare Worker | No. It would see registrations and flight numbers being looked up, not who asked. | Not scheduled: lookups are made by the CLI (Q-LOOKUP, [40](40-roadmap.md), "Later") |
| Accounts and sharing | The same Worker, with Cloudflare D1 | Every account's name, email and sign-in ([33](33-accounts-and-sign-in.md)); in Standard mode also an encrypted key to the storage, the terms accepted, the links' settings and previews ([32](32-modes-and-sharing.md)). Never the log. | Built |
| Reference data build | Developer machine, by hand (`npm run build-data` and the other `@touchdown/refdata` commands); its output is committed | No | Built |

## Why a lookup service

Not scheduled (Decided): the web app does not look registrations up, since sightings are added mostly on a computer, where the CLI looks them up from the user's computer (`touchdown spot`, `airframes`, `tracks`). The plan, kept for when it is:

The app is static, so it cannot hide API keys, and many data providers block browser requests from other sites (CORS). A small stateless function solves both:
- forwards lookups to providers, adding keys where needed;
- caches results so friends share one cache and the free quotas last longer;
- rate-limits per client;
- stores no user records and keeps no request logs beyond what the platform requires.

Most airframe facts do not need the service: the airframe index from [13](13-reference-data.md) is a set of static JSON shards served with the app. The service is needed for live fallbacks (adsbdb, hexdb), adsb.lol traces, and the optional AeroAPI calls. Its endpoints are listed in [13](13-reference-data.md).

If the user prefers no server at all, the alternative is that each user enters their own provider keys in settings and the browser calls providers directly. That only works for providers that allow browser requests, and track backfill from adsb.lol would likely not work. See Q-LOOKUP.

## Repo layout

```
apps/web/            web app (index.html); its other builds: sign-in pages (signin.html), share page
                     (share.html), aircraft types pages (types.html), render page (render.html), the
                     service worker; the Cloudflare Worker (worker/, wrangler.jsonc)
packages/server/     the server: sign-in, invitations, sessions, the gate (33), Standard mode and share
                     links (32); D1 or SQLite file; Node entry
packages/core/       schema (src/schema, the single source of truth) and its generators, normalisation,
                     identity resolver, validation rules, stats and the pages' figures (src/view),
                     importers/exporters, stamps, geo/time math
packages/storage/    backend interface, sync engine, the json_tables backend, the Google Drive adapter
                     (later: sqlite_file, sqlite_local, postgres, d1)
packages/cli/        companion CLI (./touchdown)
packages/i18n/       the interface's words: message files by language, t(), plural forms (G12)
packages/refdata/    scripts that build the reference JSON (airports, operators, types, names, figures)
prompts/             agent instructions (verifier.md, mapper.md)
docs/
data/private/        personal data, git-ignored
```

One npm workspace (npm ships with Node, so there is no extra package manager to install). The core package has no browser or Node-specific code, so the web app and the CLI share it.

## Technology

Built with these, apart from the rows marked later.

| Concern | Choice | Reason |
|---------|--------|--------|
| Language | TypeScript | Decided. |
| Web framework | React + Vite | Largest ecosystem for tables, maps, charts. Static build. |
| Routing | TanStack Router | Typed, client-only. |
| Schema | Zod-based table definitions in `packages/core/src/schema` | One definition generates TypeScript types, validators, JSON Schemas, and SQL DDL for SQLite / D1 / Postgres. |
| SQLite in the browser (later) | Official SQLite WebAssembly build | Would open and write the SQLite file backend in Chrome (desktop and Android), once that backend is built ([12](12-storage-and-sync.md), "File backend: SQLite file"). |
| Local store | IndexedDB via Dexie | Offline, survives reloads. One record per row, except track points: one record per track ([12](12-storage-and-sync.md), "Local store"). All rows are also held in memory (a personal log is a few MB), so pages compute from the core store directly; IndexedDB is the persistence under it. |
| Time zones | The runtime's time-zone data through `Intl` (`packages/core/src/time`) | Correct local-time and day-offset math without shipping zone data ([21](21-import-export.md), "Time zones and daylight saving"). |
| Interactive map | d3-geo on Natural Earth land (world-atlas), drawn as SVG | Decided by the approved prototype: a quiet world map with arcs and spots, no tiles, no API key, same drawing code as the exports. |
| Export rendering | d3-geo + Natural Earth (public domain) on canvas/SVG | Full control of the output, no tile licensing issues in exported images and videos. |
| Video encoding | WebCodecs in the browser (Chrome, Edge, Firefox, Safari), H.264 else VP9, written as MP4 by the app's own writer (`apps/web/src/lib/mp4.ts`); no MediaRecorder fallback, as a screen recording drops frames when the page is busy. `touchdown render` runs the same page in a headless Chrome for long or 4K videos and writes each frame to a file as it comes ([34](34-command-line.md), "Videos") | No server and no library: the writer is a few hundred lines and records the colour space and an even frame rate. |
| Charts | d3 scales and hand-drawn SVG | The few charts (months, altitude, ranked lists) follow the prototype's mark rules exactly; a chart library would add weight without saving code. |
| CSV | Papa Parse | Handles quoting, encodings, large files. |
| Google auth (Google Drive adapter) | Private mode: Google Identity Services token flow in the browser, scope `drive.file`. Standard mode: the server's authorisation-code flow ([32](32-modes-and-sharing.md), "Connecting storage") | Private needs no server for Google. |
| Offline | Service worker (PWA) | App loads without network; sync resumes later (see "Offline" below). |
| Lookup service (later) | The `/api/*` routes of the same Cloudflare Worker that serves the app; Cache API for caching | Free plan is enough (see Deployment). |
| Hosting | The server in `packages/server` ([33](33-accounts-and-sign-in.md)): a Cloudflare Worker with static assets and D1, or a Node server with a SQLite file on any machine | One codebase, so the site can move hosts. Runs on Cloudflare. |
| Tests | Vitest (every package and the web app); `npm run check-back` checks every page's Back in a headless Chrome ([31](31-ui.md), "Going back") | |
| CLI packaging | Node, run from a clone of the repository with `./touchdown` (README, "Set up"). Not published. | |

## Security and privacy

- Sign-in (U3, Decided, Q-ACCESS): the site signs people in itself ([33](33-accounts-and-sign-in.md)), with email and password or Google, and only people the owner invites get an account. No sign-in service sits in front of it, so it is not tied to one host. Passwords are hashed in the browser and never reach the server.
- The gate (Decided, built in `packages/server`): every request, for a page, a file or `/api/*`, goes through the server first, which checks the session cookie. Without a valid session only the pages [33](33-accounts-and-sign-in.md), "Pages anyone can open", lists answer: the sign-in pages, the privacy policy and the terms, a share link's page `/p/<id>`, which serves one public link's content and nothing else ([32](32-modes-and-sharing.md), "The public page"), and the aircraft types pages, which hold reference data only.
- Inside the gate, each user still connects their own storage (for Google Drive, a Google sign-in with the `drive.file` scope; a local folder needs only the browser's permission). In Standard mode the server makes the connection and keeps an encrypted key ([32](32-modes-and-sharing.md)). The gate decides who may use the app; the storage connection decides whose data is read. Neither gives anyone access to another user's data.
- The app keeps working offline from its cache, installed or not; when the session expires, the next online request sends the user to the sign-in page and removes the offline copy ("Offline" below).
- On the server, per user: the account (email, name, role), how they sign in (a hash of the browser's password key, the Google account id) and their sessions ([33](33-accounts-and-sign-in.md)); in Standard mode also an encrypted key to the storage and their links' settings ([32](32-modes-and-sharing.md)). Connecting storage only grants access to the user's own storage (with Google Drive, only the files Touchdown created).
- Private mode: Google's access token stays in the browser until it expires (an hour), and no refresh token is on any server. Standard mode: one refresh token per user, encrypted, never logged or returned to a browser ([32](32-modes-and-sharing.md)).
- Strict Content Security Policy. No ads. Analytics (Decided by the owner): Cloudflare Web Analytics, which Cloudflare adds to every page: page views with the page's address, referrer, browser, device, country and load times; no cookies, nothing tied to an account. Page addresses can name a registration or a flight's date and airports, and the owner sees totals per address; `PRIVACY.md` says so.
- Private fields (ticket number, booking reference) never leave the user's storage and browser except in exports the user asks for with "include private fields" ([32](32-modes-and-sharing.md), "Private data").
- All imported text is treated as untrusted: escaped in the UI, never used as HTML, formula-guarded on CSV export.
- Dependencies pinned with a lockfile; no install scripts in the CLI.

## Deployment (Cloudflare)

Built: the server (`packages/server`), the Worker that wraps it (`apps/web/worker/`, config in `apps/web/wrangler.jsonc`, D1 bound as `DB`) and the GitHub Actions workflow (`.github/workflows/deploy.yml`). The steps for the person running the site, and its settings and secrets, are in [33](33-accounts-and-sign-in.md), "Hosting".

```
Worker "touchdown" (or the same server on any machine, 33)
     every request       the session is checked first; without one, only the sign-in pages
     /signin, /join/<id>, /reset/<id>, /setup, /auth/*
     /privacy, /terms     the privacy policy and the terms, built from PRIVACY.md and TERMS.md
                          the site's own sign-in, invitations and sessions (33)
     static assets        apps/web build output + reference JSON
                          (single-page-app fallback for unknown paths)
     /api/storage/*       Standard mode: terms, connecting Google Drive, short-lived access (32)
     /api/shares/*        Standard mode: making, changing and stopping links (32)
     /p/<id>              a shared link's page and content, without a session; the only path with
                          user content outside the sign-in
     /share-files/*       the share page's own code and styles, without a session; no user content
     /types, /types/<code>, /types/compare, /types/manufacturers/<manufacturer>,
     /types/families/<family>
                          the aircraft types pages: one page the same for everyone, which opens
                          the app for a signed-in browser (31)
     /types-files/*       their own code, styles and type reference data, and their previews for
                          chat apps, without a session
     /cli/*               the command line's sign-in and Google Drive hand-over pages (33)
     D1                   accounts, sessions, invitations (33); Standard-mode storage keys,
                          link settings and previews (32)
     secrets              setup secret, Google client secret, token encryption key (TOKEN_KEY);
                          set with `wrangler secret put` or the dashboard
```

- One Worker serves both the app and the API, so they share one origin: no CORS setup, one deployment.
- The `workers.dev` and preview addresses are turned off in `wrangler.jsonc`, so the site has one address (built).
- Free plan: every request runs the Worker (the session check, one database read), so pages and files count towards the 100,000 requests a day, with 10 ms of CPU each; a few users stay far below that. Password hashing happens in the browser, which keeps sign-in within the 10 ms ([33](33-accounts-and-sign-in.md)). The paid plan ($5/month) is the fallback if limits are reached; it is accepted (Decided) for share links' photos, each shown photo being one request ([25](25-photos.md), "Share links").
- Deploys (Decided, built): GitHub Actions on every push to `master` runs the tests and the type check, builds the app and deploys with `wrangler` (pinned in `apps/web/package.json`), using a Cloudflare API token kept as a GitHub Actions secret. The deploy step runs only while the repository variable `DEPLOY` is `on`, which the owner sets once the sign-in is built, so the site is never open. Wrangler's telemetry is off in the workflow.
- The Worker's config (`wrangler.jsonc`) names the custom domain and is committed (Decided): the address is not a secret, and the gate protects the site.
- Reference data is rebuilt by hand with the `@touchdown/refdata` commands and committed, so a push deploys it with the app.
- Google OAuth: the site's address (the custom domain) and the dev server's are registered under Google's "Authorized JavaScript origins" setting. Sign-in with Google registers `/auth/google/callback` under "Authorized redirect URIs" ([33](33-accounts-and-sign-in.md)); Standard mode uses the same address, so nothing more is registered.
- Headers (built, `packages/server/src/headers.ts`; `vite preview` serves the build with the same ones):
  - Content Security Policy: everything from the site itself, plus Google's sign-in script and the Drive API, and planespotters.net's API and photos, and Cloudflare Web Analytics (`static.cloudflareinsights.com`, reporting to `cloudflareinsights.com` or the site's own `/cdn-cgi/rum`). No eval (the app tells Zod not to probe for it), but WebAssembly may be compiled (`'wasm-unsafe-eval'`, for the password hash and later SQLite); no inline styles, no frames of the site elsewhere. The theme is applied by a small inline script before first paint, so the policy allows that one script by hash; a test checks the hash against `index.html`. Google's sign-in script adds an inline style for its own sign-in button, which Touchdown does not use; it is blocked.
  - `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, a `Permissions-Policy` turning off the camera, microphone, location and payment, and `X-Robots-Tag: noindex`.
  - `Cross-Origin-Opener-Policy: same-origin-allow-popups`, which Google's sign-in popup needs. No full cross-origin isolation (COEP), because it would break that popup. The SQLite file backend, once built, would therefore use the `opfs-sahpool` storage mode (or an in-memory database), which needs no cross-origin isolation.
- Caching (Decided: the version stamp; built): `index.html` is served with `Cache-Control: no-cache`, so a browser always checks for a new version. Every stylesheet link in it carries `?v=<build date-time>` (UTC, basic ISO 8601, e.g. `20261023T153012Z`), added at build time, so a new deployment reloads the CSS without depending on the browser's cache. Built files also carry a content hash in their names and are served with `Cache-Control: public, max-age=31536000, immutable`. The service worker fetches the app's pages from the network first ("Offline" below).
- Web app manifest (built): `apps/web/public/manifest.webmanifest`, with the app icons (DESIGN.md, "App icon"), so Chrome offers to install the site as an app. `index.html` links it with `crossorigin="use-credentials"`, so the browser sends the session cookie for it; the manifest and the icons stay behind the sign-in like the rest of the app. An iPhone's home screen takes a PNG, not an SVG, and may fetch its icon without the session cookie, so the pages link `/apple-touch-icon.png`, which is served without a session as `/favicon.svg` is for the sign-in pages. No other icon is.
- Offline (Decided, built): a service worker, `/sw.js`, keeps the app's own files in the browser, so the app opens without a network. Source Han Sans's files are left out (some 200 files, 9 MB): a Chinese page loads the few its characters need, the browser's own cache keeps them, and offline the system's Chinese face stands in for any not loaded yet. The log itself is in the browser's database, and sync sends what changed once the network returns ([12](12-storage-and-sync.md), "Offline").
  - Built by `vite.sw.config.ts` after the app (`src/offline/`): the app's built files, without source maps and without the sign-in pages' or the share page's files, kept under a version made from their contents. `/sw.js` is served with `Cache-Control: no-cache` and checked on every visit.
  - Registered only once the app has opened signed in and online, with the log read: after a new deployment the worker fetches the app's files again, which on a slow connection held up the opening. Every file has come through the gate: the install fetches three at a time, the built files, whose names carry a hash of their contents, from the browser's own cache where the page has just put them, and the others from the server again. A file that does not come back whole (signed out meanwhile, a redirect to the sign-in page) stops the install, and the worker before it stays. A new version takes over as soon as its files are in, and the old cache is removed, so a page opened offline is never older than one opened online.
  - An app page is fetched from the network first, so online the gate decides as before. Only when the network cannot be reached is the cached page used. The sign-in pages, `/auth/`, `/api/`, share links (`/p/`, `/share-files/`), the types pages' own files (`/types-files/`), the privacy policy and terms, and `/cli/` are never served from the cache. The types pages themselves are app pages here: offline, a member's browser opens them in the app.
  - Offline, the app opens the log of the account last signed in on this browser ([33](33-accounts-and-sign-in.md)); with none, it says to connect and sign in.
  - Signing out, or a session the server no longer knows (expired, or ended from another device), removes the worker, its cache and the remembered account, so the log no longer opens here without signing in.
- Logs: Worker logs are off (`observability` disabled), because page addresses reveal which aircraft a user is interested in. When `/api/*` needs logs, they stay minimal (no request bodies, no client identifiers).
- Cloudflare D1 holds the Standard-mode tables ([32](32-modes-and-sharing.md)). D1 as a storage backend (later, Q-SERVER-DB) can live in the same account.
- Not on Cloudflare: the log (each user's storage) and the companion CLI (each user's computer). In Standard mode Cloudflare holds an encrypted key to the storage and the links' settings ([32](32-modes-and-sharing.md)).

## Multi-user

Each friend uses the same hosted web app and their own storage. On the server each has an account ([33](33-accounts-and-sign-in.md)), and in Standard mode an encrypted key to their storage and their links' settings ([32](32-modes-and-sharing.md)); the log itself stays in the user's storage. Users see each other's data only through links shared with them. The other shared parts are the app and the reference data.

## Cost

| Item | Cost |
|------|------|
| Hosting (Worker, static assets) | Free tier |
| Accounts, sessions, Standard-mode keys and links (Cloudflare D1) | Free tier |
| Google Cloud project for OAuth | Free (non-sensitive scope, no verification) |
| Domain | Optional, about $10/year |
| Paid data providers | None in the app. Users who have an FR24 subscription can download tracks manually (see 13). |
| Agent checks | Each user's own Claude or ChatGPT subscription |
