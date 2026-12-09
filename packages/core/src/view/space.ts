// The space the log takes in its storage, as Settings and `touchdown storage` show it (docs/12, "Space used"): the
// total, and what it goes to, largest first. Sizes are in Google Drive's units, 1 GB being 1,024 MB, so the figures
// agree with what Google shows for the same files and the same account.

import { t } from "@touchdown/i18n";
import { nf, oneDecimal } from "./format.ts";

/** What the files of the Touchdown directory are for. */
export type SpacePart = "photos" | "tracks" | "log" | "backups" | "other";

/** The part each directory at the top of the Touchdown directory belongs to; the files at its top are the log's. */
const PART_OF: Record<string, SpacePart> = { "": "log", tables: "log", private: "log", tracks: "tracks", photos: "photos", backups: "backups" };

export interface SpaceParts {
  total: number;
  /** The parts that take any space, largest first, other files last. */
  parts: { part: SpacePart; bytes: number }[];
}

/** The bytes of each directory at the top of the Touchdown directory (`SpaceUsed.byDir`) put into their parts. */
export function spaceParts(byDir: Record<string, number>): SpaceParts {
  const bytes = new Map<SpacePart, number>();
  for (const [dir, n] of Object.entries(byDir)) {
    const part = PART_OF[dir] ?? "other";
    bytes.set(part, (bytes.get(part) ?? 0) + n);
  }
  const parts = [...bytes]
    .filter(([, n]) => n > 0)
    .map(([part, n]) => ({ part, bytes: n }))
    .sort((a, b) => Number(a.part === "other") - Number(b.part === "other") || b.bytes - a.bytes);
  return { total: parts.reduce((a, p) => a + p.bytes, 0), parts };
}

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;
const TB = GB * 1024;

/** "1.2 GB", "38 MB", "640 KB", "15 GB": one decimal below ten of a unit, unless it is nought. */
export function byteSize(bytes: number): string {
  const n = (v: number) => (v < 10 && Math.round(v * 10) % 10 !== 0 ? oneDecimal(v) : nf.format(Math.round(v)));
  if (bytes >= TB) return t("format.measure.tb", { n: n(bytes / TB) });
  if (bytes >= GB) return t("format.measure.gb", { n: n(bytes / GB) });
  if (bytes >= MB) return t("format.measure.mb", { n: n(bytes / MB) });
  return t("format.measure.kb", { n: nf.format(bytes ? Math.max(1, Math.round(bytes / KB)) : 0) });
}

/** A part's name: "Photos", "Daily backups". */
export const spacePartName = (part: SpacePart): string => t("view.space.part", { part });
