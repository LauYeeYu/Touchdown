// The picture shown for an aircraft, a flight or a sighting (docs/25, "The aircraft's photo"), worked out from rows
// alone: the app reads them from its store (photos/index.ts), and the server from the log's files for a share link
// (share.ts), which uses no other part of core.

import type { Row } from "../schema/tables.ts";

/** A photo row's columns a picture is chosen by. */
export interface PicturePhoto {
  id: string;
  ownerTable: string;
  ownerId: string;
  file: string;
  position?: number | null;
  takenAt?: string | null;
  kind?: string | null;
}

/**
 * Whether a photo is exterior, the aircraft seen whole from outside (docs/25, "Kinds of photo"): only these are shown as an aircraft's
 * or a record's picture. A row from before kinds is one.
 */
export const isExterior = (p: Pick<PicturePhoto, "kind">): boolean => !p.kind || p.kind === "exterior";

/** What a page needs to show a photo as a picture: its file and its size, with its blurred preview. */
export type ShownPicture = Pick<Row<"photos">, "file" | "width" | "height" | "preview">;

/** The rows a picture is chosen from: the log's photos, flights and sightings, and its flights and aircraft by id. */
export interface PictureRows<P extends PicturePhoto> {
  readonly photos: readonly P[];
  readonly flights: readonly { id: string; airframeId?: string | null; scheduledDate?: string | null }[];
  readonly sightings: readonly { id: string; airframeId?: string | null; seenAt?: string | null; seenOn?: string | null }[];
  flight(id: string): { airframeId?: string | null; picture?: string | null } | null | undefined;
  airframe(id: string): { picture?: string | null } | null | undefined;
}

export function sortPhotos<P extends PicturePhoto>(photos: P[]): P[] {
  return photos.sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.takenAt ?? "").localeCompare(String(b.takenAt ?? "")) || a.id.localeCompare(b.id));
}

/** A record's photos in their order: by position, then by when they were taken. */
export function photosIn<P extends PicturePhoto>(rows: PictureRows<P>, ownerTable: "flights" | "sightings", ownerId: string): P[] {
  return sortPhotos(rows.photos.filter((p) => p.ownerTable === ownerTable && p.ownerId === ownerId));
}

/**
 * An aircraft's photos (docs/25, "Viewing"): those of its sightings and flights, newest first, each record's in its
 * own order. The one chosen as its picture keeps its place (docs/25, "The aircraft's photo").
 */
export function aircraftPhotosIn<P extends PicturePhoto>(rows: PictureRows<P>, airframeId: string): P[] {
  const records: { table: "flights" | "sightings"; id: string; day: string }[] = [
    ...rows.sightings.filter((s) => s.airframeId === airframeId).map((s) => ({ table: "sightings" as const, id: s.id, day: s.seenAt ?? s.seenOn ?? "" })),
    ...rows.flights.filter((f) => f.airframeId === airframeId).map((f) => ({ table: "flights" as const, id: f.id, day: f.scheduledDate ?? "" })),
  ];
  const by = new Map<string, P[]>();
  for (const p of rows.photos) {
    const k = `${p.ownerTable}/${p.ownerId}`;
    by.set(k, [...(by.get(k) ?? []), p]);
  }
  // A photo with two of its records (seen landing and logged again at the gate) shows once.
  const seen = new Set<string>();
  return records
    .filter((r) => by.has(`${r.table}/${r.id}`))
    .sort((a, b) => b.day.localeCompare(a.day))
    .flatMap((r) => sortPhotos(by.get(`${r.table}/${r.id}`)!))
    .filter((p) => !seen.has(p.file) && !!seen.add(p.file));
}

/** An aircraft's picture: the photo chosen, while it is one of its exterior photos, else its newest exterior one. */
export function aircraftPictureIn<P extends PicturePhoto>(rows: PictureRows<P>, airframeId: string): P | null {
  const photos = aircraftPhotosIn(rows, airframeId).filter(isExterior);
  const chosen = rows.airframe(airframeId)?.picture;
  return (chosen ? photos.find((p) => p.file === chosen) : undefined) ?? photos[0] ?? null;
}

/**
 * The photos a picture is chosen from: an aircraft's exterior ones, and for a flight its aircraft's, or its own when it
 * has no aircraft.
 */
export function pictureChoicesIn<P extends PicturePhoto>(rows: PictureRows<P>, table: "airframes" | "flights", id: string): P[] {
  if (table === "airframes") return aircraftPhotosIn(rows, id).filter(isExterior);
  const f = rows.flight(id);
  if (!f) return [];
  return (f.airframeId ? aircraftPhotosIn(rows, f.airframeId) : photosIn(rows, "flights", id)).filter(isExterior);
}

/**
 * The picture for a record: for a flight, the photo chosen for it among its aircraft's; else the record's own first
 * exterior photo, else its aircraft's picture. A cockpit or a cabin is never a record's picture.
 */
export function pictureIn<P extends PicturePhoto>(rows: PictureRows<P>, ownerTable: "flights" | "sightings", ownerId: string, airframeId?: string | null): P | null {
  if (ownerTable === "flights") {
    const chosen = rows.flight(ownerId)?.picture;
    const hit = chosen ? pictureChoicesIn(rows, "flights", ownerId).find((p) => p.file === chosen) : null;
    if (hit) return hit;
  }
  return photosIn(rows, ownerTable, ownerId).find(isExterior) ?? (airframeId ? aircraftPictureIn(rows, airframeId) : null);
}
