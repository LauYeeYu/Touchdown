import { describe, expect, it } from "vitest";
import { RefIndex, saveFlight, saveSighting, Store } from "@touchdown/core";
import { loadRefTables } from "@touchdown/refdata";
import { answerFor, pickFor } from "../src/photoReview.ts";

// Every registration and date here is made up.

describe("the photo review's answers at the terminal", () => {
  const ref = new RefIndex(loadRefTables());
  const store = new Store({ deviceId: "dev_test" });
  const a = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
  const b = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
  saveSighting(store, ref, { seenOn: "2026-03-15", registrationRaw: "N789EF", airportRaw: "BOS" });
  const proposals = new Map([["new:N555ZZ|2026-03-14", { registration: "N555ZZ", date: "2026-03-14", airport: "BOS", operator: null, typeCode: null, model: null }]]);
  const resolve = (r: string) => pickFor(store, proposals, "2026-03-14", r);

  it("finds a registration among that day's records and the new sightings offered, in any case", () => {
    expect(resolve("n123ab")).toBe(`sightings:${a.id}`);
    expect(resolve("N555ZZ")).toBe("new:N555ZZ|2026-03-14");
    expect(resolve("N789EF")).toBeNull();
  });

  it("takes the registration read to the correction offered for a sighting typed one keystroke off it", () => {
    const fixes = new Map([[`fix:${b.id}|new:N555ZZ|2026-03-14`, { sightingId: b.id, was: "N456CD", proposal: proposals.get("new:N555ZZ|2026-03-14")! }]]);
    expect(pickFor(store, proposals, "2026-03-14", "N555ZZ", fixes)).toBe(`fix:${b.id}|new:N555ZZ|2026-03-14`);
    // The sighting as it is now is still there to choose by its own registration.
    expect(pickFor(store, proposals, "2026-03-14", "N456CD", fixes)).toBe(`sightings:${b.id}`);
  });

  it("finds a flight near the photo's time, of the day before or after, when the photo's time is given", () => {
    const f = saveFlight(store, ref, { scheduledDate: "2026-03-16", flightNumber: "XY101", fromRaw: "PVG", toRaw: "FRA", registrationRaw: "D-AXYZ", takeoffAt: "2026-03-16T00:10+08:00", landingAt: "2026-03-16T06:30+01:00" }).row;
    expect(pickFor(store, proposals, "2026-03-15", "D-AXYZ")).toBeNull();
    expect(pickFor(store, proposals, "2026-03-15", "D-AXYZ", undefined, "2026-03-15T23:30:00+08:00")).toBe(`flights:${f.id}`);
  });

  it("keeps the choice on Enter, leaves out on -, waits on ?, adds those seen on +, and takes registrations", () => {
    const d = { out: false, picks: [`sightings:${a.id}`] };
    const seen = [`sightings:${b.id}`];
    expect(answerFor("", d, seen, resolve)).toBe(d);
    expect(answerFor("-", d, seen, resolve)).toEqual({ out: true, picks: [] });
    expect(answerFor("?", d, seen, resolve)).toEqual({ out: false, picks: [] });
    expect(answerFor("+", d, seen, resolve)).toEqual({ out: false, picks: [`sightings:${a.id}`, `sightings:${b.id}`] });
    expect(answerFor("N456CD, N555ZZ", d, seen, resolve)).toEqual({ out: false, picks: [`sightings:${b.id}`, "new:N555ZZ|2026-03-14"] });
    expect(answerFor("N456CD N999XX", d, seen, resolve)).toEqual({ unknown: ["N999XX"] });
  });
});
