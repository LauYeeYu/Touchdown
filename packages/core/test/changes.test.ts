import { describe, expect, it } from "vitest";
import {
  phasesOf,
  againChange,
  airframeEdit,
  applyChanges,
  checkAll,
  flightEdit,
  readChanges,
  RefIndex,
  saveFlight,
  saveSighting,
  setPhases,
  sightingEdit,
  tagsOf,
  undoImport,
  type InboxChange,
  privateOf,
  viewFilters,
} from "../src/index.ts";
import { planChanges } from "../src/view/index.ts";
import { newStore, refTables } from "./fixtures.ts";

// Every flight number, registration, date and private value here is made up.
const NOW = Date.UTC(2026, 9, 24, 12);

function aLog() {
  const ref = new RefIndex(refTables);
  const store = newStore();
  const flight = saveFlight(store, ref, { scheduledDate: "2025-03-14", flightNumber: "BA9001", airlineRaw: "BA", fromRaw: "LHR", toRaw: "JFK", takeoffAt: "2025-03-14T11:00+00:00", seat: "12A", departureGate: "B7", registrationRaw: "G-ZZZA", typeCodeRaw: "B77W", ticketNumber: "0019990000001" }).row;
  const sighting = saveSighting(store, ref, { seenOn: "2026-01-10", airportRaw: "KBOS", registrationRaw: "N9001Z", typeCodeRaw: "B738", operatorRaw: "DAL", phase: "landing" }, undefined, ["night"]).row;
  return { ref, store, flight, sighting };
}

