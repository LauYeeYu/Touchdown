// Syncing the log through the user's storage in Private and Standard mode (docs/12, "Sync algorithm"), a local folder
// or Google Drive: when the app opens, a few seconds after an edit, when the tab comes back into view or the network
// returns, and every few minutes. Only the tab that writes the browser's copy syncs (tabs.ts); the others show its
// sync and ask it to sync (TabSync).

import { FILE_TABLES, SCHEMA_VERSION, settleOlder, todayIn, ulid, type Store } from "@touchdown/core";
import { t } from "@touchdown/i18n";
import { GoogleDrive, JsonTablesBackend, listDailyCopies, makeDailyCopy, SchemaTooNewError, SignInNeeded, StorageFull, SyncEngine, tablePath, type Backend, type FileAdapter, type FileInfo, type QueuedRow, type SpaceUsed, type SyncState, type SyncStateStore } from "@touchdown/storage";
import { placeName, type StorageKind, type SyncedConnection } from "./connection.ts";
import { db } from "./db.ts";
import { folderAllowed, LocalFolder } from "./folder.ts";
import { GoogleSignIn, loadGoogle, SignInCancelled } from "./google.ts";
import { clickRenewal } from "./renewal.ts";
import { ServerDriveAuth, standard } from "./standard.ts";
import type { TabMessage } from "./tabs.ts";

export interface SyncInfo {
  /**
   * "permission": sync waits for the user's click, to use the folder again or to sign in to Google again (a
   * token lasts an hour). "update": a newer version of the app has changed the log; sync waits for a reload.
   * "offline": the storage is reached over the network, and the network cannot be reached. Edits wait in this
   * browser and are sent when it returns. "full": the storage refused a write for lack of space (docs/25-photos.md,
   * "Full storage"). Edits wait in this browser, and sync tries again on Try again, every few minutes and when the
   * tab comes back into view, not after each edit.
   */
  state: "permission" | "syncing" | "synced" | "failed" | "update" | "offline" | "full";
  mode: SyncedConnection["mode"];
  adapter: StorageKind;
  /** Where the log syncs to, as the user knows it. */
  place: string;
  /** When the last sync finished, in milliseconds. */
  lastAt: number | null;
  /** Rows changed here that the storage has not shown back yet. */
  waiting: number;
  /** Files in the storage that could not be read. */
  problems: string[];
  error: string | null;
  /** This browser's copy has every table from the storage (the first download got that far). */
  tables: boolean;
  /** Tracks being read now, while some are left. */
  tracks: { done: number; total: number } | null;
  /** Bytes the storage has left, read once when sync starts, where it can say (Google Drive); null otherwise. */
  free: number | null;
}

/** What the app uses of sync: in the tab that syncs, SyncController; in the others, TabSync. */
export interface SyncHandle {
  readonly info: SyncInfo;
  readonly connection: SyncedConnection;
  /** Resolves once a sync has finished, so the storage's rows are here. */
  readonly synced: Promise<void>;
  subscribe(fn: () => void): () => void;
  /** Start; resolves once this browser's copy has the storage's tables, or sync cannot go on without the user. */
  start(): Promise<void>;
  /** Ask for the folder permission, or sign in to Google, again. Browsers only allow this inside a click. */
  allow(): Promise<void>;
  /** Sync now. */
  run(): Promise<void>;
  /** The storage's inbox, while it may be used; null otherwise. */
  inbox(): StorageInbox | null;
  /** The daily copies of the log in the storage, while it may be used; null otherwise. */
  copies(): StorageCopies | null;
  /** The photos' files in the storage (docs/25, "Storage"), while it may be used; null otherwise. */
  photos(): StoragePhotos | null;
  /** The space the log takes in the storage (docs/12, "Space used"); null while it may not be used, or where it cannot say. */
  spaceUsed(): Promise<SpaceUsed | null>;
  stop(): void;
}

const AFTER_EDIT_MS = 3000;
const CONFIRM_MS = 1500;
const EVERY_MS = 5 * 60_000;
/** Set once every table file has been compared with this browser's copy since edits were saved with their queue. */
export const SYNC_CHECKED = "syncCheckedAll";
/** The day this browser last saw to the daily copy of the log (docs/12, "Daily copies"). */
const DAILY_COPY = "dailyCopy";

/** The daily copies of the log in the user's storage (docs/12, "Daily copies"), to download or restore. */
export interface StorageCopies {
  /** Newest first. */
  list(): Promise<{ name: string; day: string }[]>;
  read(name: string): Promise<Uint8Array | null>;
}

