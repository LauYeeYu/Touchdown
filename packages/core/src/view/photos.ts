// The words of the photo review and the viewer (docs/25, "The review"), shared by the Import page and `touchdown
// review`: an aircraft a photo may go with, by its registration over its airline and type, and what the agent read on
// a photo, in a sentence for the viewer and in short for a tile or a line.

import { series, sentenceGap, t } from "@touchdown/i18n";
import type { InboxPhoto, NewSighting, PhotoPick } from "../photos/inbox.ts";
import { pickRecord } from "../photos/inbox.ts";
import type { PhotoOwner } from "../photos/index.ts";
import type { RefIndex } from "../ref/index.ts";
import type { Store } from "../store.ts";
import { airlineLabel, typeName } from "./format.ts";

/** An aircraft as a chip or a line shows it: its registration, then its airline and type, or what it is. */
export interface PhotoAircraftLabel {
  registration: string;
  detail: string | null;
}

/** A record of the log: a sighting's registration over its airline and type, a flight's over its number. */
export function photoRecordLabel(store: Store, ref: RefIndex, table: PhotoOwner, id: string): PhotoAircraftLabel {
  if (table === "sightings") {
    const s = store.get("sightings", id);
    const detail = [s?.operatorId ? airlineLabel(s.operatorId, ref) : null, s?.typeCode ? typeName(s.typeCode, ref) : null].filter(Boolean).join(" · ");
    return { registration: s?.registration ?? t("ui.photos.noRegistration"), detail: detail || null };
  }
  const f = store.get("flights", id);
  return { registration: f?.registration ?? t("ui.photos.noRegistration"), detail: t("ui.photos.yourFlight", { flight: f?.flightNumber ?? "" }) };
}

/** A sighting the import would make: its registration over "New sighting" and what the lookups know of it. */
export function photoProposalLabel(n: NewSighting, ref: RefIndex): PhotoAircraftLabel {
  const about = [n.typeCode ? typeName(n.typeCode, ref) : n.model, n.operator ? (ref.operatorByCode(n.operator, n.date)?.name ?? n.operator) : null].filter(Boolean).join(" · ");
  return { registration: n.registration, detail: t("import.photos.newChip", { about, known: about ? "yes" : "no" }) };
}

/** A pick of the review, a record or a new sighting, as a label. */
export function photoPickLabel(store: Store, ref: RefIndex, k: PhotoPick, proposals: ReadonlyMap<PhotoPick, NewSighting>): PhotoAircraftLabel {
  const r = pickRecord(k);
  if (r) return photoRecordLabel(store, ref, r.table, r.id);
  const n = proposals.get(k);
  return n ? photoProposalLabel(n, ref) : { registration: k, detail: null };
}

/** "N123AB · Delta Air Lines · Boeing 737-900": a label on one line. */
export const photoLabelLine = (l: PhotoAircraftLabel) => (l.detail ? `${l.registration} · ${l.detail}` : l.registration);

/** What the agent read on a photo, as sentences: the registration and how, what it looks like, the others on it. */
export function photoReadingText(p: InboxPhoto, ref: RefIndex): string {
  const r = p.reading;
  if (!r) return t("import.photos.notRead");
  if (!r.aircraft) return t("import.photos.noAircraft");
  const how = r.registration ? t("import.photos.read", { how: r.how, registration: r.registration }) : t("import.photos.unreadable");
  const seen = [r.airline, r.type ? typeName(r.type, ref) : null].filter(Boolean).join(" · ");
  const others = (r.others ?? []).map((o) => o.registration ?? ([o.airline, o.type ? typeName(o.type, ref) : null].filter(Boolean).join(" ") || t("import.photos.unknownAircraft")));
  return [
    how,
    seen ? t("import.photos.seen", { what: seen }) : null,
    p.match || !r.registration ? null : p.proposal ? t("import.photos.notLogged") : t("import.photos.notThatDay"),
    others.length ? t("import.photos.alsoSeen", { aircraft: series(others) }) : null,
  ]
    .filter(Boolean)
    .join(sentenceGap());
}

/** What the agent read, in short, for a photo still to place: "Read N123AB · Delta Air Lines · Boeing 737-900". */
export function photoReadingShort(p: InboxPhoto, ref: RefIndex): string {
  const r = p.reading;
  if (!r?.aircraft) return r ? t("import.photos.noAircraft") : t("import.photos.notRead");
  return [r.registration ? t("import.photos.readShort", { registration: r.registration }) : t("import.photos.unreadShort"), r.airline, r.type ? typeName(r.type, ref) : null].filter(Boolean).join(" · ");
}