describe("building a change from the fields add takes", () => {
  it("reads a flight's times on its date at its airports, links what is named again, and clears what is empty", () => {
    const { ref, store, flight } = aLog();
    const r = flightEdit(store, ref, flight, { seat: "14A", takeoff: "11:40", airline: "DL", gate: "", reason: "Leisure" });
    if ("error" in r) throw new Error(r.error);
    expect(r.change).toMatchObject({ op: "edit", table: "flights", id: flight.id, rev: flight.rev, clear: ["departureGate"] });
    expect(r.change.set).toEqual({ seat: "14A", takeoffAt: "2025-03-14T11:40+00:00", airlineRaw: "DL", airlineId: "op_dal", reason: "leisure" });
    expect(flightEdit(store, ref, flight, { aircraft: "x" })).toMatchObject({ error: expect.stringMatching(/aircraft is not a field/) });
    expect(flightEdit(store, ref, flight, { seatPosition: "upstairs" })).toMatchObject({ error: expect.stringMatching(/seatPosition is one of window, middle, aisle/) });
  });

  it("sets where a flight diverted, reads its landing at that airport, and clears it again", () => {
    const { ref, store, flight } = aLog();
    // Turned back to London: the landing is read at London's time, not New York's.
    const r = flightEdit(store, ref, flight, { divertedTo: "lhr", landing: "13:05" });
    if ("error" in r) throw new Error(r.error);
    expect(r.change.set).toEqual({ divertedToAirportId: "ap_egll", landingAt: "2025-03-14T13:05+00:00" });
    applyChanges(store, ref, [r.change], () => true, { fileName: "edit-1.json", now: NOW });
    // A later landing given alone is still read where it landed.
    const later = flightEdit(store, ref, store.get("flights", flight.id)!, { landing: "13:20" });
    if ("error" in later) throw new Error(later.error);
    expect(later.change.set).toEqual({ landingAt: "2025-03-14T13:20+00:00" });
    const cleared = flightEdit(store, ref, store.get("flights", flight.id)!, { divertedTo: "" });
    if ("error" in cleared) throw new Error(cleared.error);
    expect(cleared.change.clear).toEqual(["divertedToAirportId"]);
    expect(flightEdit(store, ref, flight, { divertedTo: "ZZZZ" })).toMatchObject({ error: expect.stringMatching(/divertedTo "ZZZZ"/) });
  });

  it("keeps a type, registration or model fixed after it was typed when an edit changes other fields", () => {
    const { ref, store, flight } = aLog();
    // Typed as B773, fixed to B77W afterwards (the agent check changes only the normalised value).
    store.update("flights", flight.id, { typeCodeRaw: "B773", typeCode: "B77W" });
    const r = flightEdit(store, ref, store.get("flights", flight.id)!, { model: "777-36N(ER)", seat: "30K" });
    if ("error" in r) throw new Error(r.error);
    applyChanges(store, ref, [r.change], () => true, { fileName: "edit-1.json", now: NOW });
    expect(store.get("flights", flight.id)).toMatchObject({ typeCode: "B77W", typeCodeRaw: "B773", model: "777-36N(ER)", seat: "30K" });
    // An edit of the type itself reads it as given.
    const t = flightEdit(store, ref, store.get("flights", flight.id)!, { typeCode: "B788" });
    if ("error" in t) throw new Error(t.error);
    applyChanges(store, ref, [t.change], () => true, { fileName: "edit-2.json", now: NOW });
    expect(store.get("flights", flight.id)).toMatchObject({ typeCode: "B788", typeCodeRaw: "B788" });
  });

  it("keeps a sighting's phases when an edit changes other fields", () => {
    const { ref, store, sighting } = aLog();
    setPhases(store, sighting.id, ["landing", "taxiing"]);
    const r = sightingEdit(store, ref, store.get("sightings", sighting.id)!, { notes: "seen from the garage roof" });
    if ("error" in r) throw new Error(r.error);
    expect(planChanges(store, ref, [r.change]).changes[0]!.lines.map((l) => l.label)).toEqual(["Notes"]);
    applyChanges(store, ref, [r.change], () => true, { fileName: "edit-1.json", now: NOW });
    expect(phasesOf(store, sighting.id)).toEqual(["landing", "taxiing"]);
  });

  it("sets the airline that flew a flight and the timetable's departure and arrival", () => {
    const { ref, store, flight } = aLog();
    // LHR is on UTC and JFK on daylight time (UTC-4) on 14 March 2025.
    const r = flightEdit(store, ref, flight, { operatedBy: "UA", departureScheduled: "10:35", arrivalScheduled: "13:20" });
    if ("error" in r) throw new Error(r.error);
    expect(r.change.set).toEqual({ operatingAirlineId: "op_ual", departureScheduledAt: "2025-03-14T10:35+00:00", arrivalScheduledAt: "2025-03-14T13:20-04:00" });
    // The review shows them.
    const shown = planChanges(store, ref, [r.change]).changes[0]!.lines.map((l) => l.label);
    expect(shown).toEqual(["Operated by", "Scheduled departure", "Scheduled arrival"]);
    // An arrival alone is the first such time after the departure, here the takeoff at 11:00 UTC (07:00 in New York).
    const alone = flightEdit(store, ref, flight, { arrivalScheduled: "06:30" });
    if ("error" in alone) throw new Error(alone.error);
    expect(alone.change.set).toEqual({ arrivalScheduledAt: "2025-03-15T06:30-04:00" });
    expect(flightEdit(store, ref, flight, { operatedBy: "Nobody Air" })).toMatchObject({ error: expect.stringMatching(/operatedBy "Nobody Air" is not an airline/) });
    // A code two airlines hold at once goes to the one from a country of the route.
    const german = saveFlight(store, ref, { scheduledDate: "2024-06-10", flightNumber: "LH9007", airlineRaw: "LH", fromRaw: "LHR", toRaw: "FRA" }).row;
    const shared = flightEdit(store, ref, german, { operatedBy: "XS" });
    if ("error" in shared) throw new Error(shared.error);
    expect(shared.change.set).toEqual({ operatingAirlineId: "op_xsg" });
    const american = flightEdit(store, ref, store.get("flights", flight.id)!, { operatedBy: "XS" });
    if ("error" in american) throw new Error(american.error);
    expect(american.change.set).toEqual({ operatingAirlineId: "op_xsa" });
    expect(flightEdit(store, ref, flight, { departureScheduled: "soon" })).toMatchObject({ error: expect.stringMatching(/departureScheduled "soon" could not be read/) });
    // Cleared like any other field: the stored field it sets.
    store.update("flights", flight.id, { operatingAirlineId: "op_ual" });
    const cleared = flightEdit(store, ref, store.get("flights", flight.id)!, { operatedBy: null });
    if ("error" in cleared) throw new Error(cleared.error);
    expect(cleared.change.clear).toEqual(["operatingAirlineId"]);
  });

  it("reads a landing given without a takeoff after the flight's takeoff, its timetable departure or the start of its date", () => {
    const { ref, store, flight } = aLog();
    // After the takeoff kept in the log, 11:00 UTC: 14:05 in New York, on daylight time.
    const kept = flightEdit(store, ref, flight, { landing: "14:05" });
    if ("error" in kept) throw new Error(kept.error);
    expect(kept.change.set).toEqual({ landingAt: "2025-03-14T14:05-04:00" });
    expect(kept.notes).toEqual([]);
    // No takeoff: after the timetable departure, here 21:30 in London, so the next morning in New York.
    const timetabled = saveFlight(store, ref, { scheduledDate: "2025-03-14", flightNumber: "BA9003", airlineRaw: "BA", fromRaw: "LHR", toRaw: "JFK", departureScheduledAt: "2025-03-14T21:30+00:00" }).row;
    const late = flightEdit(store, ref, timetabled, { landing: "00:20" });
    if ("error" in late) throw new Error(late.error);
    expect(late.change.set).toEqual({ landingAt: "2025-03-15T00:20-04:00" });
    // Neither: from the start of the flight's date where it left, said in a note.
    const bare = saveFlight(store, ref, { scheduledDate: "2025-03-14", flightNumber: "BA9005", airlineRaw: "BA", fromRaw: "LHR", toRaw: "JFK" }).row;
    const day = flightEdit(store, ref, bare, { landing: "13:39" });
    if ("error" in day) throw new Error(day.error);
    expect(day.change.set).toEqual({ landingAt: "2025-03-14T13:39-04:00" });
    expect(day.notes).toEqual([expect.stringMatching(/no takeoff or scheduled departure, so the landing at 13:39 is the first after the start of 2025-03-14 at LHR/)]);
    expect(flightEdit(store, ref, bare, { landing: "half past one" })).toMatchObject({ error: expect.stringMatching(/landing "half past one" could not be read/) });
  });

  it("reads a takeoff or landing given as a date-time at its airport, a takeoff after midnight included", () => {
    const { ref, store, flight } = aLog();
    // Delayed past midnight in London (on UTC): as a clock time it would be read on the flight's date, 14 March.
    const r = flightEdit(store, ref, flight, { takeoff: "2025-03-15T00:30Z", landing: "2025-03-15T07:12Z" });
    if ("error" in r) throw new Error(r.error);
    expect(r.change.set).toEqual({ takeoffAt: "2025-03-15T00:30+00:00", landingAt: "2025-03-15T03:12-04:00" });
    // A landing given as a clock time is the first after that takeoff, in New York (on daylight time, UTC-4).
    const clock = flightEdit(store, ref, flight, { takeoff: "2025-03-15T00:30Z", landing: "03:10" });
    if ("error" in clock) throw new Error(clock.error);
    expect(clock.change.set).toEqual({ takeoffAt: "2025-03-15T00:30+00:00", landingAt: "2025-03-15T03:10-04:00" });
    expect(clock.notes).toEqual([]);
    expect(flightEdit(store, ref, flight, { takeoff: "2025-03-15T00:30Z", duration: "7:00" })).toMatchObject({ error: expect.stringMatching(/duration counts from a takeoff given as HH:MM/) });
  });

  it("changes a sighting's phase, time, tags and airline, and an aircraft's facts", () => {
    const { ref, store, sighting } = aLog();
    const r = sightingEdit(store, ref, sighting, { phase: "Taking off", time: "09:15", tags: "night, backlit", airline: "" });
    if ("error" in r) throw new Error(r.error);
    expect(r.change.set).toEqual({ seenAt: "2026-01-10T09:15-05:00" });
    expect(r.change.phases).toEqual(["taking_off"]);
    const several = sightingEdit(store, ref, sighting, { phase: "taxiing, landing" });
    if ("error" in several) throw new Error(several.error);
    expect(several.change.phases).toEqual(["landing", "taxiing"]);
    expect(r.change.clear.sort()).toEqual(["operatorId", "operatorRaw"]);
    expect(r.change.tags).toEqual(["night", "backlit"]);
    const a = store.get("airframes", sighting.airframeId)!;
    const facts = airframeEdit(a, { msn: "30001", firstFlight: "2019-05-01" });
    if ("error" in facts) throw new Error(facts.error);
    expect(facts.change).toMatchObject({ op: "airframe", set: { msn: "30001", firstFlightDate: "2019-05-01" }, clear: [] });
  });
});