const copiesOf = (b: Backend): StorageCopies => ({ list: () => listDailyCopies(b), read: (name) => b.readFile("backups", name) });

/** The storage's photos/ directory: files named by their content, so a name never changes what it holds. */
export interface StoragePhotos {
  /** The names of the files in photos/: each photo's export and its two copies. */
  list(): Promise<string[]>;
  /** The files in photos/, with when each was written and its size, where the storage says. */
  files(): Promise<FileInfo[]>;
  read(name: string): Promise<Uint8Array | null>;
  write(name: string, data: Uint8Array): Promise<void>;
  remove(name: string): Promise<void>;
}

const photosOf = (b: Backend): StoragePhotos => ({
  list: async () => (await b.listFiles("photos")).map((f) => f.name),
  files: () => b.listFiles("photos"),
  read: (name) => b.readFile("photos", name),
  write: async (name, data) => void (await b.writeFile("photos", name, data)),
  remove: (name) => b.removeFile("photos", name),
});

/** The inbox in the user's storage (docs/21): files from `touchdown spot` and `touchdown add` waiting for review. */
export interface StorageInbox {
  list(): Promise<string[]>;
  read(name: string): Promise<Uint8Array | null>;
  /** An imported file is kept with its import (attachments/imports/<batchId>/) and leaves the inbox. */
  imported(name: string, batchId: string, data: Uint8Array): Promise<void>;
  remove(name: string): Promise<void>;
  /** Write a file again: a photos file keeps only the photos still to place (docs/25, "The review"). */
  write(name: string, data: Uint8Array): Promise<void>;
}

/** What a tab tells the storage's renewal of access, and hears from it (`Storage.renew`). */
interface RenewHooks {
  /** The network can be reached. */
  online(): boolean;
  renewed(): void;
  failed(e: unknown): void;
}

/** The storage's files, and whether this browser may use them now; with `ask`, inside a click, it may ask. */
interface Storage {
  files: FileAdapter;
  ready(ask: boolean): Promise<boolean>;
  /** Keep the access renewed where the storage needs it (Private's Google Drive, renewal.ts); returns its stop. */
  renew(hooks: RenewHooks): () => void;
}

/** How often a tab reads the saved token again, as another tab may have renewed it. */
const TOKEN_READ_MS = 30_000;

function storageFor(c: SyncedConnection): Storage {
  const nothing = () => () => {};
  if (c.mode === "standard") {
    // The server keeps the key; when it has none that works, connecting again goes through Google's page.
    const auth = new ServerDriveAuth();
    return {
      files: new GoogleDrive(auth),
      ready: async (ask) => {
        if (await auth.ready()) return true;
        if (ask) location.assign(standard.connectUrl(location.pathname));
        return false;
      },
      renew: nothing,
    };
  }
  if (c.adapter === "localfs") return { files: new LocalFolder(c.folder), ready: (ask) => folderAllowed(c.folder, ask), renew: nothing };
  const google = new GoogleSignIn(c.account);
  // Ready before the user clicks, so Google's window opens at once.
  void loadGoogle().catch(() => undefined);
  return {
    files: new GoogleDrive(google),
    ready: async (ask) => (await google.ready()) || (ask && !!(await google.signIn())),
    renew: (hooks) => {
      // A click decides by the saved token, so none is asked for before it has been read once.
      let known = false;
      const read = () =>
        void google
          .refresh()
          .then(() => (known = true))
          .catch(() => undefined);
      read();
      const every = setInterval(read, TOKEN_READ_MS);
      const renewal = clickRenewal(c, document, {
        expiresAt: () => google.expiresAt(),
        online: hooks.online,
        canAsk: () => known && !!window.google,
        renew: () => google.signIn(),
        renewed: hooks.renewed,
        failed: hooks.failed,
      });
      return () => {
        clearInterval(every);
        renewal?.stop();
      };
    },
  };
}

/** Sync cannot go on by itself: it waits for the user, a reload or the network. */
const waitsForSomething = (state: SyncInfo["state"]) => state === "permission" || state === "failed" || state === "update" || state === "offline" || state === "full";

/** Whether a saved position covers every table: the first download had its tables in. */
export function hasTables(state: SyncState | null): boolean {
  return !!state && FILE_TABLES.every((t) => state.cursor[tablePath(t)] !== undefined);
}

