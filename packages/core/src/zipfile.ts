// Zip files of any size (docs/25, "Backups"): written piece by piece, with ZIP64 records once the file passes 4 GiB,
// and read by random access, so a backup holding the photos' files is never held whole in memory. fflate, which makes
// and reads the small zips, has neither. No browser- or Node-specific code: the caller writes and reads the bytes.

import { deflateSync, inflateSync } from "fflate";
import { t } from "@touchdown/i18n";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** The CRC-32 a zip keeps for each file, continued from `crc` for data given in parts. */
export function crc32(data: Uint8Array, crc = 0): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

/** A number of up to 53 bits as two little-endian 32-bit halves. */
function set64(v: DataView, at: number, n: number) {
  v.setUint32(at, n % 2 ** 32, true);
  v.setUint32(at + 4, Math.floor(n / 2 ** 32), true);
}
const get64 = (v: DataView, at: number) => v.getUint32(at, true) + v.getUint32(at + 4, true) * 2 ** 32;

/** The time and date as MS-DOS keeps them, in the zip's local time: the UTC clock of `at`. */
function dosTime(at: Date): { time: number; date: number } {
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((Math.max(1980, at.getUTCFullYear()) - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

interface Written {
  name: Uint8Array;
  crc: number;
  size: number;
  compressed: number;
  method: 0 | 8;
  offset: number;
}

/**
 * A zip written in order, each piece passed to `write` as it is made: a file's header and its data, then the central
 * directory. A file starting past 4 GiB (`zip64Above`, smaller in tests) is found through ZIP64 records, which every
 * current unzip tool reads. One file must stay under 4 GiB, which a photo does.
 */
export class ZipWriter {
  private offset = 0;
  private readonly entries: Written[] = [];
  private readonly time: { time: number; date: number };
  private readonly limit: number;

  constructor(
    private readonly write: (bytes: Uint8Array) => Promise<void> | void,
    opts: { at?: Date; zip64Above?: number } = {},
  ) {
    this.time = dosTime(opts.at ?? new Date());
    this.limit = opts.zip64Above ?? MAX32;
  }

  /** Add a file: deflated when that makes it smaller (the tables), kept as it is when not (a JPEG, or `store`). */
  async add(name: string, data: Uint8Array, store = false): Promise<void> {
    if (data.length >= MAX32) throw new Error(t("core.backup.tooLarge", { file: name }));
    let body = data;
    let method: 0 | 8 = 0;
    if (!store) {
      const packed = deflateSync(data, { level: 6 });
      if (packed.length < data.length) [body, method] = [packed, 8];
    }
    const e: Written = { name: new TextEncoder().encode(name), crc: crc32(data), size: data.length, compressed: body.length, method, offset: this.offset };
    const header = new Uint8Array(30 + e.name.length);
    const v = new DataView(header.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x0800, true); // names in UTF-8
    v.setUint16(8, method, true);
    v.setUint16(10, this.time.time, true);
    v.setUint16(12, this.time.date, true);
    v.setUint32(14, e.crc, true);
    v.setUint32(18, e.compressed, true);
    v.setUint32(22, e.size, true);
    v.setUint16(26, e.name.length, true);
    header.set(e.name, 30);
    await this.write(header);
    await this.write(body);
    this.offset += header.length + body.length;
    this.entries.push(e);
  }

  /** The central directory and the end records. Returns the zip's size in bytes. */
  async end(): Promise<number> {
    const start = this.offset;
    const parts: Uint8Array[] = [];
    for (const e of this.entries) {
      const far = e.offset >= this.limit;
      const entry = new Uint8Array(46 + e.name.length + (far ? 12 : 0));
      const v = new DataView(entry.buffer);
      v.setUint32(0, 0x02014b50, true);
      v.setUint16(4, far ? 45 : 20, true);
      v.setUint16(6, far ? 45 : 20, true);
      v.setUint16(8, 0x0800, true);
      v.setUint16(10, e.method, true);
      v.setUint16(12, this.time.time, true);
      v.setUint16(14, this.time.date, true);
      v.setUint32(16, e.crc, true);
      v.setUint32(20, e.compressed, true);
      v.setUint32(24, e.size, true);
      v.setUint16(28, e.name.length, true);
      v.setUint16(30, far ? 12 : 0, true);
      v.setUint32(42, far ? MAX32 : e.offset, true);
      entry.set(e.name, 46);
      if (far) {
        // The ZIP64 extra field holds only the value that did not fit: the header's offset.
        const x = 46 + e.name.length;
        v.setUint16(x, 0x0001, true);
        v.setUint16(x + 2, 8, true);
        set64(v, x + 4, e.offset);
      }
      parts.push(entry);
    }
    const size = parts.reduce((n, p) => n + p.length, 0);
    const far = start >= this.limit || size >= this.limit || this.entries.length >= MAX16;
    if (far) {
      const record = new Uint8Array(56 + 20);
      const v = new DataView(record.buffer);
      v.setUint32(0, 0x06064b50, true);
      set64(v, 4, 44);
      v.setUint16(12, 45, true);
      v.setUint16(14, 45, true);
      set64(v, 24, this.entries.length);
      set64(v, 32, this.entries.length);
      set64(v, 40, size);
      set64(v, 48, start);
      // The locator, right after: where the ZIP64 end record starts.
      v.setUint32(56, 0x07064b50, true);
      set64(v, 64, start + size);
      v.setUint32(72, 1, true);
      parts.push(record);
    }
    const last = new Uint8Array(22);
    const v = new DataView(last.buffer);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, far ? MAX16 : this.entries.length, true);
    v.setUint16(10, far ? MAX16 : this.entries.length, true);
    v.setUint32(12, far ? MAX32 : size, true);
    v.setUint32(16, far ? MAX32 : start, true);
    parts.push(last);
    for (const p of parts) await this.write(p);
    this.offset += parts.reduce((n, p) => n + p.length, 0);
    return this.offset;
  }
}

/** A file in a zip, as its central directory has it. */
export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  /** Where its local header starts. */
  offset: number;
}

/** Bytes of a zip from `offset`, `length` long: a slice of a file, read when asked. */
export type ZipReader = (offset: number, length: number) => Promise<Uint8Array>;

/** The files of a zip of `size` bytes, read from its end: the end record, ZIP64's where there is one, then the directory. */
export async function zipEntries(read: ZipReader, size: number): Promise<ZipEntry[]> {
  const tailLength = Math.min(size, 22 + MAX16 + 20);
  const tail = await read(size - tailLength, tailLength);
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error(t("core.backup.notZip"));
  let count = tv.getUint16(end + 10, true);
  let dirSize = tv.getUint32(end + 12, true);
  let dirStart = tv.getUint32(end + 16, true);
  if ((count === MAX16 || dirSize === MAX32 || dirStart === MAX32) && end >= 20 && tv.getUint32(end - 20, true) === 0x07064b50) {
    const at = get64(tv, end - 20 + 8);
    const record = await read(at, 56);
    const rv = new DataView(record.buffer, record.byteOffset, record.byteLength);
    if (rv.getUint32(0, true) !== 0x06064b50) throw new Error(t("core.backup.damaged"));
    count = get64(rv, 32);
    dirSize = get64(rv, 40);
    dirStart = get64(rv, 48);
  }
  const dir = await read(dirStart, dirSize);
  const v = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const out: ZipEntry[] = [];
  const names = new TextDecoder();
  for (let at = 0, n = 0; n < count && at + 46 <= dir.length; n++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error(t("core.backup.damaged"));
    const nameLength = v.getUint16(at + 28, true);
    const extraLength = v.getUint16(at + 30, true);
    const commentLength = v.getUint16(at + 32, true);
    const e: ZipEntry = {
      name: names.decode(dir.subarray(at + 46, at + 46 + nameLength)),
      method: v.getUint16(at + 10, true),
      crc: v.getUint32(at + 16, true),
      compressed: v.getUint32(at + 20, true),
      size: v.getUint32(at + 24, true),
      offset: v.getUint32(at + 42, true),
    };
    // A ZIP64 extra field holds, in this order, each of these that did not fit in 32 bits.
    for (let x = at + 46 + nameLength; x + 4 <= at + 46 + nameLength + extraLength; ) {
      const id = v.getUint16(x, true);
      const length = v.getUint16(x + 2, true);
      if (id === 0x0001) {
        let f = x + 4;
        if (e.size === MAX32) (e.size = get64(v, f)), (f += 8);
        if (e.compressed === MAX32) (e.compressed = get64(v, f)), (f += 8);
        if (e.offset === MAX32) e.offset = get64(v, f);
      }
      x += 4 + length;
    }
    out.push(e);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

/** One file's bytes, inflated, checked against its CRC. */
export async function zipEntryData(read: ZipReader, e: ZipEntry): Promise<Uint8Array> {
  const header = await read(e.offset, 30);
  const v = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (v.getUint32(0, true) !== 0x04034b50) throw new Error(t("core.backup.fileDamaged", { file: e.name }));
  const start = e.offset + 30 + v.getUint16(26, true) + v.getUint16(28, true);
  const body = await read(start, e.compressed);
  const data = e.method === 8 ? inflateSync(body) : e.method === 0 ? body : null;
  if (!data || crc32(data) !== e.crc) throw new Error(t("core.backup.fileDamaged", { file: e.name }));
  return data;
}

/** A reader over bytes held in memory, for a small zip and for tests. */
export const bytesReader =
  (data: Uint8Array): ZipReader =>
  async (offset, length) =>
    data.subarray(offset, offset + length);