describe("reading the changes of an inbox file", () => {
  it("takes the ops of docs/34 and refuses anything else", () => {
    expect(readChanges([{ op: "edit", table: "flights", id: "01JABCDEFGHJKMNPQRSTVWXYZ0", rev: 2, set: { seat: "14A" }, clear: [] }])).toMatchObject({ changes: [{ op: "edit" }] });
    expect(readChanges([{ op: "edit", table: "flights", id: "x", rev: 2, set: { airframeId: "y" }, clear: [] }])).toMatchObject({ error: expect.stringMatching(/airframeId cannot be set/) });
    expect(readChanges([{ op: "drop", id: "x" }])).toMatchObject({ error: "change 1 is malformed" });
    expect(readChanges([{ op: "accept", ruleId: "V-NOT-A-RULE", fingerprint: "0011aabb", note: null }])).toMatchObject({ error: expect.stringMatching(/unknown finding/) });
    expect(readChanges([{ op: "settings", set: { codeDisplay: "faa" } }])).toMatchObject({ error: expect.stringMatching(/codeDisplay cannot be faa/) });
  });
});

describe("a change file's review", () => {
  it("shows each change before and after, hides private values unless asked, and changes nothing", () => {
    const { ref, store, flight } = aLog();
    const edit = flightEdit(store, ref, flight, { seat: "14A", ticketNumber: "0019990000002", typeCode: "QQQQ" });
    if ("error" in edit) throw new Error(edit.error);
    const before = JSON.stringify(store.all("flights"));
    const plan = planChanges(store, ref, [edit.change]);
    expect(plan.changes[0]).toMatchObject({ action: "Edit", title: "BA9001 · 14 Mar 2025 · LHR → JFK", status: "pending" });
    expect(plan.changes[0]!.lines.map((l) => [l.label, l.before, l.after])).toEqual([
      ["Seat", "12A", "14A"],
      ["Type", "Boeing 777-300ER\u00a0(B77W)", "QQQQ\u00a0(QQQQ)"],
      ["Ticket number", "recorded", "changed"],
    ]);
    expect(JSON.stringify(plan)).not.toContain("0019990000001");
    expect(JSON.stringify(plan)).not.toContain("0019990000002");
    const shown = planChanges(store, ref, [edit.change], { showPrivate: true });
    expect(shown.changes[0]!.lines.find((l) => l.field === "ticketNumber")).toMatchObject({ before: "0019990000001", after: "0019990000002", private: true });
    // The unknown type is a finding the change brings.
    expect(plan.findings.map((f) => f.ruleId)).toContain("V-TYPE-KNOWN");
    expect(JSON.stringify(store.all("flights"))).toBe(before);
  });

  it("leaves a record changed since the edit was made, unless the user takes it", () => {
    const { ref, store, flight } = aLog();
    const edit = flightEdit(store, ref, flight, { seat: "14A" });
    if ("error" in edit) throw new Error(edit.error);
    saveFlight(store, ref, { ...flight, notes: "changed in the web app" }, flight.id);
    expect(planChanges(store, ref, [edit.change]).changes[0]).toMatchObject({ status: "changed", note: expect.stringMatching(/changed after/) });
    const left = applyChanges(store, ref, [edit.change], (_, s) => s === "pending", { fileName: "edit.json", now: NOW });
    expect(left).toMatchObject({ applied: 0, skipped: 1 });
    expect(store.get("flights", flight.id)!.seat).toBe("12A");
    applyChanges(store, ref, [edit.change], () => true, { fileName: "edit.json", now: NOW });
    expect(store.get("flights", flight.id)).toMatchObject({ seat: "14A", notes: "changed in the web app" });
  });

  it("shows every field an edit can set, and names one no line shows by its stored name", () => {
    const { ref, store, flight, sighting } = aLog();
    // Written as a change file holds them, by their stored names.
    const edit = (table: "flights" | "sightings", id: string, rev: number, set: Record<string, string | number | null>): InboxChange => ({ op: "edit", table, id, rev, set, clear: [] });
    const lines = (c: InboxChange) => planChanges(store, ref, [c]).changes[0]!.lines;
    expect(lines(edit("flights", flight.id, flight.rev, { divertedToAirportId: "ap_kbos", departureScheduledAt: "2025-03-14T10:40+00:00", arrivalScheduledAt: "2025-03-14T14:10-04:00", departureTerminal: "4" })).map((l) => l.label)).toEqual([
      "Diverted to",
      "Scheduled departure",
      "Scheduled arrival",
      "Terminal",
    ]);
    expect(lines(edit("sightings", sighting.id, sighting.rev, { lat: 42.36, lon: -71.01 }))).toMatchObject([{ label: "Position", before: "", after: "42.36, -71.01" }]);
    // The type as typed changes and the type read from it does not, so no line shows it: it is named as stored.
    expect(lines(edit("flights", flight.id, flight.rev, { typeCodeRaw: "b77w" }))).toMatchObject([{ label: "Type code as typed", before: "B77W", after: "b77w" }]);
  });
});