export async function savedSyncState(): Promise<SyncState | null> {
  return ((await db.meta.get("sync"))?.value as SyncState | undefined) ?? null;
}

/** Sync's state, saved by the app with the rows it covers, in one transaction (app.ts). */
class StoredSyncState implements SyncStateStore {
  constructor(private readonly persist: (state: SyncState) => Promise<void>) {}
  load() {
    return savedSyncState();
  }
  save(state: SyncState) {
    return this.persist(state);
  }
}

function inboxOf(b: JsonTablesBackend): StorageInbox {
  return {
    list: async () => (await b.listFiles("inbox")).map((f) => f.name).filter((n) => n.endsWith(".json")),
    read: (name) => b.readFile("inbox", name),
    imported: async (name, batchId, data) => {
      await b.writeFile("attachments", `imports/${batchId}/${name}`, data);
      await b.removeFile("inbox", name);
    },
    remove: (name) => b.removeFile("inbox", name),
    write: (name, data) => b.writeFile("inbox", name, data),
  };
}

/** What the tab that syncs needs from the app around it. */
export interface SyncHooks {
  /** Save sync's state, with the rows it covers. */
  persist(state: SyncState): Promise<void>;
  /** Once the engine notes edits: hand it the edits it did not see being made (the outbox). */
  started(): Promise<void>;
}

/** Tell listeners; one that throws (a page failing to render) stops neither the others nor the write that told them. */
function tell(listeners: Set<() => void>) {
  for (const l of listeners) {
    try {
      l();
    } catch (e) {
      console.error(e);
    }
  }
}

/** Google Drive, directly or through Touchdown's server, is reached over the network. A local folder is not. */
const overNetwork = (c: SyncedConnection) => c.mode === "standard" || c.adapter === "gdrive";

/** A request that reached no server: no network, or none that answers. Browsers word it differently. */
const unreachable = (e: unknown) => e instanceof TypeError && /fetch|network|load failed/i.test(e.message);

/**
 * Development only: a log at an older schema version is brought up to date only when the developer says so. The site,
 * still at the older version until its next deploy, stops syncing a log brought up to date. A "no" holds until the
 * page reloads, and sync stops with the reason meanwhile.
 */
let upgradeHeld = false;
function askUpgrade(stored: number, place: string): boolean {
  if (!upgradeHeld) upgradeHeld = !window.confirm(t("data.sync.devUpgrade", { place, stored, version: SCHEMA_VERSION }));
  return !upgradeHeld;
}

/** A promise and its resolve, for a moment awaited from several places. */
function moment() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

export class SyncController implements SyncHandle {
  info: SyncInfo;
  private engine: SyncEngine | null = null;
  private backend: JsonTablesBackend | null = null;
  private listeners = new Set<() => void>();
  private cleanups: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private beginning = false;
  /** The day a daily copy was last seen to, in this tab. */
  private copyDay: string | null = null;
  private readonly storage: Storage;
  private readonly isSynced = moment();
  private readonly tablesIn = moment();
  readonly synced = this.isSynced.promise;

