import { describe, expect, it } from "vitest";
import { batchesOf } from "../src/photos.ts";

// Made-up times.
const at = (day: string, hms: string) => ({ takenAt: `${day}T${hms}-04:00` });

describe("the agent's calls for photos", () => {
  it("keeps a burst together, splits a long one, shares a call between short ones, and never mixes days", () => {
    const burst = Array.from({ length: 10 }, (_, i) => at("2026-03-14", `10:00:${String(i * 2).padStart(2, "0")}`));
    const later = [at("2026-03-14", "11:00:00"), at("2026-03-14", "11:00:05")];
    const lone = at("2026-03-14", "12:00:00");
    const nextDay = at("2026-03-15", "09:00:00");
    const calls = batchesOf([nextDay, lone, ...later, ...burst]);
    expect(calls.map((c) => c.length)).toEqual([8, 5, 1]);
    // The long burst's last two frames, then the next two short bursts, in one call.
    expect(calls[1]).toEqual([burst[8], burst[9], ...later, lone]);
    expect(calls[2]).toEqual([nextDay]);
  });
});