describe("importing a change file", () => {
  it("applies the changes as one batch, and undoing it puts every row back", () => {
    const { ref, store, flight, sighting } = aLog();
    // A finding to accept: the registration's country differs from the airline's (G- on a US airline).
    const extra = saveFlight(store, ref, { scheduledDate: "2025-04-02", flightNumber: "DL9002", airlineRaw: "DL", fromRaw: "JFK", toRaw: "BOS", registrationRaw: "G-ZZZB", typeCodeRaw: "A21N" }).row;
    const finding = checkAll(store, ref).find((f) => f.ruleId === "V-REG-COUNTRY" && f.records[0]!.id === extra.id)!;
    // The flight's aircraft: the sighting's, provisional, goes with the sighting when it is deleted.
    const airframeId = store.get("flights", flight.id)!.airframeId!;
    const changes: InboxChange[] = [
      { op: "edit", table: "flights", id: flight.id, rev: flight.rev, set: { seat: "14A" }, clear: ["departureGate"] },
      { op: "delete", table: "sightings", id: sighting.id, rev: sighting.rev },
      { op: "airframe", id: airframeId, rev: store.get("airframes", airframeId)!.rev, set: { msn: "30001" }, clear: [] },
      { op: "accept", ruleId: finding.ruleId, fingerprint: finding.fingerprint, note: "leased" },
      { op: "family", designator: "E75L", familyId: "A320" },
      { op: "settings", set: { codeDisplay: "icao" } },
    ];
    expect(planChanges(store, ref, changes).changes.map((c) => c.status)).toEqual(["pending", "pending", "pending", "pending", "pending", "pending"]);
    const r = applyChanges(store, ref, changes, () => true, { fileName: "edit-2026-10-24-1200.json", now: NOW });
    expect(r).toMatchObject({ applied: 6, skipped: 0 });
    // The ticket number, which the edit left alone, is kept in the flight's private row (docs/32, "Private data").
    expect(store.get("flights", flight.id)).toMatchObject({ seat: "14A", departureGate: null, ticketNumber: null });
    expect(store.get("flight_private", flight.id)).toMatchObject({ ticketNumber: "0019990000001" });
    expect(store.get("sightings", sighting.id)).toBeNull();
    expect(store.get("airframes", airframeId)).toMatchObject({ msn: "30001", provisional: false });
    expect(store.all("issue_acks")).toMatchObject([{ ruleId: "V-REG-COUNTRY", note: "leased" }]);
    expect(store.all("family_overrides")).toMatchObject([{ designator: "E75L", familyId: "A320" }]);
    expect(store.get("settings", "settings")).toMatchObject({ codeDisplay: "icao" });
    expect(store.get("import_batches", r.batchId)).toMatchObject({ fileName: "edit-2026-10-24-1200.json", rowsAccepted: 6, status: "committed" });
    // Done already: a second import does nothing.
    expect(planChanges(store, ref, changes).open).toBe(0);

    undoImport(store, ref, r.batchId);
    expect(store.get("flights", flight.id)).toMatchObject({ seat: "12A", departureGate: "B7" });
    expect(store.get("sightings", sighting.id)).toMatchObject({ registration: "N9001Z" });
    expect(phasesOf(store, sighting.id)).toEqual(["landing"]);
    expect(tagsOf(store, sighting.id)).toEqual(["night"]);
    expect(store.get("airframes", airframeId)).toMatchObject({ msn: null });
    expect(store.all("issue_acks")).toEqual([]);
    expect(store.all("family_overrides")).toEqual([]);
    expect(store.get("settings", "settings")).toBeNull();
    expect(store.get("import_batches", r.batchId)!.status).toBe("undone");
  });

  it("leaves a record a later import changed when an earlier one is undone, unless forced", () => {
    const { ref, store, flight } = aLog();
    const first = applyChanges(store, ref, [{ op: "edit", table: "flights", id: flight.id, rev: flight.rev, set: { seat: "14A" }, clear: [] }], () => true, { fileName: "edit-1.json", now: NOW });
    const now = store.get("flights", flight.id)!;
    applyChanges(store, ref, [{ op: "edit", table: "flights", id: flight.id, rev: now.rev, set: { notes: "later" }, clear: [] }], () => true, { fileName: "edit-2.json", now: NOW + 60_000 });
    const r = undoImport(store, ref, first.batchId);
    expect(r.editedSince).toContain(flight.id);
    expect(store.get("flights", flight.id)).toMatchObject({ seat: "14A", notes: "later" });
    undoImport(store, ref, first.batchId, true);
    expect(store.get("flights", flight.id)).toMatchObject({ seat: "12A", notes: null });
  });

  it("says what an undo leaves, and undoes it too when forced", () => {
    const { ref, store, flight } = aLog();
    const first = applyChanges(store, ref, [{ op: "edit", table: "flights", id: flight.id, rev: flight.rev, set: { seat: "14A" }, clear: [] }], () => true, { fileName: "edit-1.json", now: NOW });
    // Changed in the web app afterwards.
    saveFlight(store, ref, { ...store.get("flights", flight.id)!, notes: "later" }, flight.id, { now: NOW + 60_000 });
    const left = applyChanges(store, ref, [{ op: "undo", batchId: first.batchId }], () => true, { fileName: "undo-1.json", now: NOW + 120_000 });
    expect(left.messages).toEqual(["1 record changed after that import was left as it is, and the import stays to undo."]);
    expect(store.get("flights", flight.id)!.seat).toBe("14A");
    applyChanges(store, ref, [{ op: "undo", batchId: first.batchId, force: true }], () => true, { fileName: "undo-2.json", now: NOW + 180_000 });
    expect(store.get("flights", flight.id)).toMatchObject({ seat: "12A", notes: null });
  });

  it("applies a suggested fix and undoes an earlier import", () => {
    const { ref, store } = aLog();
    const s = saveSighting(store, ref, { seenOn: "2026-05-01", airportRaw: "KBOS", registrationRaw: "N9003Z", typeCodeRaw: "B73X", modelRaw: "B737-8H4" }).row;
    const f = checkAll(store, ref).find((x) => x.ruleId === "V-TYPE-KNOWN" && x.records[0]!.id === s.id)!;
    const first = applyChanges(store, ref, [{ op: "fix", ruleId: f.ruleId, fingerprint: f.fingerprint, fix: 0 }], () => true, { fileName: "issues.json", now: NOW });
    expect(store.get("sightings", s.id)).toMatchObject({ typeCode: "B738" });
    applyChanges(store, ref, [{ op: "undo", batchId: first.batchId }], () => true, { fileName: "undo.json", now: NOW + 1000 });
    expect(store.get("sightings", s.id)).toMatchObject({ typeCode: "B73X" });
    expect(store.get("import_batches", first.batchId)!.status).toBe("undone");
  });

  it("records an agent's edit as the agent's: its fields' source, the batch and the review's label", () => {
    const { ref, store, sighting } = aLog();
    const r = sightingEdit(store, ref, sighting, { typeCode: "B39M", airline: "UAL" });
    if ("error" in r) throw new Error(r.error);
    const change: InboxChange = { ...r.change, agent: "codex" };
    expect(readChanges([change])).toMatchObject({ changes: [{ op: "edit", agent: "codex" }] });
    expect(readChanges([{ ...change, agent: "gpt" }])).toMatchObject({ error: expect.stringMatching(/agent is claude or codex/) });
    expect(planChanges(store, ref, [change]).changes[0]!.action).toBe("The agent's suggestion");
    const applied = applyChanges(store, ref, [change], () => true, { fileName: "check-log.json", now: NOW });
    expect(store.get("sightings", sighting.id)).toMatchObject({ typeCode: "B39M", operatorId: "op_ual" });
    const sources = store.all("field_provenance").filter((p) => p.ownerId === sighting.id && p.source === "agent");
    expect(sources.map((p) => [p.field, p.detail]).sort()).toEqual([
      ["operatorId", "codex"],
      ["typeCode", "codex"],
    ]);
    expect(store.get("import_batches", applied.batchId)!.agentChecker).toBe("codex");
    // A user's own edit is still the user's.
    const own = applyChanges(store, ref, [{ op: "edit", table: "sightings", id: sighting.id, rev: store.get("sightings", sighting.id)!.rev, set: { livery: "Star Alliance" }, clear: [] }], () => true, { fileName: "edit.json", now: NOW + 1000 });
    expect(store.get("import_batches", own.batchId)!.agentChecker).toBe("none");
  });
});