  constructor(
    private readonly store: Store,
    readonly connection: SyncedConnection,
    private readonly hooks: SyncHooks,
  ) {
    this.storage = storageFor(connection);
    this.info = { state: "syncing", mode: connection.mode, adapter: connection.adapter, place: placeName(connection), lastAt: null, waiting: 0, problems: [], error: null, tables: false, tracks: null, free: null };
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** The engine notes this tab's edits: they need not go through the outbox. */
  get noting(): boolean {
    return !!this.engine && !this.stopped;
  }

  /** Queue edits the engine did not see being made; resolves once the queue is saved. */
  async enqueue(rows: QueuedRow[], tracks: string[]): Promise<void> {
    await this.engine?.enqueue(rows, tracks);
  }

  private set(patch: Partial<SyncInfo>) {
    this.info = { ...this.info, ...patch };
    // The first download stops waiting for the tables when sync cannot go on by itself.
    if (this.info.tables || waitsForSomething(this.info.state)) this.tablesIn.resolve();
    tell(this.listeners);
  }

  /** Start syncing; resolves once the tables are in, or sync waits for the user. Without the folder permission or a Google token, wait for `allow`. */
  async start(): Promise<void> {
    this.set({ tables: hasTables(await savedSyncState()) });
    this.listen();
    // Opened offline: sync starts when the network returns ("online", in listen).
    if (this.offline()) {
      this.set({ state: "offline" });
      return;
    }
    // In Standard the first sync asks the server for access itself, so its reason shows when there is none.
    try {
      if (this.connection.mode !== "standard" && !(await this.storage.ready(false))) {
        this.set({ state: "permission" });
        return;
      }
    } catch (e) {
      this.failed(e);
      return;
    }
    void this.begin();
    await this.tablesIn.promise;
  }

  /** Sync a few seconds after an edit, when the tab comes back into view or the network returns, and every few minutes. */
  private listen() {
    const unsubscribe = this.store.subscribe((changes) => {
      if (changes.some((c) => !c.origin)) this.later(AFTER_EDIT_MS);
    });
    const onShow = () => document.visibilityState === "visible" && void this.run();
    const onOnline = () => void this.run();
    const onOffline = () => this.offline() && this.set({ state: "offline", waiting: this.engine?.waiting ?? 0, tracks: null });
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    const every = setInterval(() => void this.run(), EVERY_MS);
    // Private's Google Drive: the user's next click renews the hour's access once it is nearly over (renewal.ts).
    const stopRenewal = this.storage.renew({
      online: () => !this.offline() && this.info.state !== "offline",
      renewed: () => {
        if (this.info.state !== "permission") return;
        this.set({ error: null });
        void this.run();
      },
      // Once sync waits for the user, the "Sign in" bar says why; before that, the bar comes when the hour is over.
      failed: (e) => this.info.state === "permission" && !(e instanceof SignInCancelled) && this.set({ error: (e as Error).message }),
    });
    this.cleanups.push(
      stopRenewal,
      unsubscribe,
      () => document.removeEventListener("visibilitychange", onShow),
      () => window.removeEventListener("online", onOnline),
      () => window.removeEventListener("offline", onOffline),
      () => clearInterval(every),
    );
  }

  async allow(): Promise<void> {
    try {
      if (!(await this.storage.ready(true))) return;
    } catch (e) {
      if (!(e instanceof SignInCancelled)) this.set({ error: (e as Error).message });
      return;
    }
    this.set({ error: null });
    await this.run();
  }

  /** The storage needs the network, and the browser says there is none. */
  private offline(): boolean {
    return overNetwork(this.connection) && navigator.onLine === false;
  }

  private failed(e: unknown) {
    // In Standard the server says why its key does not work; in Private the bar's own words say it.
    const waiting = this.engine?.waiting ?? 0;
    if (overNetwork(this.connection) && (this.offline() || unreachable(e))) this.set({ state: "offline", error: null, waiting, tracks: null });
    else if (e instanceof SignInNeeded) this.set({ state: "permission", error: this.connection.mode === "standard" ? e.message : null, waiting, tracks: null });
    else if (e instanceof SchemaTooNewError) this.set({ state: "update", error: null, waiting, tracks: null });
    else if (e instanceof StorageFull) this.set({ state: "full", error: null, waiting, tracks: null });
    else this.set({ state: "failed", error: (e as Error).message, waiting, tracks: null });
  }

  /** Open the storage and start the engine, then sync. Tried again by `run` until it works. */
  private async begin() {
    if (this.engine || this.stopped || this.beginning) return;
    this.beginning = true;
    try {
      this.set({ state: "syncing" });
      const backend = new JsonTablesBackend(this.storage.files, this.store.deviceId);
      await backend.open(import.meta.env.DEV ? { upgrade: (stored) => askUpgrade(stored, this.info.place) } : {});
      const engine = new SyncEngine(this.store, backend, new StoredSyncState(this.hooks.persist));
      await engine.start();
      if (this.stopped) {
        engine.stop();
        return;
      }
      this.engine = engine;
      this.backend = backend;
      void this.readSpace();
      await this.hooks.started();
    } catch (e) {
      this.failed(e);
      return;
    } finally {
      this.beginning = false;
    }
    // Once, every table file is compared with this copy, so an edit saved before edits and their queue were saved
    // together is still found and sent. After that, only files that changed are read.
    await this.run(!(await db.meta.get(SYNC_CHECKED)));
  }

  private later(ms: number) {
    this.set({ waiting: this.engine?.waiting ?? 0 });
    // A full storage is tried again on Try again, every few minutes and when the tab comes back, not after each edit.
    if (this.info.state === "full") return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, ms);
  }

