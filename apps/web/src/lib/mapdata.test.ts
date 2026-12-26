import { describe, expect, it } from "vitest";
import { overviewTrack, type TrackPoint } from "./mapdata.ts";

// A made-up track: 600 positions along the equator, 2 km and 10 seconds apart, from an airport at 0°, 0°.
const track: TrackPoint[] = Array.from({ length: 600 }, (_, i) => ({ at: [i * 0.018, 0], t: 1_700_000_000 + i * 10 }));
const from: [number, number] = [0, 0];
const to: [number, number] = [600 * 0.018, 0];

describe("a track on an overview", () => {
  it("is cut to its points, and reads every point again once when asked for in full", () => {
    let reads = 0;
    const marks = overviewTrack(track, from, to, 40, () => (reads++, track));
    expect(marks.line.flat()).toHaveLength(40);
    expect(reads).toBe(0);
    expect(marks.detail?.()).toEqual([track.map((p) => p.at)]);
    marks.detail?.();
    expect(reads).toBe(1);
  });

  it("has nothing more to read when nothing was cut", () => {
    expect(overviewTrack(track, from, to, 1000, () => track).detail).toBeUndefined();
  });
});
