// One command at a time writes the log from this computer (docs/34, "Writing the log from the command line"). Every run
// edits with this computer's one device id, so two runs at once would be two copies of the log under one id: each could
// make a version of a row with the same name and different values (updatedAt to the second, device, rev), which sync
// takes for one version, and both would write data/private/cli-sync.json. The lock is a file holding the process id,
// held until the process exits. One left by a process that has gone is taken over.

import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { privatePath } from "./paths.ts";

const LOCK = () => privatePath("cli-write.lock");
const POLL_MS = 500;
/** How long a new lock is left before it is read back, so that two processes that both took over a lock left by one that went see which of them holds it. */
const SETTLE_MS = 50;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function holder(): number | null {
  try {
    const pid = Number(readFileSync(LOCK(), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists and belongs to someone else.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

let held = false;

function release() {
  if (!held) return;
  held = false;
  try {
    if (holder() === process.pid) unlinkSync(LOCK());
  } catch {
    // Gone already.
  }
}

/** Hold the lock for writing the log, waiting while another process holds it. `waiting` hears that process's id once. */
export async function holdWriteLock(waiting: (pid: number) => void = () => {}): Promise<void> {
  if (held && holder() === process.pid) return;
  let told = false;
  for (;;) {
    try {
      mkdirSync(dirname(LOCK()), { recursive: true });
      writeFileSync(LOCK(), `${process.pid}\n`, { flag: "wx", mode: 0o600 });
      await sleep(SETTLE_MS);
      if (holder() === process.pid) {
        if (!held) process.once("exit", release);
        held = true;
        return;
      }
      continue;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const pid = holder();
    if (pid === process.pid) {
      if (!held) process.once("exit", release);
      held = true;
      return;
    }
    // Left by a process that has gone (stopped with Ctrl-C, or the computer restarted), or not readable: taken over.
    if (pid === null || !running(pid)) {
      try {
        unlinkSync(LOCK());
      } catch {
        // Another process took it over first.
      }
      continue;
    }
    if (!told) {
      told = true;
      waiting(pid);
    }
    await sleep(POLL_MS);
  }
}

/** Give the lock back before the process exits (tests). */
export function releaseWriteLock(): void {
  release();
}