describe("the flight that flew again after it turned back", () => {
  const AGAIN = "01JAGA1NAGA1NAGA1NAGA1NAGA";

  it("keeps the booking, its ticket number included, takes its own aircraft, times and seat, and undoes as one", () => {
    const { ref, store, flight } = aLog();
    const back = flightEdit(store, ref, flight, { divertedTo: "LHR", landing: "11:50" });
    if ("error" in back) throw new Error(back.error);
    const again = againChange(store, ref, flight, AGAIN, { registration: "G-ZZZB", typeCode: "B77W", takeoff: "2025-03-14T18:00Z", landing: "2025-03-15T01:10Z", seat: "30K" });
    if ("error" in again) throw new Error(again.error);
    // Its own values only: the booking is copied when it is applied, so the ticket number is not in the file.
    expect(again.change).toMatchObject({ op: "again", from: flight.id, id: AGAIN });
    expect(again.change.set).toMatchObject({ registration: "G-ZZZB", typeCode: "B77W", seat: "30K", takeoffAt: "2025-03-14T18:00+00:00", landingAt: "2025-03-14T21:10-04:00" });
    expect(again.change.set).not.toHaveProperty("flightNumber");
    expect(JSON.stringify(again.change)).not.toContain("0019990000001");
    expect(readChanges([again.change])).toMatchObject({ changes: [{ op: "again" }] });
    expect(readChanges([{ ...again.change, set: { airframeId: "x" } }])).toMatchObject({ error: expect.stringMatching(/airframeId cannot be set/) });
    expect(readChanges([{ ...again.change, id: flight.id }])).toMatchObject({ error: expect.stringMatching(/malformed/) });

    const plan = planChanges(store, ref, [back.change, again.change]);
    expect(plan.changes[1]).toMatchObject({ action: "Onward flight", title: "BA9001 · 14 Mar 2025 · LHR → JFK", status: "pending" });
    const lines = plan.changes[1]!.lines.map((l) => [l.label, l.before, l.after]);
    expect(lines).toContainEqual(["Seat", "", "30K"]);
    expect(lines).toContainEqual(["Ticket number", "", "added"]);
    expect(JSON.stringify(plan)).not.toContain("0019990000001");

    const r = applyChanges(store, ref, [back.change, again.change], () => true, { fileName: "edit-1.json", now: NOW });
    expect(r).toMatchObject({ applied: 2, skipped: 0 });
    const added = store.get("flights", AGAIN)!;
    expect(added).toMatchObject({ flightNumber: "BA9001", fromAirportId: "ap_egll", toAirportId: "ap_kjfk", divertedToAirportId: null, seat: "30K", departureGate: null, registration: "G-ZZZB" });
    expect(privateOf(store, AGAIN).ticketNumber).toBe("0019990000001");
    expect(store.get("flights", flight.id)).toMatchObject({ divertedToAirportId: "ap_egll", seat: "12A" });
    // One ticket, one segment: the flight that flew again is the next leg of the one that turned back.
    expect(checkAll(store, ref).map((f) => f.ruleId)).not.toContain("C-DUP-TICKET");
    expect(planChanges(store, ref, [again.change]).changes[0]).toMatchObject({ status: "done", note: "This flight is in the log already." });

    undoImport(store, ref, r.batchId);
    expect(store.get("flights", AGAIN)).toBeNull();
    expect(planChanges(store, ref, [again.change]).changes[0]).toMatchObject({ status: "missing", note: "This flight was added, then deleted." });
  });
});

