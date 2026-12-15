// A folder on this computer as a file adapter (docs/12, "File adapters"), for a log the web app syncs through a
// folder. The folder may sit inside Dropbox, OneDrive or iCloud Drive; the CLI reads and writes it like any other.

import { t } from "@touchdown/i18n/cli";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { StorageFull, type FileAdapter, type FileInfo, type SpaceUsed } from "@touchdown/storage";

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR";
/** The disk is full, or the user's share of it is used up. */
const noSpace = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOSPC" || (e as NodeJS.ErrnoException).code === "EDQUOT";

export class NodeFolder implements FileAdapter {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  /** The full path of a path below the folder; leaving the folder is refused. */
  private full(path: string): string {
    const full = resolve(this.root, path);
    const rel = relative(this.root, full);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(t("cliWrite.folder.outside", { path }));
    return full;
  }

  private static version(path: string): string {
    const s = statSync(path);
    return `${Math.round(s.mtimeMs)}-${s.size}`;
  }

  async list(dir: string): Promise<FileInfo[]> {
    const at = this.full(dir);
    try {
      return readdirSync(at, { withFileTypes: true })
        .filter((e) => e.isFile() && !e.name.startsWith("."))
        .map((e) => {
          const st = statSync(join(at, e.name));
          return { name: e.name, version: `${Math.round(st.mtimeMs)}-${st.size}`, modified: st.mtimeMs, size: st.size };
        });
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
  }

  /** Every file below the folder, hidden ones included. */
  async spaceUsed(): Promise<SpaceUsed> {
    const byDir: Record<string, number> = {};
    const walk = (at: string, top: string | null) => {
      for (const e of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, e.name);
        if (e.isDirectory()) walk(path, top ?? e.name);
        else if (e.isFile()) byDir[top ?? ""] = (byDir[top ?? ""] ?? 0) + statSync(path).size;
      }
    };
    walk(this.root, null);
    return { byDir };
  }

  async read(path: string) {
    const at = this.full(path);
    try {
      return { data: new Uint8Array(readFileSync(at)), version: NodeFolder.version(at) };
    } catch (e) {
      if (missing(e)) return null;
      throw e;
    }
  }

  /** Written to a hidden file first and renamed, so a reader never sees half a file. A full disk leaves no hidden file behind. */
  async write(path: string, data: Uint8Array) {
    const at = this.full(path);
    const temp = join(dirname(at), `.${basename(at)}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(temp, data);
      renameSync(temp, at);
    } catch (e) {
      rmSync(temp, { force: true });
      if (noSpace(e)) throw new StorageFull();
      throw e;
    }
    return { version: NodeFolder.version(at) };
  }

  async remove(path: string) {
    rmSync(this.full(path), { force: true });
  }
}
