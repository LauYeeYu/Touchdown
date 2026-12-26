import { describe, expect, it } from "vitest";
import { flightWhen } from "./flightText.ts";

describe("when a flight flew, for its lead sentence", () => {
  it("lands an evening flight in the small hours after midnight, that same night", () => {
    expect(flightWhen("2024-08-20T19:10+08:00", "2024-08-21T00:35+08:00", 325)).toEqual({ kind: "evening", landing: "afterMidnight", landingPart: "night", days: 1 });
  });

  it("calls a flight overnight when it lands the next morning, not early enough for a red-eye", () => {
    expect(flightWhen("2024-05-01T20:00+01:00", "2024-05-02T10:30+08:00", 450)).toMatchObject({ kind: "overnight", landing: "nextDay", landingPart: "morning" });
  });

  it("calls a red-eye a red-eye, also when it lands before five in the morning", () => {
    expect(flightWhen("2024-05-01T22:30-07:00", "2024-05-02T06:45-04:00", 315)).toMatchObject({ kind: "redEye", landing: "nextDay", landingPart: "morning" });
    expect(flightWhen("2024-05-01T21:20-07:00", "2024-05-02T04:40-04:00", 260)).toMatchObject({ kind: "redEye", landing: "afterMidnight", landingPart: "night" });
  });

  it("calls a flight east a red-eye when it takes off late in the evening where it lands", () => {
    expect(flightWhen("2024-05-01T18:10-04:00", "2024-05-02T07:20+02:00", 430)).toMatchObject({ kind: "redEye", landing: "nextDay", landingPart: "morning" });
  });

  it("calls a flight of 10 hours or more overnight or long-haul, not a red-eye", () => {
    expect(flightWhen("2024-07-01T23:40+09:00", "2024-07-02T05:10+01:00", 810)).toMatchObject({ kind: "overnight", landing: "nextDay" });
    expect(flightWhen("2024-07-02T00:20+09:00", "2024-07-02T06:30+01:00", 850)).toMatchObject({ kind: "longHaul", landing: "sameDay" });
  });

  it("keeps a long-haul flight long-haul when it lands after midnight", () => {
    expect(flightWhen("2024-03-01T10:00+00:00", "2024-03-02T02:00+05:00", 660)).toMatchObject({ kind: "longHaul", landing: "afterMidnight" });
  });

  it("lands a flight that took off in the small hours the same day", () => {
    expect(flightWhen("2024-06-01T01:00+01:00", "2024-06-01T03:00+01:00", 120)).toMatchObject({ kind: "night", landing: "sameDay" });
  });

  it("counts the days of a landing two days on by the local calendar", () => {
    expect(flightWhen("2024-06-01T23:30-10:00", "2024-06-03T05:30+12:00", 480)).toMatchObject({ kind: "redEye", landing: "later", days: 2 });
  });

  it("says nothing of a landing without its time", () => {
    expect(flightWhen("2024-06-01T08:00+01:00", null, null)).toEqual({ kind: "morning", landing: "none", landingPart: "", days: 0 });
  });
});
