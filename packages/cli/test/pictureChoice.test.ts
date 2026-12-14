import { describe, expect, it, vi } from "vitest";
import type { Interface } from "node:readline/promises";
import { addPhotos, RefIndex, saveSighting, setPicture, Store } from "@touchdown/core";
import { loadRefTables } from "@touchdown/refdata";
import { askPictures, mergePictures, pictureChoices, picturesNamed, type NewPicture } from "../src/pictureChoice.ts";

// Every registration and date here is made up.
const ref = new RefIndex(loadRefTables());
const [inLog, one, two, other] = ["a", "b", "c", "d"].map((c) => c.repeat(32)) as [string, string, string, string];

function setUp() {
  const store = new Store({ deviceId: "dev_test" });
  const before = saveSighting(store, ref, { seenOn: "2025-05-01", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
  const today = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N123AB", airportRaw: "BOS" }).row;
  const lone = saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw: "N456CD", airportRaw: "BOS" }).row;
  addPhotos(store, [{ ownerTable: "sightings", ownerId: before.id, file: inLog, source: "OLD.jpg", takenAt: "2025-05-01T10:00-04:00" }]);
  const fresh = (file: string, source: string, id: string): NewPicture => ({ file, source, takenAt: "2026-03-14T10:00-04:00", pick: `sightings:${id}`, look: async () => null });
  const photos = [fresh(one, "NEW1.jpg", today.id), fresh(two, "NEW2.jpg", today.id), fresh(other, "LONE.jpg", lone.id)];
  return { store, photos, aircraft: store.get("sightings", before.id)!.airframeId! };
}
const answering = (...answers: string[]) => ({ question: async () => answers.shift() ?? "" }) as unknown as Interface;

describe("choosing each aircraft's photo as photos come in", () => {
  it("lists the aircraft with a choice to make, each with the photo it shows now", () => {
    const { store, photos } = setUp();
    const choices = pictureChoices(store, photos, new Map(), undefined, async () => null);
    // N456CD's one photo is its photo whatever is chosen.
    expect(choices.map((c) => [c.registration, c.current?.file, c.chosen, c.fresh.map((p) => p.source)])).toEqual([["N123AB", inLog, false, ["NEW1.jpg", "NEW2.jpg"]]]);
  });

  it("keeps the photo shown now on Enter, so a newer one does not take its place, takes a number, and stops on -", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { store, photos, aircraft } = setUp();
    const choices = () => pictureChoices(store, photos, new Map(), undefined, async () => null);
    expect(await askPictures(choices(), answering(""))).toEqual([{ registration: "N123AB", file: inLog }]);
    expect(await askPictures(choices(), answering("9", "2"))).toEqual([{ registration: "N123AB", file: two }]);
    expect(await askPictures(choices(), answering("-"))).toEqual([]);
    // Chosen already: Enter leaves it as it is.
    setPicture(store, "airframes", aircraft, inLog);
    expect(await askPictures(choices(), answering(""))).toEqual([]);
    vi.restoreAllMocks();
  });

  it("takes the photos named on the command line, the last for an aircraft winning, and a later choice over an earlier one", () => {
    const { store, photos } = setUp();
    expect(picturesNamed(["new1", "NEW2.JPG"], photos, store, new Map())).toEqual([{ registration: "N123AB", file: two }]);
    expect(picturesNamed(["NOPE.jpg"], photos, store, new Map())).toMatchObject({ error: expect.stringContaining("NOPE.jpg") });
    expect(mergePictures([{ registration: "N123AB", file: one }, { registration: "N456CD", file: other }], [{ registration: "n123ab", file: two }])).toEqual([{ registration: "n123ab", file: two }, { registration: "N456CD", file: other }]);
  });
});
