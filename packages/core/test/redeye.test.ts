// A red-eye, as the Red-eye stamp and a flight's sentence count one (docs/24, "Stamps"). Every time here is made up.

import { describe, expect, it } from "vitest";
import { redEye } from "../src/index.ts";

describe("a red-eye", () => {
  it("takes off late in the evening and lands in the early morning, before five too", () => {
    expect(redEye("2025-06-03T22:10-07:00", "2025-06-04T06:30-04:00")).toBe(true);
    expect(redEye("2025-06-03T21:20-07:00", "2025-06-04T04:40-04:00")).toBe(true);
    expect(redEye("2025-06-04T00:40-10:00", "2025-06-04T07:10-07:00")).toBe(true);
  });

  it("takes off late in the evening where it lands, as a flight east across the Atlantic does", () => {
    // 18:10 in Boston is 00:10 in Amsterdam.
    expect(redEye("2025-06-07T18:10-04:00", "2025-06-08T07:20+02:00")).toBe(true);
    // 13:00 in Boston is 19:00 in Dublin: an afternoon flight at both ends.
    expect(redEye("2025-06-08T13:00-04:00", "2025-06-09T01:00+01:00")).toBe(false);
  });

  it("lands before 10:00, after 3 hours or more and less than 10", () => {
    expect(redEye("2025-06-01T22:10-04:00", "2025-06-02T10:20+01:00")).toBe(false);
    expect(redEye("2025-06-02T23:00-04:00", "2025-06-03T00:30-05:00")).toBe(false);
    expect(redEye("2025-06-02T23:40+09:00", "2025-06-03T05:10+01:00")).toBe(false);
  });

  it("needs both times", () => {
    expect(redEye("2025-06-03T22:10-07:00", null)).toBe(false);
    expect(redEye(null, "2025-06-04T06:30-04:00")).toBe(false);
  });
});
