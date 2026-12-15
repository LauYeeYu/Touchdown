// Settings (docs/31-ui.md): account and, for the owner, people (docs/33), display, sync mode (docs/32), data
// (backup, restore, CSV, delete), family overrides, sources. The agent check's settings belong to the CLI on each computer (docs/22).

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { backupZip, bytesReader, readBackupFrom, REMOVED_KEPT_DAYS, tableCsv, tableRows, todayIn, toUtcIso, UNUSED_AFTER_DAYS, writeBackup, writeXlsx, zipEntryData, type Settings, type UnusedPhoto, type XlsxCell, type ZipReader } from "@touchdown/core";
import { byteSize, dateOnly, myFr24Flights, spacePartName, spaceParts } from "@touchdown/core/view";
import { dateStyles, LOCALES, sentenceGap, t, type DateStyle, type MessageKey } from "@touchdown/i18n";
import type { AppData } from "../data/app.ts";
import { useApp } from "../data/context.tsx";
import { chooseStorage, placeName, type StorageKind } from "../data/connection.ts";
import { account } from "../data/account.ts";
import { canUseFolders } from "../data/folder.ts";
import { loadGoogle, SignInCancelled } from "../data/google.ts";
import { familyName, momentDay, momentLabel } from "../lib/format.ts";
import { tx } from "../lib/i18n.tsx";
import { Icon } from "../lib/icons.tsx";
import { Field, Segmented, TextInput } from "../components/form.tsx";
import { LocalWarning, ModeChoice, STORAGE_BUTTON, STORAGE_NOTE, StorageChoice, useSyncInfo, type Mode } from "../components/ModeChoice.tsx";
import { toast } from "../components/overlay.tsx";
import { Select } from "../components/Select.tsx";
import { MyFr24Dialog } from "../components/MyFr24Dialog.tsx";
import { CopiesDialog } from "../components/CopiesDialog.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { findUnusedPhotos, removeUnusedPhotos, type UnusedLook } from "../data/unusedPhotos.ts";
import type { StorageCopies } from "../data/sync.ts";
import type { SpaceUsed } from "@touchdown/storage";
import { AccountSection } from "../components/AccountSettings.tsx";
import { clause, tracksToComeText } from "../components/Shell.tsx";
import { download } from "../lib/download.ts";
import { forgetPhotos, putBackPhoto } from "../lib/photos.ts";
import { connectStandard, foldersOnlyHere, standardUnavailable, takeStandardError } from "./FirstRun.tsx";
import { standard, type StandardStatus } from "../data/standard.ts";
import { StandardTerms } from "../components/StandardTerms.tsx";
import { useShares } from "../data/shares.ts";
import { saveAsGoogleSheet, type MadeSheet } from "../data/sheets.ts";

