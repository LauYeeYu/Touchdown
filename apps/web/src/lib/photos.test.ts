import { describe, expect, it } from "vitest";
import { copySize, halvings } from "./photos.ts";

describe("copySize", () => {
  it("fits the photo inside the copy's edge, never larger", () => {
    expect(copySize({ width: 6000, height: 4000 }, "display")).toEqual([2048, 2048 * (4000 / 6000)]);
    expect(copySize({ width: 3000, height: 4000 }, "thumb")).toEqual([360, 480]);
    expect(copySize({ width: 1600, height: 1200 }, "display")).toEqual([1600, 1200]);
    expect(copySize({ width: 6000, height: 4000 }, "original")).toEqual([6000, 4000]);
  });

  it("gives 0 × 0 for a photo of no known size", () => {
    expect(copySize({ width: null, height: null }, "display")).toEqual([0, 0]);
  });
});

describe("halvings", () => {
  it("halves while the half still covers the box", () => {
    // A 2,048 px copy in a card 276 × 184 at 2x: 3.7 times over, so halved once, then 1.9 times by the browser.
    expect(halvings([2048, 1536], [276, 184], 2)).toBe(1);
    // The same card at 1x: 7.4 times over, so halved twice.
    expect(halvings([2048, 1536], [276, 184], 1)).toBe(2);
    // Exactly half covers it.
    expect(halvings([2048, 1536], [512, 384], 2)).toBe(1);
  });

  it("leaves a copy less than twice the box as it is", () => {
    expect(halvings([2048, 1536], [700, 467], 2)).toBe(0);
    expect(halvings([480, 360], [180, 120], 2)).toBe(0);
    expect(halvings([2048, 1536], [1400, 900], 2)).toBe(0);
  });

  it("covers the box's longer need, as object-fit: cover does", () => {
    // A landscape copy in a tall box: the height decides.
    expect(halvings([2048, 1536], [100, 400], 2)).toBe(0);
    expect(halvings([2048, 1536], [100, 180], 2)).toBe(2);
  });

  it("leaves the copy as it is when a size is unknown", () => {
    expect(halvings([0, 0], [276, 184], 2)).toBe(0);
    expect(halvings([2048, 1536], [0, 0], 2)).toBe(0);
  });
});
