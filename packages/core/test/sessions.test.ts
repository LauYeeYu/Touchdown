import { describe, expect, it } from "vitest";
import { addPhotos, saveSighting } from "../src/index.ts";
import { sessionsOf } from "../src/view/index.ts";
import { newStore, ref } from "./fixtures.ts";

// Every registration and date here is made up.

describe("spotting sessions", () => {
  it("lists a day's sightings in the order seen: the time seen, else the first photo's, else after the one added before", () => {
    const store = newStore();
    const add = (registrationRaw: string, seenAt?: string) => saveSighting(store, ref, { seenOn: "2026-03-14", registrationRaw, airportRaw: "BOS", ...(seenAt ? { seenAt } : {}) }).row;
    const typed1 = add("N100AA");
    const typed2 = add("N200AA");
    add("N300AA");
    add("N400AA", "2026-03-14T09:20-04:00");
    // Added last, from a photo taken between the first two typed sightings' photos.
    const fromPhoto = add("N500AA");
    addPhotos(store, [
      { ownerTable: "sightings", ownerId: typed1.id, file: "a".repeat(32), takenAt: "2026-03-14T09:00:00-04:00" },
      { ownerTable: "sightings", ownerId: typed2.id, file: "b".repeat(32), takenAt: "2026-03-14T09:30:00-04:00" },
      { ownerTable: "sightings", ownerId: fromPhoto.id, file: "c".repeat(32), takenAt: "2026-03-14T09:10:00-04:00" },
      { ownerTable: "sightings", ownerId: fromPhoto.id, file: "d".repeat(32), takenAt: "2026-03-14T09:40:00-04:00" },
    ]);
    const [session] = sessionsOf(store);
    // N300AA has no time and no photo: it stays after N200AA, typed before it.
    expect(session!.sightings.map((s) => s.registration)).toEqual(["N100AA", "N500AA", "N400AA", "N200AA", "N300AA"]);
  });
});