  /** Sync now. `full` reads every table file again. Before the storage has opened (it failed, or waited for the user), it tries that again. */
  async run(full = false): Promise<void> {
    if (this.stopped) return;
    // Nothing to try without the network: edits stay queued, and "online" runs this again.
    if (this.offline()) {
      this.set({ state: "offline", waiting: this.engine?.waiting ?? 0, tracks: null });
      return;
    }
    // Without a token, wait for the user to sign in; edits stay queued meanwhile. Asking Touchdown's server for one
    // can fail like any request (no network), and says so as a sync would.
    if (this.info.state === "permission") {
      let ready = false;
      try {
        ready = await this.storage.ready(false);
      } catch (e) {
        this.failed(e);
        return;
      }
      if (!ready) {
        this.set({ waiting: this.engine?.waiting ?? 0 });
        return;
      }
    }
    if (!this.engine) return this.begin();
    this.set({ state: "syncing" });
    try {
      const report = await this.engine.sync({
        full,
        settle: () => settleOlder(this.store),
        tablesIn: () => this.set({ tables: true }),
        progress: (p) => this.set({ tracks: p.tracksDone < p.tracksTotal ? { done: p.tracksDone, total: p.tracksTotal } : null }),
      });
      if (full) await db.meta.put({ key: SYNC_CHECKED, value: true });
      const waiting = this.engine.waiting;
      // Rows just written stay queued until the storage shows them back: look again shortly.
      if (report.sent > 0 && waiting > 0) {
        this.set({ waiting, problems: report.problems, tracks: null });
        this.later(CONFIRM_MS);
        return;
      }
      this.set({ state: "synced", lastAt: Date.now(), waiting, problems: report.problems, error: null, tracks: null });
      this.isSynced.resolve();
      void this.dailyCopy();
    } catch (e) {
      this.failed(e);
    }
  }

  /** How much space the storage has left, for the warning before it is full (docs/25-photos.md, "Full storage"). */
  private async readSpace() {
    try {
      this.set({ free: (await this.storage.files.freeSpace?.()) ?? null });
    } catch (e) {
      // Only for a warning: without an answer there is none.
      console.warn("The storage's free space was not read:", e);
    }
  }

  /**
   * After the day's first sync, today's copy of the log in the storage, and the old ones thinned out (docs/12, "Daily
   * copies"). Made from this copy just synced, so it holds the log as it was before the day's edits here. Left for a
   * later sync while some recorded track's positions are not here yet, so a copy is never short of them.
   */
  private async dailyCopy() {
    const today = todayIn();
    const backend = this.backend;
    if (!backend || this.copyDay === today) return;
    this.copyDay = today;
    try {
      if ((await db.meta.get(DAILY_COPY))?.value === today) return;
      const here = new Set(this.store.all("track_points").map((p) => p.trackId));
      if (this.store.all("tracks").some((t) => !here.has(t.id))) {
        this.copyDay = null;
        return;
      }
      await makeDailyCopy(backend, this.store, today);
      await db.meta.put({ key: DAILY_COPY, value: today });
    } catch (e) {
      // Tried again at the next sync.
      this.copyDay = null;
      console.warn("The daily copy of the log was not made:", e);
    }
  }

  inbox(): StorageInbox | null {
    const b = this.backend;
    // Without access, or without the network, the inbox cannot be read: the page shows nothing waiting until it can.
    if (!b || this.stopped || this.info.state === "permission" || this.info.state === "offline") return null;
    return inboxOf(b);
  }

  copies(): StorageCopies | null {
    const b = this.backend;
    if (!b || this.stopped || this.info.state === "permission" || this.info.state === "offline") return null;
    return copiesOf(b);
  }

  photos(): StoragePhotos | null {
    const b = this.backend;
    if (!b || this.stopped || this.info.state === "permission" || this.info.state === "offline") return null;
    return photosOf(b);
  }

  async spaceUsed(): Promise<SpaceUsed | null> {
    const b = this.backend;
    if (!b || this.stopped || this.info.state === "permission" || this.info.state === "offline") return null;
    return b.spaceUsed();
  }

  stop() {
    this.stopped = true;
    for (const c of this.cleanups) c();
    this.cleanups = [];
    if (this.timer) clearTimeout(this.timer);
    this.engine?.stop();
    this.engine = null;
    this.tablesIn.resolve();
  }
}

/**
 * How long a tab opening on a copy without the tables waits for the writing tab to say they are in, before it shows
 * what it has (and says the log is still being read).
 */
const TABLES_WAIT_MS = 15_000;

