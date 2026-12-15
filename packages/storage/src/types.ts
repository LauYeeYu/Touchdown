// The storage interface (docs/12-storage-and-sync.md, "Backend interface"). Every backend implements it, so sync,
// the CLI's inbox and the agent check hand-off work the same whatever the user's storage is (S7).

import type { TableName } from "@touchdown/core";

/** A stored row: the schema's columns, system columns included (docs/10, "System columns"). */
export type StoredRow = Record<string, unknown>;

/** Files kept with the log. Sync never lists or reads them: photos/ can hold thousands (docs/25, "Storage"). */
export type FileArea = "inbox" | "checks" | "attachments" | "backups" | "photos";

export interface FileInfo {
  /** The name within its folder. */
  name: string;
  /** Changes whenever the content changes (Drive's file version, a local file's time and size). */
  version: string;
  /** When the file was last written, in milliseconds since 1970, where the storage says. */
  modified?: number;
  /** Its size in bytes, where the storage says. */
  size?: number;
}

/** The space the log takes in its storage (docs/12, "Space used"). */
export interface SpaceUsed {
  /**
   * Bytes of the files in each directory at the top of the Touchdown directory, everything below it included, by its
   * name ("photos", "tracks"); "" for the files at the top itself, such as manifest.json.
   */
  byDir: Record<string, number>;
  /** The whole storage the log is in, where it can say (a Google account's): bytes in use and its limit, null for none. */
  storage?: { used: number; limit: number | null };
}

/** Where a file backend keeps its files. Paths are relative to the Touchdown folder, with "/" between parts. */
export interface FileAdapter {
  /** Files directly in a folder; an empty list when the folder does not exist. */
  list(dir: string): Promise<FileInfo[]>;
  read(path: string): Promise<{ data: Uint8Array; version: string } | null>;
  /** Throws `StorageFull` when the storage has no space left for it. */
  write(path: string, data: Uint8Array): Promise<{ version: string }>;
  remove(path: string): Promise<void>;
  /** Bytes the storage has left, or null when it has no limit. Left out where the storage cannot say. */
  freeSpace?(): Promise<number | null>;
  /** The space every file below the Touchdown directory takes, as the storage counts it. */
  spaceUsed?(): Promise<SpaceUsed>;
}

/** The version of each data file at the last pull, by path. */
export type Cursor = Record<string, string>;

export interface PullResult {
  /** Every row of each table whose file changed since the cursor. Tables not listed did not change. */
  tables: Map<TableName, StoredRow[]>;
  /** Tracks whose points changed (or went) since the cursor. */
  changedTracks: string[];
  /** Every track that has points in the storage. */
  tracks: string[];
  /** Files that are not valid Touchdown data. They are left out, and read again next time (docs/12). */
  problems: string[];
  cursor: Cursor;
}

/** A row to write. Besides versions it is based on, it may replace the stored versions it beat in a conflict. */
export interface PushItem {
  table: TableName;
  row: StoredRow;
  replaces: string[];
}

/**
 * Rows by table and key, "<table>|<key>": one key can be in two tables (a flight's private row has the flight's id).
 */
export interface PushResult {
  /** The rows written. */
  written: string[];
  /** The rows found in the storage already, exactly as sent. */
  present: string[];
  /** The rows not written because the stored row changed meanwhile: the next pull merges them. */
  conflicts: string[];
}

export interface OpenOptions {
  /**
   * Asked before a log at an older schema version is brought up to this one, after which an app of the older version
   * stops syncing it until it is updated. False leaves the log as it is, and `open` stops with `UpgradeHeld`. Without
   * it, the log is brought up to date.
   */
  upgrade?: (stored: number) => boolean | Promise<boolean>;
}

export interface Backend {
  readonly id: "json_tables" | "sqlite_file";
  readonly kind: "file" | "server";
  /** Create the storage when it is empty, bring an older log up to this schema version, and report the stored one. */
  open(options?: OpenOptions): Promise<{ schemaVersion: number; created: boolean }>;
  pull(cursor: Cursor): Promise<PullResult>;
  push(items: PushItem[]): Promise<PushResult>;
  readTrack(trackId: string): Promise<StoredRow[]>;
  /** Replace a track's points; none removes them. */
  writeTrack(trackId: string, points: StoredRow[]): Promise<void>;
  listFiles(area: FileArea): Promise<FileInfo[]>;
  readFile(area: FileArea, name: string): Promise<Uint8Array | null>;
  writeFile(area: FileArea, name: string, data: Uint8Array): Promise<void>;
  removeFile(area: FileArea, name: string): Promise<void>;
  /** The space the log takes in the storage; null where the storage cannot say. */
  spaceUsed(): Promise<SpaceUsed | null>;
}
