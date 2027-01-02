// The aircraft on a photo, in the full-screen viewer (docs/25, "Photos of several aircraft"): a chip for each record the
// photo goes with, a button to take one off, the aircraft the agent saw but did not place as chips to add, and a
// select of that day's other records. Used by the review of a photos file and on a record's page.

import { photoCandidates, photoCandidatesAt, type PhotoOwner } from "@touchdown/core";
import { photoLabelLine, photoRecordLabel } from "@touchdown/core/view";
import { t } from "@touchdown/i18n";
import type { AppData } from "../data/app.ts";
import { Icon } from "../lib/icons.tsx";
import { Select, type SelectItem } from "./Select.tsx";

/** One aircraft as a chip shows it: its registration, then its airline and type, or what it is. */
export interface AircraftChip {
  key: string;
  registration: string;
  detail: string | null;
}

/** A record of the log as a chip: a sighting's registration over its airline and type, a flight's over its number. */
export const recordChip = (app: AppData, table: PhotoOwner, id: string): AircraftChip => ({ key: `${table}:${id}`, ...photoRecordLabel(app.store, app.ref, table, id) });

/** A chip's words on one line, for a select's option: "N123AB · Delta Air Lines · Boeing 737-900". */
export const chipLabel = photoLabelLine;

/**
 * The records of a day a photo may go with, by registration, leaving out those it has; with the photo's time, the
 * flights near it too, of the day before or after (core photoCandidatesAt), for a photo taken on board.
 */
export function dayChips(app: AppData, day: string | null, leave: ReadonlySet<string>, takenAt?: string | null): AircraftChip[] {
  const candidates = takenAt ? photoCandidatesAt(app.store, takenAt) : day ? photoCandidates(app.store, day) : [];
  return candidates
    .map((c) => recordChip(app, c.table, c.id))
    .filter((c) => !leave.has(c.key))
    .sort((a, b) => a.registration.localeCompare(b.registration) || chipLabel(a).localeCompare(chipLabel(b)));
}

export interface PhotoAircraftProps {
  /** The heading for screen readers and over the chips: "Aircraft in this photo", "Also in this photo". */
  label: string;
  chips: AircraftChip[];
  /** Take one off the photo; without it the chips have no button. */
  onRemove?: (key: string) => void;
  /** Aircraft seen on it and not placed: each adds with one press. */
  suggested?: AircraftChip[];
  /** The select's options: groups of chips' keys and labels. */
  options?: SelectItem[];
  onAdd?: (key: string) => void;
  /** Said where the chips would be when there are none. */
  empty?: string;
  /**
   * Said in the label's place when the photo is left out (`out`), its aircraft kept as they were, dimmed and out of
   * reach, so leaving it out and putting it back move nothing on the screen.
   */
  outNote?: string;
  out?: boolean;
}

export function PhotoAircraft({ label, chips, onRemove, suggested = [], options = [], onAdd, empty, outNote, out = false }: PhotoAircraftProps) {
  const canAdd = !!onAdd && options.some((o) => ("group" in o ? o.options.length > 0 : true));
  if (!chips.length && !suggested.length && !canAdd && !empty) return null;
  return (
    <div className={`photo-aircraft${out ? " is-out" : ""}`} role="group" aria-label={out && outNote ? outNote : label}>
      {/* The label and the note share one cell: the line keeps the height of the taller, whichever shows. */}
      <span className="photo-aircraft__label">
        <span aria-hidden={out && !!outNote} className={out && outNote ? "is-hidden" : undefined}>
          {label}
        </span>
        {outNote && (
          <span aria-hidden={!out} className={out ? undefined : "is-hidden"}>
            {outNote}
          </span>
        )}
      </span>
      <ul className="photo-aircraft__list" inert={out}>
        {chips.map((c) => (
          <li key={c.key} className="photo-aircraft__chip">
            <span className="photo-aircraft__words">
              <b>{c.registration}</b>
              {c.detail && <span>{c.detail}</span>}
            </span>
            {onRemove && (
              <button type="button" className="photo-aircraft__remove" onClick={() => onRemove(c.key)} aria-label={t("ui.photos.takeOff", { registration: c.registration })} title={t("ui.photos.takeOff", { registration: c.registration })}>
                <Icon name="x" />
              </button>
            )}
          </li>
        ))}
        {!chips.length && empty && <li className="photo-aircraft__empty">{empty}</li>}
        {onAdd &&
          suggested.map((c) => (
            <li key={c.key}>
              <button type="button" className="photo-aircraft__suggest" onClick={() => onAdd(c.key)} aria-label={t("ui.photos.addOne", { aircraft: chipLabel(c) })}>
                <Icon name="plus" />
                <span className="photo-aircraft__words">
                  <b>{c.registration}</b>
                  {c.detail && <span>{c.detail}</span>}
                </span>
              </button>
            </li>
          ))}
        {canAdd && (
          <li>
            <Select value="" options={options} onChange={(v) => v && onAdd!(v)} label={t("ui.photos.addAircraft")} placeholder={t("ui.photos.addAircraft")} search={t("ui.photos.searchAircraft")} className="photo-viewer__select" />
          </li>
        )}
      </ul>
    </div>
  );
}