/**
 * Sync as another tab sees it: the writing tab's state, heard on the channel, and requests to it. The storage's
 * inbox is read from here directly.
 */
export class TabSync implements SyncHandle {
  info: SyncInfo;
  private listeners = new Set<() => void>();
  private readonly storage: Storage;
  private backend: JsonTablesBackend | null = null;
  private readonly runs = new Map<string, () => void>();
  private readonly isSynced = moment();
  private readonly tablesIn = moment();
  private stopped = false;
  readonly synced = this.isSynced.promise;

  constructor(
    readonly connection: SyncedConnection,
    /** Whether the copy had the tables when this tab read it, from the saved position (not from the writing tab). */
    tables: boolean,
    private readonly post: (m: TabMessage) => void,
    /** Saves this tab's edits to the outbox, so the writing tab has them before it syncs. */
    private readonly flush: () => Promise<void>,
  ) {
    this.storage = storageFor(connection);
    this.info = { state: "syncing", mode: connection.mode, adapter: connection.adapter, place: placeName(connection), lastAt: null, waiting: 0, problems: [], error: null, tables, tracks: null, free: null };
    // Coming back into view syncs, as it does in the writing tab.
    const onShow = () => document.visibilityState === "visible" && this.post({ type: "run", id: "" });
    document.addEventListener("visibilitychange", onShow);
    // A click here renews the access as in the writing tab, which then uses it (renewal.ts).
    const stopRenewal = this.storage.renew({
      online: () => navigator.onLine !== false && this.info.state !== "offline",
      renewed: () => this.info.state === "permission" && this.post({ type: "allow" }),
      failed: (e) => this.info.state === "permission" && !(e instanceof SignInCancelled) && this.heard({ ...this.info, error: (e as Error).message }),
    });
    this.cleanup = () => {
      document.removeEventListener("visibilitychange", onShow);
      stopRenewal();
    };
  }

  private readonly cleanup: () => void;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** The writing tab's sync, as it last said. */
  heard(info: SyncInfo | null) {
    if (!info || this.stopped) return;
    this.info = info;
    if (info.state === "synced") this.isSynced.resolve();
    if (info.tables || waitsForSomething(info.state)) this.tablesIn.resolve();
    tell(this.listeners);
  }

  ran(id: string) {
    this.runs.get(id)?.();
    this.runs.delete(id);
  }

  /** Resolves at once when the copy has the tables; otherwise once the writing tab has read them, or cannot. */
  start(): Promise<void> {
    this.post({ type: "hello" });
    if (this.info.tables) this.tablesIn.resolve();
    else setTimeout(() => this.tablesIn.resolve(), TABLES_WAIT_MS);
    return this.tablesIn.promise;
  }

  async allow(): Promise<void> {
    try {
      if (!(await this.storage.ready(true))) return;
    } catch (e) {
      if (!(e instanceof SignInCancelled)) this.heard({ ...this.info, error: (e as Error).message });
      return;
    }
    this.post({ type: "allow" });
  }

  async run(): Promise<void> {
    await this.flush();
    const id = ulid();
    const done = new Promise<void>((resolve) => this.runs.set(id, resolve));
    this.post({ type: "run", id });
    await done;
  }

  inbox(): StorageInbox | null {
    if (this.stopped || this.info.state === "permission" || this.info.state === "offline") return null;
    this.backend ??= new JsonTablesBackend(this.storage.files, "tab");
    return inboxOf(this.backend);
  }

  copies(): StorageCopies | null {
    if (this.stopped || this.info.state === "permission" || this.info.state === "offline") return null;
    this.backend ??= new JsonTablesBackend(this.storage.files, "tab");
    return copiesOf(this.backend);
  }

  photos(): StoragePhotos | null {
    if (this.stopped || this.info.state === "permission" || this.info.state === "offline") return null;
    this.backend ??= new JsonTablesBackend(this.storage.files, "tab");
    return photosOf(this.backend);
  }

  async spaceUsed(): Promise<SpaceUsed | null> {
    if (this.stopped || this.info.state === "permission" || this.info.state === "offline") return null;
    this.backend ??= new JsonTablesBackend(this.storage.files, "tab");
    return this.backend.spaceUsed();
  }

  /** This tab now writes the copy, or the page goes: requests still waiting end. */
  stop() {
    this.stopped = true;
    this.cleanup();
    for (const done of this.runs.values()) done();
    this.runs.clear();
    this.tablesIn.resolve();
  }
}
