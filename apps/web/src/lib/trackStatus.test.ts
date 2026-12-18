import { describe, expect, it } from "vitest";
import { pointOnTrack, sampleAt, sampleTip, type TrackSample } from "./trackStatus.ts";

// A made-up taxi: three positions 20 s apart, on screen 100px apart, then a gap of half an hour and 300 km.
const samples: TrackSample[] = [
  { at: [-0.45, 51.47], t: 1_700_000_000, altitudeFt: 0, groundSpeedKt: 10, headingDeg: 350 },
  { at: [-0.449, 51.471], t: 1_700_000_020, altitudeFt: 0, groundSpeedKt: 20, headingDeg: 30 },
  { at: [-0.448, 51.471], t: 1_700_000_040, altitudeFt: 400, groundSpeedKt: 150, headingDeg: 90 },
  { at: [3.5, 52.5], t: 1_700_001_840, altitudeFt: 30000, groundSpeedKt: 450, headingDeg: 90 },
];
const screen: [number, number][] = [
  [0, 0],
  [100, 0],
  [200, 0],
  [900, 0],
];

describe("pointing at a flight's track", () => {
  it("finds the point between two recorded positions, not only the positions", () => {
    expect(pointOnTrack(samples, screen, 40, 6, 14)).toEqual({ i: 0, f: 0.4 });
    // Within 3px of a position along the line, the position itself.
    expect(pointOnTrack(samples, screen, 98, 5, 14)).toEqual({ i: 1, f: 0 });
    expect(pointOnTrack(samples, screen, 40, 20, 14)).toBeNull();
  });

  it("leaves the line across a gap to the gap", () => {
    expect(pointOnTrack(samples, screen, 500, 2, 14)).toBeNull();
    expect(pointOnTrack(samples, screen, 895, 2, 14)).toEqual({ i: 3, f: 0 });
  });

  it("estimates the state between two positions along the line between them", () => {
    const p = sampleAt(samples, { i: 0, f: 0.5 });
    expect(p.t).toBe(1_700_000_010);
    expect(p.groundSpeedKt).toBe(15);
    // The track turns the short way round, through north.
    expect(p.headingDeg).toBe(10);
    expect(p.at[0]).toBeCloseTo(-0.4495, 6);
    expect(sampleAt(samples, { i: 2, f: 0 })).toBe(samples[2]);
  });

  it("says when the state is an estimate, and how far apart its positions were recorded", () => {
    expect(sampleTip(samples, { i: 1, f: 0.5 }, null)).toContain("Estimated between two positions recorded 20 s apart");
    expect(sampleTip(samples, { i: 1, f: 0 }, null)).not.toContain("Estimated");
  });
});