/** Where the log lives (docs/32): the mode, changing it, and how sync is going in Private and Standard mode. */
function WhereTheLogLives({ app }: { app: AppData }) {
  const c = app.connection;
  const current: Mode = c?.mode ?? "local";
  const [chosen, setChosen] = useState<Mode>(current);
  const [storage, setStorage] = useState<StorageKind>(c?.mode === "private" && c.adapter === "gdrive" && canUseFolders() ? "localfs" : "gdrive");
  // In Private: choosing other storage.
  const [moving, setMoving] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [std, setStd] = useState<StandardStatus | null>(null);
  const [termsProblem, setTermsProblem] = useState<string | null>(null);
  const [termsOpen, setTermsOpen] = useState(false);
  const sync = useSyncInfo(app);
  const notHere = sync ? app.tracksNotHere() : 0;
  const conflicts = app.conflicts().length;
  const place = c && c.mode !== "local" ? placeName(c) : null;
  const choosing = chosen === "private" && (current !== "private" || moving);
  const space = useSpaceUsed(app, sync?.state === "synced");

  useEffect(() => {
    const back = takeStandardError();
    if (back) toast(back);
    void standard.status().then(setStd, () => setStd(null));
  }, []);

  useEffect(() => {
    if (choosing && storage === "gdrive") void loadGoogle().catch(() => undefined);
  }, [choosing, storage]);

  /** Leaving Standard: the key is revoked and deleted first (docs/32, "Changing mode"). */
  const leaveStandard = async (): Promise<boolean> => {
    if (current !== "standard") return true;
    if (!window.confirm(t("settings.leaveStandard.confirm"))) return false;
    try {
      await standard.disconnect();
      return true;
    } catch (e) {
      toast(t("settings.leaveStandard.failed", { problem: (e as Error).message }));
      return false;
    }
  };

  const toPrivate = async () => {
    if (!(await leaveStandard())) return;
    let picked;
    try {
      picked = await chooseStorage(storage);
    } catch (e) {
      toast(t("settings.connect.failed", { storage, problem: (e as Error).message }));
      return;
    }
    if (!picked) return;
    const { connection } = picked;
    const hasLog = app.store.count("flights") + app.store.count("sightings") > 0;
    if (hasLog && picked.holdsLog && !window.confirm(t("settings.connect.merge", { place: placeName(connection) }))) return;
    setBusy(true);
    await app.connect(connection);
    setBusy(false);
    setMoving(false);
    const info = app.getSyncInfo();
    toast(info?.state === "failed" ? t("settings.connect.syncFailed", { place: placeName(connection) }) : t("settings.connect.done", { left: place && place !== placeName(connection) ? "yes" : "no", place: placeName(connection), old: place ?? "" }));
  };

  const toLocal = async () => {
    if (!(await leaveStandard())) return;
    const was = place;
    await app.connect({ mode: "local", since: toUtcIso(Date.now()) });
    setUnderstood(false);
    toast(t("settings.local.done", { left: was ? "yes" : "no", place: was ?? "" }));
  };

  const cancel = () => {
    setChosen(current);
    setMoving(false);
  };

  return (
    <>
      <h2 className="form-section">{t("settings.syncMode")}</h2>
      <ModeChoice
        value={chosen}
        onChange={(m) => {
          setChosen(m);
          // Choosing Standard opens its terms; nothing changes until they are accepted.
          if (m === "standard" && current !== "standard") setTermsOpen(true);
        }}
        unavailable={std?.available || current === "standard" ? {} : { standard: standardUnavailable() }}
        details={
          chosen === current && current === "standard"
            ? {
                standard: (
                  <>
                    <SharedLinksLine />
                    {std && <StandardLines std={std} onAccepted={() => void standard.status().then(setStd, () => undefined)} />}
                  </>
                ),
              }
            : undefined
        }
      />
      {std && (
        <StandardTerms
          open={termsOpen && chosen === "standard" && current !== "standard"}
          busy={busy}
          problem={termsProblem}
          onAccept={() => {
            setBusy(true);
            void connectStandard(std, "/settings").then((p) => {
              if (p) {
                setTermsProblem(p);
                setBusy(false);
              }
            });
          }}
          onDecline={() => {
            setTermsOpen(false);
            setTermsProblem(null);
            cancel();
          }}
        />
      )}
      {choosing && (
        <>
          <h3 className="form-subsection">{t("settings.storage.title")}</h3>
          <StorageChoice value={storage} onChange={setStorage} unavailable={canUseFolders() ? {} : { localfs: foldersOnlyHere() }} />
          <p className="form-sub">{STORAGE_NOTE[storage]}</p>
          <div className="button-row">
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void toPrivate()}>
              {busy ? t("settings.syncing") : STORAGE_BUTTON[storage]}
            </button>
            <button type="button" className="btn btn--ghost" onClick={cancel}>
              {t("common.cancel")}
            </button>
          </div>
        </>
      )}
      {chosen !== current && chosen === "local" && (
        <>
          <LocalWarning understood={understood} onChange={setUnderstood} />
          <div className="button-row">
            <button type="button" className="btn btn--primary" disabled={!understood} onClick={() => void toLocal().then(() => setChosen("local"))}>
              {t("settings.local.keep")}
            </button>
            <button type="button" className="btn btn--ghost" onClick={cancel}>
              {t("common.cancel")}
            </button>
          </div>
        </>
      )}
      {chosen === current && current === "local" && <LocalWarning />}
      {chosen === current && !moving && sync && (
        <>
          {sync.state === "permission" && (
            <p className="status-line">
              <Icon name={sync.adapter === "gdrive" ? "cloud" : "folder"} />
              <span>
                {tx(
                  "settings.sync.permission",
                  { how: sync.mode === "standard" ? "standard" : sync.adapter === "gdrive" ? "gdrive" : "folder", place: sync.place },
                  {
                    allow: (text) => (
                      <button type="button" className="link-btn" onClick={() => void app.sync?.allow()}>
                        {text}
                      </button>
                    ),
                  },
                )}
              </span>
            </p>
          )}
          {sync.state === "permission" && sync.error && (
            <p className="status-line status-line--error">
              <Icon name="circle-x" />
              <span>{sync.error}</span>
            </p>
          )}
          {sync.state === "syncing" && (
            <p className="status-line">
              <Icon name="refresh-cw" />
              <span>
                {t("settings.sync.syncing", { reading: sync.tables ? "no" : "yes", place: sync.place })}
                {sync.tracks && `${sentenceGap()}${t("settings.sync.tracks", { done: sync.tracks.done, total: sync.tracks.total })}`}
              </span>
            </p>
          )}
          {sync.state === "synced" && (
            <p className="status-line status-line--good">
              <Icon name="circle-check" />
              <span>
                {t("settings.sync.synced", { dated: sync.lastAt ? "yes" : "no", place: sync.place, at: sync.lastAt ? momentLabel(sync.lastAt) : "" })}
                {sync.waiting > 0 && `${sentenceGap()}${t("settings.sync.waiting", { count: sync.waiting })}`}
              </span>
            </p>
          )}
          {sync.state === "failed" && (
            <p className="status-line status-line--error">
              <Icon name="circle-x" />
              <span>{t("settings.sync.failed", { place: sync.place, problem: clause(sync.error) })}</span>
            </p>
          )}
          {sync.state === "offline" && (
            <p className="status-line">
              <Icon name="wifi-off" />
              <span>{t("settings.sync.offline", { place: sync.place, count: sync.waiting })}</span>
            </p>
          )}
          {sync.state === "full" && (
            <p className="status-line status-line--error">
              <Icon name={sync.adapter === "gdrive" ? "cloud-alert" : "folder-x"} />
              <span>{t("settings.sync.full", { place: sync.place, count: sync.waiting })}</span>
            </p>
          )}
          {sync.state === "update" && (
            <p className="status-line status-line--error">
              <Icon name="rotate-cw" />
              <span>{t("settings.sync.update", { place: sync.place })}</span>
            </p>
          )}
          {sync.tables && !sync.tracks && notHere > 0 && (
            <p className="status-line">
              <Icon name="route" />
              <span>{tracksToComeText(notHere, sync.place)}</span>
            </p>
          )}
          {sync.problems.length > 0 && (
            <p className="status-line status-line--error">
              <Icon name="circle-alert" />
              <span>
                {t("settings.sync.problems.title")}
                {sync.problems.slice(0, 3).map((p) => (
                  <Fragment key={p}>
                    <br />
                    {p}
                  </Fragment>
                ))}
                {sync.problems.length > 3 && (
                  <>
                    <br />
                    {t("settings.sync.problems.more", { count: sync.problems.length - 3 })}
                  </>
                )}
                <br />
                {t("settings.sync.problems.restore", { place: sync.place })}
              </span>
            </p>
          )}
          {conflicts > 0 && (
            <p className="status-line">
              <Icon name="merge" />
              <span>{tx("settings.sync.conflicts", { count: conflicts }, { link: (text) => <Link to="/issues">{text}</Link> })}</span>
            </p>
          )}
          {space === "counting" && (
            <p className="status-line">
              <Icon name="chart-pie" />
              <span>{t("settings.space.counting")}</span>
            </p>
          )}
          {space && space !== "counting" && <SpaceLine space={space} place={sync.place} google={sync.adapter === "gdrive"} />}
          <div className="button-row">
            {sync.state !== "permission" && (
              <button type="button" className="btn btn--quiet btn--small" disabled={sync.state === "syncing"} onClick={() => void app.sync?.run()}>
                <Icon name="refresh-cw" />
                {t("settings.sync.now")}
              </button>
            )}
            {sync.mode === "private" && (
              <button type="button" className="btn btn--quiet btn--small" onClick={() => setMoving(true)}>
                {t("settings.storage.change")}
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

const bytesOf = (list: UnusedPhoto[]) => list.reduce((n, u) => n + u.bytes, 0);

/**
 * Settings › Data: the photos' files nothing uses any more (docs/25, "Removing"), looked for when the user asks, and
 * removed after a confirmation, as `touchdown photos unused` does.
 */
function UnusedPhotos({ app }: { app: AppData }) {
  const [result, setResult] = useState<UnusedLook | null>(null);
  const [looking, setLooking] = useState(false);
  const [asking, setAsking] = useState(false);
  const found = result && "unused" in result ? result.unused : null;
  const look = async () => {
    setLooking(true);
    setResult(await findUnusedPhotos(app).catch((): UnusedLook => ({ problem: "notSynced" })));
    setLooking(false);
  };
  const remove = async (list: UnusedPhoto[]) => {
    const r = await removeUnusedPhotos(app, list);
    setAsking(false);
    if ("problem" in r) return setResult(r);
    setResult(null);
    toast(t("settings.data.unused.removed", { count: r.unused.length, size: byteSize(bytesOf(r.unused)) }));
  };
  const said = !result
    ? null
    : "problem" in result
      ? t(`settings.data.unused.${result.problem}`)
      : result.unused.length
        ? t("settings.data.unused.found", { count: result.unused.length, size: byteSize(bytesOf(result.unused)) })
        : t("settings.data.unused.none");
  return (
    <li className="data-item">
      <span className="account-item__text">{t("settings.data.unused.title")}</span>
      <span className="data-item__state">{t("settings.data.unused.about", { kept: REMOVED_KEPT_DAYS, days: UNUSED_AFTER_DAYS })}</span>
      <span className="data-item__state" role="status">
        {said}
      </span>
      <div className="data-item__actions" aria-busy={looking}>
        <button type="button" className="btn btn--quiet btn--small" disabled={looking} onClick={() => void look()}>
          <Icon name={looking ? "loader-circle" : "search"} />
          {looking ? t("settings.data.unused.looking") : t("settings.data.unused.look")}
        </button>
        {found && found.length > 0 && !looking && (
          <button type="button" className="btn btn--quiet btn--small btn--danger" aria-haspopup="dialog" onClick={() => setAsking(true)}>
            <Icon name="trash" />
            {t("settings.data.unused.remove")}
          </button>
        )}
      </div>
      {asking && found && (
        <ConfirmDialog
          title={t("settings.data.unused.confirmTitle")}
          text={t("settings.data.unused.confirm", { count: found.length, size: byteSize(bytesOf(found)), place: app.sync?.info.place ?? "" })}
          action={t("settings.data.unused.remove")}
          danger
          onConfirm={() => remove(found)}
          onClose={() => setAsking(false)}
        />
      )}
    </li>
  );
}

/**
 * The space the log takes in its storage (docs/12, "Space used"), counted once on each visit, when sync first finishes.
 * Null before then, and where the storage cannot say.
 */
function useSpaceUsed(app: AppData, synced: boolean): SpaceUsed | "counting" | null {
  const [space, setSpace] = useState<SpaceUsed | "counting" | null>(null);
  const counted = useRef(false);
  useEffect(() => {
    if (!synced || counted.current || !app.sync) return;
    counted.current = true;
    setSpace("counting");
    app.sync.spaceUsed().then(setSpace, (e: unknown) => {
      // Only shown for the user's interest: without an answer there is none.
      console.warn("The space the log takes was not counted:", e);
      setSpace(null);
    });
  }, [app, synced]);
  return space;
}

/**
 * "Touchdown takes 2.8 GB in Google Drive.", the total set off, then what it goes to, largest first: each part's name, a
 * bar against the largest and its size, and in Google Drive the Google account's storage (DESIGN.md, "Status lines").
 */
function SpaceLine({ space, place, google }: { space: SpaceUsed; place: string; google: boolean }) {
  const { total, parts } = spaceParts(space.byDir);
  const largest = Math.max(1, ...parts.map((p) => p.bytes));
  const storage = space.storage;
  return (
    <div className="status-line space-line">
      <Icon name="chart-pie" />
      <div>
        <p>{tx("settings.space.used", { kind: google ? "gdrive" : "folder", total: byteSize(total), place }, { b: (text) => <b className="space-line__total">{text}</b> })}</p>
        <ul className="space-line__parts">
          {parts.map((p) => (
            <li key={p.part}>
              <span className="space-line__name">{spacePartName(p.part)}</span>
              <span className="space-line__bar" aria-hidden="true">
                <span style={{ width: `${(p.bytes / largest) * 100}%` }} />
              </span>
              <span className="space-line__size">{byteSize(p.bytes)}</span>
            </li>
          ))}
        </ul>
        {google && storage && storage.limit !== null && <p className="space-line__account">{t("view.space.google", { used: byteSize(storage.used), limit: byteSize(storage.limit) })}</p>}
      </div>
    </div>
  );
}

/** myFR24's import page, where the file goes (Settings › Import there). */
const MYFR24_IMPORT = "https://my.flightradar24.com/settings/import";

/**
 * Where the language choice was on the screen when a new language reloaded the page: it opens with the choice in the
 * same place, so it can be changed back at once. The page above it may be taller or shorter in the new language.
 */
const RELOADED_AT = "touchdown.languageChoiceAt";

/** Read once a page load (React runs an effect twice in development), and dropped once the page is in place. */
let reloadedAt: { top: number; until: number } | null | undefined;
function takeReloadedAt() {
  if (reloadedAt === undefined) {
    let at: string | null = null;
    try {
      at = sessionStorage.getItem(RELOADED_AT);
      sessionStorage.removeItem(RELOADED_AT);
    } catch {
      // Storage blocked: the page opens at the top.
    }
    reloadedAt = at === null ? null : { top: Number(at), until: performance.now() + 3000 };
  }
  return reloadedAt;
}

/** A reference data source, named in the interface's language. The data keeps the English attribution. */
const SOURCES: [string, MessageKey][] = [
  ["OurAirports", "settings.reference.source.ourAirports"],
  ["airportsdata", "settings.reference.source.airportsData"],
  ["Mictronics", "settings.reference.source.mictronics"],
  ["Virtual Radar Server", "settings.reference.source.vrs"],
  ["Wikidata", "settings.reference.source.wikidata"],
  ["Touchdown", "settings.reference.source.touchdown"],
];
const sourceLabel = (source: string) => {
  const key = SOURCES.find(([name]) => source.startsWith(name))?.[1];
  return key ? t(key) : source;
};

export function SettingsPage() {
  const { app } = useApp();
  const languageChoice = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const at = takeReloadedAt();
    if (!at) return;
    // The page settles over its first seconds (the router's own scroll restoration, notes and parts that load after and
    // change the height above the choice): each frame until then the choice is put back in place, unless the reader
    // scrolls first.
    let frame = 0;
    const events = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    const stop = () => {
      cancelAnimationFrame(frame);
      events.forEach((e) => window.removeEventListener(e, done));
    };
    const done = () => {
      reloadedAt = null;
      stop();
    };
    const hold = () => {
      const choice = languageChoice.current;
      const off = choice ? choice.getBoundingClientRect().top - at.top : 0;
      if (Math.abs(off) > 1) window.scrollTo({ top: window.scrollY + off, behavior: "instant" });
      if (performance.now() < at.until) frame = requestAnimationFrame(hold);
      else done();
    };
    for (const e of events) window.addEventListener(e, done, { passive: true });
    frame = requestAnimationFrame(hold);
    return stop;
  }, []);
  const { store, ref } = app;
  const s = app.settings();
  const [includePrivate, setIncludePrivate] = useState(false);
  // A backup with the photos' files (docs/25, "Backups"), and the work of making or restoring one, shown on its button.
  const [includePhotos, setIncludePhotos] = useState(false);
  const [working, setWorking] = useState<{ what: "backup" | "restore"; done: number; total: number } | null>(null);
  const [choosingFr24, setChoosingFr24] = useState(false);
  // The daily copies in the storage (docs/12, "Daily copies"): the dialog listing them.
  const [showCopies, setShowCopies] = useState<StorageCopies | null>(null);
  const [sheet, setSheet] = useState<{ busy: boolean; made: MadeSheet | null }>({ busy: false, made: null });
  const [designator, setDesignator] = useState("");
  const [family, setFamily] = useState("");
  const [sources, setSources] = useState<string[]>([]);
  const [refVersion, setRefVersion] = useState("");
  // Whether the browser keeps the log when the disk runs low (main.tsx asks for that).
  const [kept, setKept] = useState<boolean | null>(null);
  useEffect(() => {
    navigator.storage
      ?.persisted?.()
      .then(setKept)
      .catch(() => setKept(null));
  }, []);

  useEffect(() => {
    void import("@touchdown/refdata").then((m) => {
      setSources(m.refSources());
      setRefVersion(m.refVersion);
    });
  }, []);

  const set = (patch: Partial<Settings>) => app.updateSettings(patch);
  // The language and date format are kept in the log, for every device (docs/31-ui.md, "Language"). Pages drawn after
  // a new date format use it. A new language reloads the page, once the choice is saved in this browser's copy.
  const dateStyle: DateStyle = dateStyles().includes(s.dateFormat ?? "language") ? (s.dateFormat ?? "language") : "language";
  const language = s.language && s.language in LOCALES ? s.language : "browser";
  const chooseLanguage = async (v: string | null) => {
    const language = v && v !== "browser" ? v : null;
    set({ language });
    await app.flushNow();
    // Kept with the account too, for share links (docs/33); signed out or offline, the log has it.
    await account.setLanguage(language).catch(() => undefined);
    try {
      const choice = languageChoice.current;
      if (choice) sessionStorage.setItem(RELOADED_AT, String(Math.round(choice.getBoundingClientRect().top)));
    } catch {
      // Storage blocked: the page opens at the top after the reload.
    }
    location.reload();
  };
  const today = todayIn();
  const families = [...ref.families.values()].sort((a, b) => a.name.localeCompare(b.name));
  const overrides = store.all("family_overrides");

  /**
   * Restore a backup, read by its parts: a backup with the photos' files may be gigabytes. The files it holds that the
   * storage lacks go back there, with their copies, before the page reloads.
   */
  const restore = async (read: ZipReader, size: number) => {
    let back;
    try {
      back = await readBackupFrom(read, size);
    } catch (e) {
      window.alert(t("settings.restore.problems", { problems: (e as Error).message }));
      return;
    }
    if (back.problems.length) {
      window.alert(t("settings.restore.problems", { problems: back.problems.slice(0, 8).join("\n") }));
      return;
    }
    const n = (back.tables.get("flights")?.length ?? 0) + (back.tables.get("sightings")?.length ?? 0);
    const synced = app.connection && app.connection.mode !== "local" ? "yes" : "no";
    if (!window.confirm(t("settings.restore.confirm", { count: n, synced }))) return;
    await app.replaceAll(back.tables);
    const photos = app.sync?.photos();
    const there = back.photos.length && photos ? await photos.list().catch(() => null) : null;
    if (photos && there) {
      const have = new Set(there);
      const todo = back.photos.filter((e) => !have.has(e.name.slice(e.name.lastIndexOf("/") + 1)));
      for (const [i, e] of todo.entries()) {
        setWorking({ what: "restore", done: i, total: todo.length });
        // A photo that does not go back keeps its row, shown as a grey frame, as one whose file was lost.
        await zipEntryData(read, e)
          .then((data) => putBackPhoto(photos, e.name.slice(e.name.lastIndexOf("/") + 1), data))
          .catch(() => undefined);
      }
    }
    location.reload();
  };

  /** A backup to download: the tables, and the photos' files when asked for, written as they are read. */
  const exportBackup = async () => {
    const name = `touchdown-backup-${todayIn()}.zip`;
    const photos = includePhotos ? app.sync?.photos() : null;
    if (!photos) {
      download(name, backupZip(store) as BlobPart, "application/zip");
      app.markBackup();
      return;
    }
    // Straight to a file where the browser can save as it goes, else in parts the browser keeps on disk.
    const pick = (window as { showSaveFilePicker?: (o: object) => Promise<{ createWritable(): Promise<{ write(b: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> }> }).showSaveFilePicker;
    let file: Awaited<ReturnType<Awaited<ReturnType<NonNullable<typeof pick>>>["createWritable"]>> | null = null;
    if (pick) {
      try {
        file = await (await pick({ suggestedName: name, types: [{ description: "Zip", accept: { "application/zip": [".zip"] } }] })).createWritable();
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
      }
    }
    const parts: Blob[] = [];
    setWorking({ what: "backup", done: 0, total: 0 });
    try {
      const r = await writeBackup(store, {
        write: async (b) => (file ? await file.write(b) : void parts.push(new Blob([b as BlobPart]))),
        readPhoto: (n) => photos.read(n),
        progress: (done, total) => setWorking({ what: "backup", done, total }),
      });
      if (file) await file.close();
      else download(name, new Blob(parts, { type: "application/zip" }), "application/zip");
      app.markBackup();
      toast(t("settings.data.photosDone", { count: r.photos, missing: r.missing.length }));
    } catch (e) {
      await file?.abort().catch(() => undefined);
      toast(t("settings.data.photosFailed", { problem: (e as Error).message }));
    } finally {
      setWorking(null);
    }
  };
  const photoFiles = new Set(store.all("photos").map((p) => p.file)).size;

  const fr24New = myFr24Flights(store, true).length;

  /** The tables as one Google Sheet in the user's Google Drive (docs/21, "Exports"). */
  const toGoogleSheets = async () => {
    setSheet({ busy: true, made: null });
    try {
      const tabs: [string, "flights" | "sightings" | "airframes"][] = [
        ["Flights", "flights"],
        ["Sightings", "sightings"],
        ["Aircraft", "airframes"],
      ];
      const workbook = writeXlsx(tabs.map(([name, t]) => ({ name, rows: tableRows(store, t, includePrivate) as XlsxCell[][] })));
      const made = await saveAsGoogleSheet(app.connection, `Touchdown ${todayIn()}`, workbook);
      setSheet({ busy: false, made });
      toast(t("settings.sheets.made", { name: made.name }));
    } catch (e) {
      setSheet({ busy: false, made: null });
      if (!(e instanceof SignInCancelled)) toast(t("settings.sheets.failed", { problem: (e as Error).message }));
    }
  };

  return (
    <div className="page">
      <div className="view-top" />
      <h1 className="form-title">{t("settings.title")}</h1>

      <AccountSection app={app} />

      <h2 className="form-section">{t("settings.display.title")}</h2>
      <div className="form-grid form-grid--choices">
        <Field label={t("settings.display.theme")}>
          <Segmented label={t("settings.display.theme")} value={s.theme ?? "system"} onChange={(v) => set({ theme: v ?? "system" })} options={[{ value: "system", label: t("settings.display.theme.system") }, { value: "light", label: t("settings.display.theme.light") }, { value: "dark", label: t("settings.display.theme.dark") }]} />
        </Field>
        {Object.keys(LOCALES).length > 1 && (
          <Field label={t("settings.display.language")}>
            <div ref={languageChoice}>
              <Select
                label={t("settings.display.language")}
                value={language}
                onChange={(v) => void chooseLanguage(v)}
                options={[{ value: "browser", label: t("settings.display.language.browser") }, ...Object.entries(LOCALES).map(([tag, l]) => ({ value: tag, label: l.name }))]}
              />
            </div>
          </Field>
        )}
        <Field label={t("settings.display.dates")}>
          <Segmented
            label={t("settings.display.dates")}
            value={dateStyle}
            onChange={(v) => set({ dateFormat: v && v !== "language" ? v : null })}
            options={dateStyles().map((style) => ({ value: style, label: dateOnly(today, { day: "numeric", month: "short", year: "numeric" }, style) }))}
          />
        </Field>
        <Field label={t("settings.display.distance")}>
          <Segmented label={t("settings.display.distance")} value={s.distanceUnit ?? "km"} onChange={(v) => set({ distanceUnit: v ?? "km" })} options={[{ value: "km", label: t("settings.display.distance.km") }, { value: "mi", label: t("settings.display.distance.mi") }, { value: "nm", label: t("settings.display.distance.nm") }]} />
        </Field>
        <Field label={t("settings.display.codes")}>
          <Segmented label={t("settings.display.codes.label")} value={s.codeDisplay ?? "iata"} onChange={(v) => set({ codeDisplay: v ?? "iata" })} options={[{ value: "iata", label: "IATA (LHR)" }, { value: "icao", label: "ICAO (EGLL)" }, { value: "both", label: t("settings.display.codes.both") }]} />
        </Field>
        <Field label={t("settings.display.models")}>
          <Segmented label={t("settings.display.models")} value={s.modelNaming ?? "standard"} onChange={(v) => set({ modelNaming: v ?? "standard" })} options={[{ value: "standard", label: "Boeing 777-322(ER)" }, { value: "compact", label: "B777-322ER" }]} />
        </Field>
      </div>

      <WhereTheLogLives app={app} />

      <h2 className="form-section">{t("settings.data.title")}</h2>
      <p className="status-line">
        <Icon name="hard-drive" />
        <span>
          {t("settings.data.holds", { copy: app.connection && app.connection.mode !== "local" ? "yes" : "no", flights: t("common.count.flights", { count: store.count("flights") }), sightings: t("common.count.sightings", { count: store.count("sightings") }), aircraft: t("common.count.aircraft", { count: store.count("airframes") }) })}
          {kept === true && `${sentenceGap()}${t("settings.data.kept")}`}
          {kept === false && `${sentenceGap()}${t("settings.data.mayClear")}`}
        </span>
      </p>
      {/* Each way to take the log out, or bring a backup in, is one item: its name, the options its buttons follow, then
          the buttons. The account card's look (DESIGN.md, "Settings → Account"). */}
      <ul className="account-card data-card">
        <li className="data-item">
          <span className="account-item__text">{t("settings.data.backup.title")}</span>
          {/* The photos' files only where the storage holds them: a backup without them restores their rows alone. */}
          {photoFiles > 0 && app.sync?.photos() && (
            <label className="check">
              <input type="checkbox" checked={includePhotos} disabled={!!working} onChange={(e) => setIncludePhotos(e.target.checked)} />
              {t("settings.data.includePhotos", { count: photoFiles })}
            </label>
          )}
          <div className="data-item__actions" aria-busy={!!working}>
            <button type="button" className="btn btn--quiet btn--small" disabled={!!working} onClick={() => void exportBackup()}>
              <Icon name={working?.what === "backup" ? "loader-circle" : "download"} />
              {working?.what === "backup" ? t("settings.data.photosProgress", { done: working.done, total: working.total || photoFiles }) : t("settings.data.export")}
            </button>
            <label className={`btn btn--quiet btn--small${working ? " is-disabled" : ""}`}>
              <Icon name={working?.what === "restore" ? "loader-circle" : "upload"} />
              {working?.what === "restore" ? t("settings.restore.photosProgress", { done: working.done, total: working.total }) : t("settings.data.restore")}
              <input
                type="file"
                accept=".zip,application/zip"
                className="visually-hidden"
                disabled={!!working}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void restore((offset, length) => f.slice(offset, offset + length).arrayBuffer().then((b) => new Uint8Array(b)), f.size);
                  e.target.value = "";
                }}
              />
            </label>
            {app.sync?.copies() && (
              <>
                <button type="button" className="btn btn--quiet btn--small" onClick={() => setShowCopies(app.sync?.copies() ?? null)}>
                  <Icon name="clock" />
                  {t("settings.copies.button")}
                </button>
              </>
            )}
            {showCopies && (
              <CopiesDialog
                copies={showCopies}
                place={app.sync?.info.place ?? ""}
                onRestore={(data) => {
                  setShowCopies(null);
                  void restore(bytesReader(data), data.length);
                }}
                onClose={() => setShowCopies(null)}
              />
            )}
            {import.meta.env.DEV && (
              <button
                type="button"
                className="btn btn--quiet btn--small"
                onClick={async () => {
                  if (!window.confirm(t("settings.dev.loadConfirm"))) return;
                  if (import.meta.env.DEV && !(await (await import("../data/localBackup.ts")).loadLocalBackup(app))) toast(t("settings.dev.noBackup"));
                }}
              >
                <Icon name="hard-drive" />
                {t("settings.dev.load")}
              </button>
            )}
          </div>
        </li>
        {app.sync?.photos() && store.allWithDeleted("photos").length > 0 && <UnusedPhotos app={app} />}
        <li className="data-item">
          <span className="account-item__text">{t("settings.data.tables.title")}</span>
          <label className="check">
            <input type="checkbox" checked={includePrivate} onChange={(e) => setIncludePrivate(e.target.checked)} />
            {t("settings.data.includePrivate")}
          </label>
          <div className="data-item__actions">
            {(["flights", "sightings", "airframes"] as const).map((table) => (
              <button key={table} type="button" className="btn btn--quiet btn--small" onClick={() => download(`touchdown-${table}-${todayIn()}.csv`, tableCsv(store, table, includePrivate), "text/csv")}>
                <Icon name="file" />
                {t("settings.data.csv", { table })}
              </button>
            ))}
            <button type="button" className="btn btn--quiet btn--small" disabled={sheet.busy} onClick={() => void toGoogleSheets()}>
              <Icon name={sheet.busy ? "loader-circle" : "table"} />
              {sheet.busy ? t("settings.sheets.making") : t("settings.sheets.button")}
            </button>
            {sheet.made && (
              <a className="link-btn" href={sheet.made.url} target="_blank" rel="noopener">
                {t("settings.sheets.open", { name: sheet.made.name })}
                <Icon name="external-link" />
              </a>
            )}
          </div>
        </li>
        <li className="data-item">
          <span className="account-item__text">
            <span>
              {tx("settings.myfr24.title", {}, {
                link: (text) => (
                  <a href={MYFR24_IMPORT} target="_blank" rel="noopener">
                    {text}
                    <Icon name="external-link" />
                  </a>
                ),
              })}
            </span>
          </span>
          <div className="data-item__actions">
            <button type="button" className="btn btn--quiet btn--small" disabled={!store.count("flights")} onClick={() => setChoosingFr24(true)}>
              <Icon name="list-checks" />
              {t("settings.myfr24.choose")}
            </button>
            <span className="data-item__state">{t("settings.myfr24.notYet", { count: fr24New })}</span>
          </div>
          {choosingFr24 && <MyFr24Dialog onClose={() => setChoosingFr24(false)} />}
        </li>
      </ul>
      <div className="button-row">
        <button
          type="button"
          className="btn btn--danger btn--small"
          onClick={async () => {
            const place = app.connection && app.connection.mode !== "local" ? placeName(app.connection) : null;
            if (!window.confirm(t("settings.delete.confirm", { synced: place !== null ? "yes" : "no", place: place ?? "" }))) return;
            const word = t("settings.delete.word");
            if (window.prompt(t("settings.delete.type", { word })) !== word) return;
            await app.deleteEverything();
            await forgetPhotos();
            location.reload();
          }}
        >
          <Icon name="trash" />
          {t("settings.delete.button")}
        </button>
      </div>

      <h2 className="form-section">{t("settings.families.title")}</h2>
      <p className="form-sub">{t("settings.families.intro")}</p>
      {overrides.length > 0 && (
        <ul className="rows overrides">
          {overrides.map((o) => (
            <li key={o.id} className="history-row">
              <span>
                <b>{o.designator}</b>
                <small>{t("settings.families.in", { family: familyName(o.familyId, ref) })}</small>
              </span>
              <button
                type="button"
                className="btn btn--quiet btn--small"
                onClick={() => app.setFamily(o.designator!, null)}
              >
                {t("common.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          const d = designator.trim().toUpperCase();
          if (!ref.type(d) || !family) {
            toast(ref.type(d) ? t("settings.families.choose") : t("settings.families.notType", { code: d }));
            return;
          }
          app.setFamily(d, family);
          setDesignator("");
        }}
      >
        <Field label={t("settings.families.typeCode")}>
          <TextInput value={designator} onChange={(e) => setDesignator(e.target.value)} placeholder="E170" />
        </Field>
        <Field label={t("settings.families.family")}>
          <Select label={t("settings.families.family")} value={family} onChange={setFamily} options={[{ value: "", label: t("settings.families.none") }, ...families.map((f) => ({ value: f.id, label: f.name }))]} />
        </Field>
        <button type="submit" className="btn btn--quiet btn--small">
          {t("common.add")}
        </button>
      </form>


      <h2 className="form-section">{t("settings.reference.title")}</h2>
      <p className="form-sub">{t("settings.reference.intro", { built: refVersion ? "yes" : "no", version: refVersion })}</p>
      <ul className="sources">
        {sources.map((x) => (
          <li key={x}>{sourceLabel(x)}</li>
        ))}
        <li>{t("settings.reference.credits")}</li>
      </ul>
    </div>
  );
}

/**
 * In Standard mode (docs/32, "Settings in Standard mode"): the Google account whose key the server holds and since when,
 * and the terms accepted and when, with a way to read them again, or to read and accept them once they have changed. A
 * key that no longer works shows in the sync's own line, with "Connect Google Drive again".
 */
function StandardLines({ std, onAccepted }: { std: StandardStatus; onAccepted: () => void }) {
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const read = (text: ReactNode) => (
    <button type="button" className="link-btn" aria-haspopup="dialog" onClick={() => setReading(true)}>
      {text}
    </button>
  );
  const accept = () => {
    setBusy(true);
    setProblem(null);
    void standard.accept(std.termsVersion).then(
      () => {
        setBusy(false);
        setReading(false);
        onAccepted();
      },
      (e: unknown) => {
        setBusy(false);
        setProblem(e instanceof Error ? e.message : String(e));
      },
    );
  };
  return (
    <>
      {std.accepted && std.acceptedAt && <p className="mode__line">{tx("settings.standard.terms", { version: std.termsVersion, date: momentDay(Date.parse(std.acceptedAt)) }, { read })}</p>}
      {!std.accepted && <p className="mode__line">{tx("settings.standard.termsChanged", {}, { read })}</p>}
      <StandardTerms
        open={reading}
        busy={busy}
        problem={problem}
        readOnly={std.accepted}
        acceptLabel={t("settings.standard.termsAccept")}
        busyLabel={t("settings.standard.termsAccept")}
        onAccept={accept}
        onDecline={() => {
          setReading(false);
          setProblem(null);
        }}
      />
    </>
  );
}

/** In Standard mode's card: how many links are shared, and the way to them (docs/32, "Settings in Standard mode"). */
function SharedLinksLine() {
  const list = useShares(true);
  return <p className="mode__line">{list ? tx("settings.shares.line", { count: list.links.length }, { link: (text) => <Link to="/shares">{text}</Link> }) : tx("settings.shares.lineLoading", {}, { link: (text) => <Link to="/shares">{text}</Link> })}</p>;
}
