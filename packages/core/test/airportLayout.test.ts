// An airport's layout as words (docs/31, "Airports"; docs/34): its runways where it is now, and its terminals. The
// runways and terminals here are made up, at the fixtures' airports.

import { describe, expect, it } from "vitest";
import { airportLayout, runwaysHere } from "../src/view/index.ts";
import type { Runway } from "../src/index.ts";
import { ref } from "./fixtures.ts";

const runway = (airportId: string, le: string, he: string, [lat, lon]: [number, number], widthFt: number | null = 150): Runway => ({ airportId, leIdent: le, leLat: lat, leLon: lon - 0.02, heIdent: he, heLat: lat, heLon: lon + 0.02, widthFt });

describe("an airport's layout", () => {
  const near = runway("ap_egll", "09R", "27L", [51.465, -0.46]);
  const north = runway("ap_egll", "09L", "27R", [51.478, -0.46], null);
  // An earlier site's runway, 30 km away, kept under the same id, and another airport's.
  const away = runway("ap_egll", "13", "31", [51.7, -0.46]);
  const other = runway("ap_kjfk", "04L", "22R", [40.64, -73.78]);

  it("has the runways of the airport where it is now", () => {
    expect(runwaysHere(ref, "ap_egll", [near, north, away, other])).toEqual([near, north]);
  });

  it("gives each runway's length between its ends and its width, in metres or in feet", () => {
    const m = airportLayout(ref, "ap_egll", [near, north, away], [], "km");
    expect(m.runways.map((r) => r.name)).toEqual(["09L/27R", "09R/27L"]);
    expect(m.runways[1]).toMatchObject({ lengthM: 2770, widthM: 46, length: "2,770 m", width: "46 m" });
    expect(m.runways[0]!.width).toBeNull();
    expect(airportLayout(ref, "ap_egll", [near], [], "mi").runways[0]).toMatchObject({ length: "9,090 ft", width: "150 ft" });
  });

  it("names each building once, a bare number as T and the number, its terminals apart from its satellites and piers", () => {
    const parts = [
      { airportId: "ap_egll", kind: "terminal" as const, ref: "5" },
      { airportId: "ap_egll", kind: "terminal" as const, ref: "5" },
      { airportId: "ap_egll", kind: "terminal" as const, ref: "Royal Suite" },
      { airportId: "ap_egll", kind: "terminal" as const, ref: null },
      { airportId: "ap_egll", kind: "apron" as const, ref: "2" },
      { airportId: "ap_kjfk", kind: "terminal" as const, ref: "4" },
      { airportId: "ap_egll", kind: "satellite" as const, ref: "T5B" },
      { airportId: "ap_egll", kind: "pier" as const, ref: "Pier 6" },
    ];
    expect(airportLayout(ref, "ap_egll", [], parts)).toMatchObject({ terminals: ["Royal Suite", "T5"], satellites: ["T5B"], piers: ["Pier 6"] });
  });
});
