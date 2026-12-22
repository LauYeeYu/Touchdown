import { describe, expect, it } from "vitest";
import type { ImportBatch } from "../src/index.ts";
import { inboxFileState } from "../src/view/index.ts";

// Made-up file names, times and ids.
const batch = (fileName: string, createdAt: string, rows: number, status: "committed" | "undone" = "committed") => ({ id: `b-${createdAt}`, fileName, createdAt, rowsAccepted: rows, status }) as unknown as ImportBatch;

describe("what became of an inbox file", () => {
  it("tells a file still waiting, imported, imported in part, undone, or gone without an import", () => {
    const batches = [batch("photos-1.json", "2026-03-14T20:01Z", 3), batch("edit-1.json", "2026-03-14T21:00Z", 2, "undone"), batch("photos-1.json", "2026-03-15T08:00Z", 1)];
    expect(inboxFileState("add-1.json", true, 4, batches)).toEqual({ name: "add-1.json", status: "waiting", inInbox: true, waiting: 4, imports: [] });
    // Two imports of one photos file, the latest first.
    expect(inboxFileState("photos-1.json", false, null, batches)).toMatchObject({ status: "imported", imports: [{ at: "2026-03-15T08:00Z", rows: 1, undone: false }, { at: "2026-03-14T20:01Z", rows: 3 }] });
    expect(inboxFileState("photos-1.json", true, 2, batches)).toMatchObject({ status: "partly", waiting: 2 });
    expect(inboxFileState("edit-1.json", false, null, batches)).toMatchObject({ status: "undone", imports: [{ undone: true }] });
    // Undone, and the file put back in the inbox: waiting again.
    expect(inboxFileState("edit-1.json", true, 2, batches).status).toBe("waiting");
    expect(inboxFileState("spot-1.json", false, 3, batches)).toEqual({ name: "spot-1.json", status: "gone", inInbox: false, waiting: null, imports: [] });
  });
});
