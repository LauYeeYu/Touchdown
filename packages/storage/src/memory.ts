// A folder held in memory: for tests, and for trying sync without an account.

import { StorageFull } from "./errors.ts";
import type { FileAdapter, FileInfo, SpaceUsed } from "./types.ts";

export class MemoryFolder implements FileAdapter {
  readonly files = new Map<string, { data: Uint8Array; version: string; modified?: number }>();
  /** The clock a write is dated by; tests set it. */
  now: () => number = Date.now;
  private counter = 0;
  /** Awaited before every operation. Tests set it to interleave devices. */
  pause: () => Promise<void> = async () => {};
  /** While true, every write is refused as a full storage would refuse it. */
  full = false;
  /** What `freeSpace` answers: bytes left, or null for no limit. */
  free: number | null = null;

  async list(dir: string): Promise<FileInfo[]> {
    await this.pause();
    const prefix = dir ? `${dir}/` : "";
    const out: FileInfo[] = [];
    for (const [path, f] of this.files) {
      const name = path.slice(prefix.length);
      if (path.startsWith(prefix) && !name.includes("/")) out.push({ name, version: f.version, size: f.data.length, ...(f.modified !== undefined && { modified: f.modified }) });
    }
    return out;
  }

  async read(path: string) {
    await this.pause();
    const f = this.files.get(path);
    return f ? { data: f.data.slice(), version: f.version } : null;
  }

  async write(path: string, data: Uint8Array) {
    await this.pause();
    if (this.full) throw new StorageFull();
    const version = `v${++this.counter}`;
    this.files.set(path, { data: data.slice(), version, modified: this.now() });
    return { version };
  }

  async remove(path: string) {
    await this.pause();
    this.files.delete(path);
  }

  async freeSpace() {
    return this.free;
  }

  async spaceUsed(): Promise<SpaceUsed> {
    await this.pause();
    const byDir: Record<string, number> = {};
    for (const [path, f] of this.files) {
      const top = path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
      byDir[top] = (byDir[top] ?? 0) + f.data.length;
    }
    return { byDir };
  }
}
