// The facts Touchdown reads from a JPEG's metadata (docs/25, "touchdown photos DIR" and "Viewing"): when it was taken,
// the offset from UTC the camera recorded, its orientation, whether it holds a location (never where), and what the
// viewer's details show: the camera and lens, the focal length and exposure, and who took it. Read in the browser and
// in the CLI alike, so no library: Exif is a TIFF structure in the JPEG's APP1 segment.

export interface PhotoFacts {
  /** The camera's clock when the photo was taken, "2026-08-30T11:12:36", or null. */
  localTime: string | null;
  /** The offset from UTC the camera recorded with it, "-04:00", or null. */
  offset: string | null;
  /** Exif orientation, 1 (upright) to 8. */
  orientation: number;
  /** Whether the file says where it was taken (Exif GPS or XMP). */
  hasLocation: boolean;
  /** The camera's model ("ILCE-7M4"), or null. */
  camera: string | null;
  /** Its maker ("SONY"), or null. */
  make: string | null;
  /** The lens ("FE 200-600mm F5.6-6.3 G OSS"), or null. */
  lens: string | null;
  /** In millimetres, and as on a 35 mm camera when the camera says. */
  focalLength: number | null;
  focal35: number | null;
  /** The f-number (8 for f/8). */
  aperture: number | null;
  /** The exposure time in seconds (0.001 for 1/1000 s). */
  exposure: number | null;
  iso: number | null;
  /** Who took it, and the copyright line, as the photo software wrote them. */
  artist: string | null;
  copyright: string | null;
}

const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif\0\0"
const XMP = "http://ns.adobe.com/xap/1.0/\0";

/** The photo's facts, from the JPEG's bytes. A file that is not a JPEG, or has no Exif, gives empty facts. */
export function readPhotoFacts(bytes: Uint8Array): PhotoFacts {
  const facts: PhotoFacts = { localTime: null, offset: null, orientation: 1, hasLocation: false, camera: null, make: null, lens: null, focalLength: null, focal35: null, aperture: null, exposure: null, iso: null, artist: null, copyright: null };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return facts;
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    // Start of scan: the metadata is all before it.
    if (marker === 0xda) break;
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    const start = at + 4;
    const end = Math.min(bytes.length, at + 2 + length);
    if (marker === 0xe1) {
      if (EXIF.every((b, i) => bytes[start + i] === b)) readTiff(bytes.subarray(start + 6, end), facts);
      else if (startsWith(bytes, start, XMP) && /GPSLatitude/.test(text(bytes.subarray(start, end)))) facts.hasLocation = true;
    }
    at = at + 2 + length;
  }
  return facts;
}

/** The photo's time as stored: its clock time with the camera's offset, else with the place's offset, else null. */
export function photoTakenAt(facts: PhotoFacts, placeOffset?: string | null): string | null {
  const offset = facts.offset ?? placeOffset ?? null;
  return facts.localTime && offset ? `${facts.localTime}${offset}` : null;
}

function readTiff(t: Uint8Array, facts: PhotoFacts) {
  if (t.length < 8) return;
  const little = t[0] === 0x49 && t[1] === 0x49;
  if (!little && !(t[0] === 0x4d && t[1] === 0x4d)) return;
  const u16 = (o: number) => (o + 2 > t.length ? 0 : little ? t[o]! | (t[o + 1]! << 8) : (t[o]! << 8) | t[o + 1]!);
  const u32 = (o: number) => (o + 4 > t.length ? 0 : little ? (t[o]! | (t[o + 1]! << 8) | (t[o + 2]! << 16)) + t[o + 3]! * 0x1000000 : t[o]! * 0x1000000 + ((t[o + 1]! << 16) | (t[o + 2]! << 8) | t[o + 3]!));
  /** The entries of the IFD at `o`: tag → [type, count, offset of the value]. */
  const ifd = (o: number) => {
    const out = new Map<number, [number, number, number]>();
    if (!o || o + 2 > t.length) return out;
    const n = u16(o);
    for (let i = 0; i < n; i++) {
      const e = o + 2 + i * 12;
      if (e + 12 > t.length) break;
      const type = u16(e + 2);
      const count = u32(e + 4);
      const size = ([0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8][type] ?? 1) * count;
      out.set(u16(e), [type, count, size <= 4 ? e + 8 : u32(e + 8)]);
    }
    return out;
  };
  const ascii = (entry: [number, number, number] | undefined) => {
    if (!entry || entry[0] !== 2) return null;
    const [, count, o] = entry;
    const s = text(t.subarray(o, Math.min(t.length, o + count))).replace(/\0.*$/s, "").trim();
    return s || null;
  };
  /** A RATIONAL's value (type 5), or a SHORT's or a LONG's (3, 4). */
  const number = (entry: [number, number, number] | undefined) => {
    if (!entry) return null;
    const [type, , o] = entry;
    if (type === 3) return u16(o) || null;
    if (type === 4) return u32(o) || null;
    if (type !== 5) return null;
    const den = u32(o + 4);
    return den ? u32(o) / den : null;
  };
  const ifd0 = ifd(u32(4));
  const orientation = ifd0.get(0x0112);
  if (orientation) facts.orientation = u16(orientation[2]) || 1;
  facts.camera = ascii(ifd0.get(0x0110));
  facts.make = ascii(ifd0.get(0x010f));
  facts.artist = ascii(ifd0.get(0x013b));
  facts.copyright = ascii(ifd0.get(0x8298));
  const exif = ifd(ifd0.has(0x8769) ? u32(ifd0.get(0x8769)![2]) : 0);
  facts.lens = ascii(exif.get(0xa434));
  facts.focalLength = number(exif.get(0x920a));
  facts.focal35 = number(exif.get(0xa405));
  facts.aperture = number(exif.get(0x829d));
  facts.exposure = number(exif.get(0x829a));
  facts.iso = number(exif.get(0x8827)) ?? number(exif.get(0x8833));
  const original = ascii(exif.get(0x9003)) ?? ascii(ifd0.get(0x0132));
  const m = original && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(original);
  if (m) facts.localTime = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const offset = ascii(exif.get(0x9011));
  if (offset && /^[+-]\d{2}:\d{2}$/.test(offset)) facts.offset = offset;
  if (ifd0.has(0x8825)) {
    const gps = ifd(u32(ifd0.get(0x8825)![2]));
    if (gps.has(0x0002) && gps.has(0x0004)) facts.hasLocation = true;
  }
}

function startsWith(bytes: Uint8Array, at: number, s: string): boolean {
  for (let i = 0; i < s.length; i++) if (bytes[at + i] !== s.charCodeAt(i)) return false;
  return true;
}

function text(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}
