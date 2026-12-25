// A flight that diverted or turned back, and the flight that took the user on after it (docs/10, "Diversions"): the
// route they were booked for counts once. Every flight here is made up.

import { describe, expect, it } from "vitest";
import { againChange, applyChanges, checkAll, completingFlights, DIMENSIONS, flightStats, onwardBooking, pivot, privateOf, routeKey, saveFlight, type Flight, type FlightValues } from "../src/index.ts";
import { planChanges, routeExtensionByRoute, statsContext, type RouteExtension } from "../src/view/index.ts";
import { newStore, ref } from "./fixtures.ts";

const NOW = Date.parse("2026-06-01T12:00:00Z");
const route = DIMENSIONS.find((d) => d.id === "route")!;

/** A flown flight from the fields the form saves. */
function add(store: ReturnType<typeof newStore>, values: Partial<FlightValues>): Flight {
  return saveFlight(store, ref, values).row;
}

describe("a flight's route", () => {
  it("is the one it was booked for, wherever it landed", () => {
    const store = newStore();
    const diverted = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY201", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl" });
    const back = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY202", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_kbos" });
    expect(routeKey(diverted, ref)).toBe("BOS-SEA");
    expect(routeKey(back, ref)).toBe("BOS-SEA");
  });
});

describe("the flight that completes one that diverted or turned back", () => {
  it("is the next flight, from where it landed to where it was going", () => {
    const store = newStore();
    const diverted = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY201", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl", takeoffAt: "2026-03-01T08:00-05:00" });
    const onward = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY201", fromRaw: "ATL", toRaw: "SEA", takeoffAt: "2026-03-01T14:00-05:00" });
    // The way home, a few days later.
    add(store, { scheduledDate: "2026-03-05", flightNumber: "XY210", fromRaw: "SEA", toRaw: "BOS", takeoffAt: "2026-03-05T09:00-08:00" });
    const pairs = completingFlights(store.all("flights"));
    expect([...pairs.keys()]).toEqual([onward.id]);
    expect(pairs.get(onward.id)).toEqual({ after: diverted, first: diverted });

    // Routes count the trip there once, on the route it was booked for, and the way home on the same route.
    const fs = flightStats(store.all("flights"), statsContext(store, ref));
    expect(fs.flights).toBe(3);
    expect(fs.byRoute.items.map((x) => [x.key, x.count])).toEqual([["BOS-SEA", 2]]);
    expect(fs.routes).toEqual({ value: 1, leftOut: 0 });
    expect(fs.byRoute.leftOut).toBe(0);
  });

  it("is the flight that flew again after one turned back", () => {
    const store = newStore();
    const back = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY202", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_kbos", takeoffAt: "2026-03-01T08:00-05:00" });
    const again = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY202", fromRaw: "BOS", toRaw: "SEA", takeoffAt: "2026-03-01T12:30-05:00" });
    expect(completingFlights(store.all("flights")).get(again.id)).toEqual({ after: back, first: back });
    const fs = flightStats(store.all("flights"), statsContext(store, ref));
    expect(fs.byRoute.items.map((x) => [x.key, x.count])).toEqual([["BOS-SEA", 1]]);
    expect(fs.byRoute.leftOut).toBe(0);
  });

  it("carries on through a second diversion, and the last flight completes the first", () => {
    const store = newStore();
    const first = add(store, { scheduledDate: "2026-03-01", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl", takeoffAt: "2026-03-01T08:00-05:00" });
    const second = add(store, { scheduledDate: "2026-03-01", fromRaw: "ATL", toRaw: "SEA", divertedToAirportId: "ap_kjfk", takeoffAt: "2026-03-01T14:00-05:00" });
    const third = add(store, { scheduledDate: "2026-03-02", fromRaw: "JFK", toRaw: "SEA", takeoffAt: "2026-03-02T07:00-05:00" });
    const pairs = completingFlights(store.all("flights"));
    expect(pairs.get(second.id)).toEqual({ after: first, first });
    expect(pairs.get(third.id)).toEqual({ after: second, first });
    expect(flightStats(store.all("flights"), statsContext(store, ref)).byRoute.items.map((x) => [x.key, x.count])).toEqual([["BOS-SEA", 1]]);
  });

  it("is not a flight that goes elsewhere, or one after another flight", () => {
    const store = newStore();
    add(store, { scheduledDate: "2026-03-01", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl", takeoffAt: "2026-03-01T08:00-05:00" });
    // The next flight leaves from where it landed but goes back home: a route of its own.
    add(store, { scheduledDate: "2026-03-02", fromRaw: "ATL", toRaw: "BOS", takeoffAt: "2026-03-02T08:00-05:00" });
    // A flight to where it was going, but not the next one.
    add(store, { scheduledDate: "2026-04-10", fromRaw: "ATL", toRaw: "SEA", takeoffAt: "2026-04-10T08:00-05:00" });
    expect(completingFlights(store.all("flights")).size).toBe(0);
    const fs = flightStats(store.all("flights"), statsContext(store, ref));
    expect(fs.byRoute.items.map((x) => [x.key, x.count]).sort()).toEqual([["ATL-BOS", 1], ["ATL-SEA", 1], ["BOS-SEA", 1]]);
  });

  it("is found among the flights of the same day when their times are not known", () => {
    const store = newStore();
    const diverted = add(store, { scheduledDate: "2026-03-01", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl" });
    const onward = add(store, { scheduledDate: "2026-03-01", fromRaw: "ATL", toRaw: "SEA" });
    expect(completingFlights(store.all("flights")).get(onward.id)?.after).toEqual(diverted);

    // A flight that day with a time comes after the diverted one, and the onward flight, without one, may come first.
    const other = newStore();
    const timed = add(other, { scheduledDate: "2026-03-01", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl", takeoffAt: "2026-03-01T08:00-05:00" });
    add(other, { scheduledDate: "2026-03-01", fromRaw: "ATL", toRaw: "JFK", takeoffAt: "2026-03-01T18:00-05:00" });
    const untimed = add(other, { scheduledDate: "2026-03-01", fromRaw: "ATL", toRaw: "SEA" });
    expect(completingFlights(other.all("flights")).get(untimed.id)?.after).toEqual(timed);
    // The next day, it is after that flight.
    other.update("flights", untimed.id, { scheduledDate: "2026-03-02" });
    expect(completingFlights(other.all("flights")).size).toBe(0);
  });

  it("follows the records: an edit or a deletion of either changes it", () => {
    const store = newStore();
    const diverted = add(store, { scheduledDate: "2026-03-01", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl", takeoffAt: "2026-03-01T08:00-05:00" });
    const onward = add(store, { scheduledDate: "2026-03-01", fromRaw: "ATL", toRaw: "SEA", takeoffAt: "2026-03-01T14:00-05:00" });
    expect(completingFlights(store.all("flights")).has(onward.id)).toBe(true);
    store.update("flights", onward.id, { fromAirportId: "ap_kjfk" });
    expect(completingFlights(store.all("flights")).size).toBe(0);
    store.update("flights", onward.id, { fromAirportId: "ap_katl" });
    expect(completingFlights(store.all("flights")).size).toBe(1);
    store.remove("flights", diverted.id);
    expect(completingFlights(store.all("flights")).size).toBe(0);
  });

  it("counts in the year of the flight it completes, and takes its route in the custom view", () => {
    const store = newStore();
    add(store, { scheduledDate: "2025-12-31", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl", takeoffAt: "2025-12-31T20:00-05:00" });
    const onward = add(store, { scheduledDate: "2026-01-01", fromRaw: "ATL", toRaw: "SEA", takeoffAt: "2026-01-01T09:00-05:00" });
    const ctx = statsContext(store, ref);
    const in2026 = store.all("flights").filter((f) => f.id === onward.id);
    expect(flightStats(in2026, ctx).byRoute.items).toEqual([]);
    expect(flightStats(in2026, ctx).byRoute.leftOut).toBe(0);
    // Flights by route: both flights of the trip under the route it was booked for.
    const p = pivot("flights", store.all("flights"), route, null, "records", ctx);
    expect(p.rows).toEqual(["BOS-SEA"]);
    expect(p.rowTotals.get("BOS-SEA")).toBe(2);
  });

  it("leaves a diverted flight out of the route extension of its route", () => {
    const store = newStore();
    const diverted = add(store, { scheduledDate: "2026-03-01", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl" });
    const a = add(store, { scheduledDate: "2026-03-05", fromRaw: "BOS", toRaw: "SEA" });
    const b = add(store, { scheduledDate: "2026-03-09", fromRaw: "SEA", toRaw: "BOS" });
    const e = { flownKm: 4100, greatCircleKm: 4000, extraKm: 100, percent: 2.5, minimum: false } as RouteExtension;
    const byRoute = routeExtensionByRoute([diverted, a, b], new Map([diverted, a, b].map((f) => [f.id, e])), ref);
    expect(byRoute.map((r) => [r.route, r.flights])).toEqual([["BOS-SEA", 2]]);
  });
});

describe("the onward flight's booking", () => {
  it("is the booking from where the flight landed, without the timetable's departure from elsewhere", () => {
    const store = newStore();
    const diverted = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY201", airlineRaw: "DL", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl", departureScheduledAt: "2026-03-01T08:00-05:00", arrivalScheduledAt: "2026-03-01T11:30-08:00", cabinClass: "business", seat: "2A" });
    expect(onwardBooking(diverted)).toMatchObject({ flightNumber: "XY201", airlineId: "op_dal", fromAirportId: "ap_katl", fromRaw: null, toAirportId: "ap_ksea", departureScheduledAt: null, arrivalScheduledAt: "2026-03-01T11:30-08:00", cabinClass: "business" });
    expect(onwardBooking(diverted)).not.toHaveProperty("seat");
    const back = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY202", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_kbos", departureScheduledAt: "2026-03-01T08:00-05:00" });
    expect(onwardBooking(back)).toMatchObject({ fromAirportId: "ap_kbos", departureScheduledAt: "2026-03-01T08:00-05:00" });
  });

  it("goes with the change that adds it, its ticket on one coupon with the flight's", () => {
    const store = newStore();
    const diverted = add(store, { scheduledDate: "2026-03-01", flightNumber: "XY201", airlineRaw: "DL", fromRaw: "BOS", toRaw: "SEA", divertedToAirportId: "ap_katl", takeoffAt: "2026-03-01T08:00-05:00", ticketNumber: "0069990000001" });
    const ONWARD = "01JNWARD5NWARD5NWARD5NWARD";
    const built = againChange(store, ref, diverted, ONWARD, { flightNumber: "XY977", takeoff: "15:10", seat: "30C" });
    if ("error" in built) throw new Error(built.error);
    // Its takeoff is read at the airport it leaves from: where the diverted flight landed.
    expect(built.change.set).toMatchObject({ flightNumber: "XY977", takeoffAt: "2026-03-01T15:10-05:00", seat: "30C" });
    expect(JSON.stringify(built.change)).not.toContain("0069990000001");
    expect(planChanges(store, ref, [built.change]).changes[0]).toMatchObject({ action: "Onward flight", title: "XY977 · 1 Mar 2026 · ATL → SEA" });

    applyChanges(store, ref, [built.change], () => true, { fileName: "edit-1.json", now: NOW });
    expect(store.get("flights", ONWARD)).toMatchObject({ flightNumber: "XY977", fromAirportId: "ap_katl", toAirportId: "ap_ksea", divertedToAirportId: null, seat: "30C" });
    expect(privateOf(store, ONWARD).ticketNumber).toBe("0069990000001");
    expect(completingFlights(store.all("flights")).get(ONWARD)?.after.id).toBe(diverted.id);
    // Another flight number on the same ticket: the onward flight takes the diverted flight's coupon.
    expect(checkAll(store, ref).map((f) => f.ruleId)).not.toContain("C-DUP-TICKET");
  });
});