describe("saved Statistics views in a change file", () => {
  it("are checked, saved and removed with their filters, and undo puts them back", () => {
    const { ref, store } = aLog();
    expect(readChanges([{ op: "view", name: "Mine", dataset: "flights", rowDimension: "phase", columnDimension: null, measure: "records" }])).toMatchObject({ error: expect.stringMatching(/phase is for sightings/) });
    expect(readChanges([{ op: "view", name: "Mine", dataset: "sightings", rowDimension: "airline", columnDimension: null, measure: "distance" }])).toMatchObject({ error: expect.stringMatching(/flights only/) });
    expect(readChanges([{ op: "view", name: "Mine", dataset: "flights", rowDimension: "airline", columnDimension: "airline", measure: "records" }])).toMatchObject({ error: expect.stringMatching(/two different/) });
    expect(readChanges([{ op: "view", name: "", dataset: "flights", rowDimension: "airline", columnDimension: null, measure: "records" }])).toMatchObject({ error: expect.stringMatching(/malformed name/) });
    const base = { op: "view", name: "Mine", dataset: "flights", rowDimension: "airline", columnDimension: null, measure: "records" };
    expect(readChanges([{ ...base, filters: [{ dimension: "phase", values: ["landing"] }] }])).toMatchObject({ error: expect.stringMatching(/phase is for sightings/) });
    expect(readChanges([{ ...base, filters: [{ dimension: "family", values: [] }] }])).toMatchObject({ error: expect.stringMatching(/malformed values for family/) });
    expect(readChanges([{ ...base, filters: [{ dimension: "family", values: ["A320"] }, { dimension: "family", values: ["B737"] }] }])).toMatchObject({ error: expect.stringMatching(/family is filtered twice/) });

    const save: InboxChange = { op: "view", name: "Airlines by family", dataset: "flights", rowDimension: "airline", columnDimension: "family", measure: "records" };
    expect(readChanges([save])).toEqual({ changes: [save] });
    const plan = planChanges(store, ref, [save]);
    expect(plan.changes[0]).toMatchObject({ action: "Save a view", title: "“Airlines by family”", status: "pending" });
    expect(plan.changes[0]!.lines.map((l) => [l.label, l.after])).toEqual([["From", "Flights"], ["Count", "Number of flights"], ["Group by", "Airline"], ["Split by", "Family"]]);
    const saved = applyChanges(store, ref, [save], () => true, { fileName: "stats-1.json", now: NOW });
    const view = store.all("saved_views")[0]!;
    expect(view).toMatchObject({ name: "Airlines by family", dataset: "flights", rowDimension: "airline", columnDimension: "family", measure: "records" });
    expect(planChanges(store, ref, [save]).changes[0]!.status).toBe("done");

    store.insert("saved_view_filters", { viewId: view.id, dimension: "airline", operator: "eq", value: "op_baw" });
    expect(planChanges(store, ref, [{ op: "removeView", id: view.id }]).changes[0]!.lines.map((l) => [l.label, l.before]).at(-1)).toEqual(["Only", "Airline: British Airways"]);
    const removed = applyChanges(store, ref, [{ op: "removeView", id: view.id }], () => true, { fileName: "stats-2.json", now: NOW + 1000 });
    expect(store.all("saved_views")).toEqual([]);
    expect(store.all("saved_view_filters")).toEqual([]);
    undoImport(store, ref, removed.batchId);
    expect(store.all("saved_views")).toMatchObject([{ id: view.id, name: "Airlines by family" }]);
    expect(store.all("saved_view_filters")).toHaveLength(1);
    undoImport(store, ref, saved.batchId, true);
    expect(store.all("saved_views")).toEqual([]);
  });

  it("keep their filters, one row a value, and say so at the review", () => {
    const { ref, store } = aLog();
    const save: InboxChange = { op: "view", name: "Delta and United", dataset: "flights", rowDimension: "family", columnDimension: null, measure: "records", filters: [{ dimension: "airline", values: ["op_dal", "op_ual"] }, { dimension: "month", values: ["03"] }] };
    expect(readChanges([save])).toEqual({ changes: [save] });
    expect(planChanges(store, ref, [save]).changes[0]!.lines.map((l) => [l.label, l.after]).at(-1)).toEqual(["Only", "Airline: Delta Air Lines, United Airlines · Month: March"]);
    applyChanges(store, ref, [save], () => true, { fileName: "stats-3.json", now: NOW });
    const view = store.all("saved_views")[0]!;
    expect(store.all("saved_view_filters").map((f) => [f.dimension, f.operator, f.value])).toEqual([["airline", "in", "op_dal"], ["airline", "in", "op_ual"], ["month", "in", "03"]]);
    expect(viewFilters(store, view.id)).toEqual(save.filters);
    expect(planChanges(store, ref, [save]).changes[0]!.status).toBe("done");
    expect(planChanges(store, ref, [{ ...save, filters: [{ dimension: "airline", values: ["op_dal"] }] }]).changes[0]!.status).toBe("pending");
  });
});

