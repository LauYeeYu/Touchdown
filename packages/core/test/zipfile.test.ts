import { describe, expect, it } from "vitest";
import { strToU8, unzipSync } from "fflate";
import { bytesReader, crc32, ZipWriter, zipEntries, zipEntryData } from "../src/index.ts";

// Every registration and date here is made up.

/** A zip made by ZipWriter, in memory. */
async function made(files: [string, Uint8Array, boolean?][], zip64Above?: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const zip = new ZipWriter((b) => void parts.push(b.slice()), { at: new Date(Date.UTC(2026, 2, 14, 9, 30)), zip64Above });
  for (const [name, data, store] of files) await zip.add(name, data, store);
  const size = await zip.end();
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) out.set(p, (at += p.length) - p.length);
  return out;
}

describe("zip files of any size", () => {
  const text = strToU8("a table, a table, a table, a table\n".repeat(50));
  const jpeg = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7919) % 251);

  it("keeps the CRC-32 every zip tool checks, in one go or in parts", () => {
    expect(crc32(strToU8("123456789"))).toBe(0xcbf43926);
    expect(crc32(strToU8("6789"), crc32(strToU8("12345")))).toBe(0xcbf43926);
  });

  it("writes a zip fflate reads, the tables deflated and a photo kept as it is, and reads it back by parts", async () => {
    const zip = await made([["Touchdown/tables/sightings.json", text], ["Touchdown/photos/a.jpg", jpeg, true]]);
    expect(unzipSync(zip)).toEqual({ "Touchdown/tables/sightings.json": text, "Touchdown/photos/a.jpg": jpeg });
    const entries = await zipEntries(bytesReader(zip), zip.length);
    expect(entries.map((e) => [e.name, e.method, e.size])).toEqual([["Touchdown/tables/sightings.json", 8, text.length], ["Touchdown/photos/a.jpg", 0, jpeg.length]]);
    expect(await zipEntryData(bytesReader(zip), entries[1]!)).toEqual(jpeg);
  });

  it("finds the files past 4 GiB through the ZIP64 records", async () => {
    // Every file counted as past the limit, as each one after the first 4 GiB of a large backup is.
    const zip = await made([["one.json", text], ["two.jpg", jpeg, true]], 0);
    const entries = await zipEntries(bytesReader(zip), zip.length);
    expect(entries.map((e) => e.name)).toEqual(["one.json", "two.jpg"]);
    expect(await zipEntryData(bytesReader(zip), entries[0]!)).toEqual(text);
    expect(await zipEntryData(bytesReader(zip), entries[1]!)).toEqual(jpeg);
  });

  it("refuses a file that is not a zip, and one whose data was damaged", async () => {
    await expect(zipEntries(bytesReader(text), text.length)).rejects.toThrow("This is not a zip file");
    const zip = await made([["two.jpg", jpeg, true]]);
    const entries = await zipEntries(bytesReader(zip), zip.length);
    zip[40] = zip[40]! ^ 0xff;
    await expect(zipEntryData(bytesReader(zip), entries[0]!)).rejects.toThrow("two.jpg in the zip file is damaged");
  });
});
