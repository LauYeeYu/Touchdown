import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// The command line keeps its files in data/private/; here, in a folder of the test's own.
const dir = mkdtempSync(join(tmpdir(), "touchdown-lock-"));
process.env.TOUCHDOWN_PRIVATE_DIR = dir;
const { holdWriteLock, releaseWriteLock } = await import("../src/writeLock.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const LOCK = join(dir, "cli-write.lock");

/** The id of a process that has exited. */
function goneProcess(): number {
  const r = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  return Number(r.stdout);
}

describe("one command at a time writes the log", () => {
  it("is held by this process until it gives it back, and held again at once", async () => {
    await holdWriteLock();
    expect(readFileSync(LOCK, "utf8").trim()).toBe(String(process.pid));
    await holdWriteLock();
    releaseWriteLock();
    expect(existsSync(LOCK)).toBe(false);
  });

  it("waits while another running process holds it, and says so once", async () => {
    // The process that started this test is running, and is not this one.
    writeFileSync(LOCK, `${process.ppid}\n`);
    const heard: number[] = [];
    let holding = false;
    const held = holdWriteLock((pid) => heard.push(pid)).then(() => (holding = true));
    await new Promise((r) => setTimeout(r, 1200));
    expect(holding).toBe(false);
    expect(heard).toEqual([process.ppid]);
    unlinkSync(LOCK);
    await held;
    expect(readFileSync(LOCK, "utf8").trim()).toBe(String(process.pid));
    releaseWriteLock();
  });

  it("takes over a lock left by a process that has gone", async () => {
    writeFileSync(LOCK, `${goneProcess()}\n`);
    const heard: number[] = [];
    await holdWriteLock((pid) => heard.push(pid));
    expect(heard).toEqual([]);
    expect(readFileSync(LOCK, "utf8").trim()).toBe(String(process.pid));
    releaseWriteLock();
  });
});