describe("a flight's recorded track as a change", () => {
  // A made-up track from Heathrow towards JFK, a point a minute.
  const points = (count: number, start = Date.parse("2025-03-14T11:00:00Z") / 1000): [number, number, number, number | null, number | null, number | null][] =>
    Array.from({ length: count }, (_, i) => [start + i * 60, 51.47 - i * 0.01, -0.46 - i * 0.5, 30000, 480, 280]);
  const trackChange = (flightId: string, count: number): InboxChange => ({ op: "track", flightId, provider: "fr24_csv", attribution: "Track data: test", coverage: "partial", distanceKm: 1234.5, points: points(count) });

  it("reads only well-formed tracks", () => {
    expect(readChanges([trackChange("01J0000000000000000000000A", 3)])).toMatchObject({ changes: [{ op: "track" }] });
    const backwards = { ...trackChange("01J0000000000000000000000A", 3), points: points(3).reverse() };
    expect(readChanges([backwards])).toEqual({ error: "change 1 (track): points are not in time order" });
    expect(readChanges([{ ...trackChange("01J0000000000000000000000A", 3), provider: "napkin" }])).toEqual({ error: "change 1 (track): unknown provider or coverage" });
    expect(readChanges([{ op: "removeTrack", flightId: "01J0000000000000000000000A" }])).toMatchObject({ changes: [{ op: "removeTrack" }] });
  });

  it("replaces a track as one import, and undoing it puts the old track and its points back", () => {
    const { ref, store, flight } = aLog();
    applyChanges(store, ref, [trackChange(flight.id, 5)], () => true, { fileName: "track-1.json", now: NOW });
    const oldTrack = store.all("tracks")[0]!;
    expect(oldTrack).toMatchObject({ flightId: flight.id, pointCount: 5, distanceKm: 1234.5 });

    const plan = planChanges(store, ref, [trackChange(flight.id, 8)]);
    expect(plan.changes[0]).toMatchObject({ action: "Recorded track", status: "pending" });
    expect(plan.changes[0]!.lines.find((l) => l.field === "points")).toMatchObject({ before: "5", after: "8" });

    const r = applyChanges(store, ref, [trackChange(flight.id, 8)], () => true, { fileName: "track-2.json", now: NOW + 1000 });
    expect(store.all("tracks").map((t) => t.pointCount)).toEqual([8]);
    expect(planChanges(store, ref, [trackChange(flight.id, 8)]).changes[0]!.status).toBe("done");

    undoImport(store, ref, r.batchId);
    expect(store.all("tracks").map((t) => t.id)).toEqual([oldTrack.id]);
    expect(store.all("track_points").filter((p) => p.trackId === oldTrack.id)).toHaveLength(5);
    expect(store.all("track_points")).toHaveLength(5);
  });

  it("removes a track, and undoing the removal brings it back", () => {
    const { ref, store, flight } = aLog();
    applyChanges(store, ref, [trackChange(flight.id, 4)], () => true, { fileName: "track.json", now: NOW });
    const remove: InboxChange = { op: "removeTrack", flightId: flight.id };
    const r = applyChanges(store, ref, [remove], () => true, { fileName: "track-remove.json", now: NOW + 1000 });
    expect(store.all("tracks")).toEqual([]);
    expect(store.all("track_points")).toEqual([]);
    expect(planChanges(store, ref, [remove]).changes[0]).toMatchObject({ status: "done", note: "The flight has no recorded track." });
    undoImport(store, ref, r.batchId);
    expect(store.all("tracks")).toHaveLength(1);
    expect(store.all("track_points")).toHaveLength(4);
  });
});
