// What became of a file the inbox held (docs/21, "What became of a file"): still waiting, imported, imported in part,
// imported and undone, or gone without an import. Worked out from whether the inbox still has it and the imports the
// log records by its file name, so an agent can tell whether the user's review has brought a file in.

import type { ImportBatch } from "../schema/tables.ts";

/**
 * - `waiting`: in the inbox, never imported.
 * - `partly`: imported, and still in the inbox with what the review left (photos still to place).
 * - `imported`: imported, and gone from the inbox.
 * - `undone`: imported, and every import of it undone since.
 * - `gone`: not in the inbox, and the log has no import of it: discarded at the review, removed, or never in this inbox.
 */
export type InboxFileStatus = "waiting" | "partly" | "imported" | "undone" | "gone";

/** One import of the file, as the Import page's history lists it. */
export interface InboxFileImport {
  id: string;
  at: string | null;
  rows: number;
  undone: boolean;
}

export interface InboxFileState {
  name: string;
  status: InboxFileStatus;
  inInbox: boolean;
  /** Of a file still in the inbox, how many of its items are not in the log yet, when that is known. */
  waiting: number | null;
  /** Its imports, the latest first. */
  imports: InboxFileImport[];
}

export function inboxFileState(name: string, inInbox: boolean, waiting: number | null, batches: readonly ImportBatch[]): InboxFileState {
  const imports = batches
    .filter((b) => b.fileName === name)
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
    .map((b) => ({ id: b.id, at: b.createdAt, rows: b.rowsAccepted ?? 0, undone: b.status === "undone" }));
  const kept = imports.some((i) => !i.undone);
  const status: InboxFileStatus = inInbox ? (kept ? "partly" : "waiting") : kept ? "imported" : imports.length ? "undone" : "gone";
  return { name, status, inInbox, waiting: inInbox ? waiting : null, imports };
}
