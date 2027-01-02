// A record's own photos on its page (docs/25, "Viewing"): thumbnails that open the viewer, and adding photos from
// this device (docs/25, "Adding photos in the web app"). The first photo is the record's picture. In the viewer, the
// other aircraft on a photo are its other records, added and taken off there (docs/25, "Photos of several aircraft"),
// and a photo is made the aircraft's photo there (docs/25, "The aircraft's photo"). On a share link the photos show
// without the controls.

import { useRef, useState, type ReactNode } from "react";
import { aircraftPicture, photoDay, photoRecords, photosOf, pictureChoices, pictureFor, type Photo, type PhotoOwner } from "@touchdown/core";
import { photoAircraftDetails } from "@touchdown/core/view";
import { codeStyle } from "../lib/codes.ts";
import { series, t } from "@touchdown/i18n";
import { useApp } from "../data/context.tsx";
import { dateTimeYearLabel } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { addPhotoFiles, PhotoAddFailed } from "../lib/photos.ts";
import { toast } from "./overlay.tsx";
import { PhotoStrip, PhotoViewer } from "./OwnPhotos.tsx";
import { chipLabel, dayChips, PhotoAircraft, recordChip } from "./PhotoAircraft.tsx";

export function RecordPhotos({ table, id, name }: { table: PhotoOwner; id: string; name: string }) {
  const { app } = useApp();
  const photos = photosOf(app.store, table, id);
  const [viewing, setViewing] = useState<number | null>(null);
  const [adding, setAdding] = useState<{ done: number; count: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const canAdd = !app.readOnly && !!app.sync;
  if (app.readOnly && !photos.length) return null;

  // The photo's rows for its other records: the other aircraft on it.
  const others = (p: Photo) => photoRecords(app.store, p.file).filter((r) => !(r.ownerTable === table && r.ownerId === id));
  const record = table === "sightings" ? app.store.get("sightings", id) : app.store.get("flights", id);
  const recordDay = table === "sightings" ? (app.store.get("sightings", id)?.seenOn ?? null) : null;
  const panel = (p: Photo) => {
    const rows = others(p);
    const chips = rows.map((r) => recordChip(app, r.ownerTable as PhotoOwner, r.ownerId));
    if (app.readOnly) return chips.length ? <PhotoAircraft label={t("ui.photos.also")} chips={chips} /> : null;
    const day = photoDay(p.takenAt) ?? recordDay;
    const choices = dayChips(app, day, new Set([`${table}:${id}`, ...chips.map((c) => c.key)]));
    return (
      <PhotoAircraft
        label={t("ui.photos.also")}
        chips={chips}
        onRemove={(key) => {
          const row = rows.find((r) => `${r.ownerTable}:${r.ownerId}` === key);
          if (row) app.removePhoto(row.id);
        }}
        options={choices.length ? [{ group: t("ui.photos.thatDay"), options: choices.map((c) => ({ value: c.key, label: chipLabel(c) })) }] : []}
        onAdd={(key) => {
          const [owner, ownerId] = key.split(":") as [PhotoOwner, string];
          app.addPhotoTo(p.id, { table: owner, id: ownerId });
        }}
      />
    );
  };

  const add = async (files: File[]) => {
    if (!files.length) return;
    setProblem(null);
    setAdding({ done: 0, count: files.length });
    try {
      const added = await addPhotoFiles(app, { table, id }, files, (done) => setAdding({ done, count: files.length }));
      toast(t("ui.photos.added", { count: added }));
    } catch (e) {
      const f = e instanceof PhotoAddFailed ? e : null;
      setProblem(f ? t("ui.photos.addFailed", { reason: f.reason, file: f.file ?? "" }) : String(e));
    } finally {
      setAdding(null);
    }
  };

  return (
    <section className="record-photos" aria-label={t("ui.photos.title")}>
      <div className="record-photos__head">
        <h2 className="form-section">{t("ui.photos.title")}</h2>
        {canAdd && (
          <button type="button" className="btn btn--quiet btn--small" disabled={!!adding} onClick={() => input.current?.click()}>
            <Icon name={adding ? "loader-circle" : "image-plus"} />
            {adding ? t("ui.photos.adding", { done: adding.done, count: adding.count }) : t("ui.photos.add")}
          </button>
        )}
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          className="visually-hidden"
          tabIndex={-1}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            void add(files);
          }}
        />
      </div>
      {photos.length > 0 ? (
        <PhotoStrip photos={photos} alt={(i) => t("ui.photos.alt", { name, n: i + 1 })} onOpen={setViewing} />
      ) : (
        <p className="record-photos__none">{canAdd ? t("ui.photos.none") : t("ui.photos.noneNoStorage")}</p>
      )}
      {problem && (
        <p className="status-line status-line--check" role="alert">
          <Icon name="triangle-alert" />
          <span>{problem}</span>
        </p>
      )}
      {viewing !== null && photos.length > 0 && (
        <PhotoViewer
          photos={photos}
          start={viewing}
          alt={(p) => t("ui.photos.alt", { name, n: photos.indexOf(p) + 1 })}
          onClose={() => setViewing(null)}
          caption={(p) => (
            <>
              {name}
              <small>{p.takenAt ? dateTimeYearLabel(p.takenAt) : t("ui.photos.noTime")}</small>
            </>
          )}
          panel={panel}
          aircraft={(p) => photoAircraftDetails(app.store, app.ref, p.file, codeStyle())}
          credit={creditOf(app)}
          actions={
            app.readOnly
              ? undefined
              : (p, i) => (
                  <>
                    {i > 0 && (
                      <button type="button" className="photo-viewer__text-btn" onClick={() => app.orderPhotos([p.id, ...photos.filter((x) => x.id !== p.id).map((x) => x.id)])}>
                        {t("ui.photos.makeFirst")}
                      </button>
                    )}
                    {i === 0 && photos.length > 1 && <span className="photo-viewer__first">{t("ui.photos.isFirst")}</span>}
                    {record?.airframeId && <AircraftPhotoChoice airframeId={record.airframeId} photo={p} />}
                    <button
                      type="button"
                      className="photo-viewer__text-btn"
                      onClick={() => {
                        if (!window.confirm(t("ui.photos.removeConfirm"))) return;
                        app.removePhoto(p.id);
                        if (photos.length <= 1) setViewing(null);
                        else setViewing(Math.min(i, photos.length - 2));
                      }}
                    >
                      {t("ui.photos.remove")}
                    </button>
                  </>
                )
          }
        />
      )}
    </section>
  );
}

/**
 * Photos to look at, with no controls: an aircraft's on its page, a sighting's on a share link. `also` names the other
 * aircraft on a photo, where the page knows them.
 */
export function PhotoSection({ photos, name, also, actions }: { photos: Photo[]; name: string; also?: (p: Photo) => string[]; actions?: (p: Photo, i: number) => ReactNode }) {
  const { app } = useApp();
  const [viewing, setViewing] = useState<number | null>(null);
  return (
    <section className="section">
      <div className="section__head">
        <h2 className="section__title">{t("ui.photos.title")}</h2>
        <span className="section__aside">{t("ui.photos.total", { count: photos.length })}</span>
      </div>
      <PhotoStrip photos={photos} alt={(i) => t("ui.photos.alt", { name, n: i + 1 })} onOpen={setViewing} />
      {viewing !== null && (
        <PhotoViewer
          photos={photos}
          start={viewing}
          alt={(p) => t("ui.photos.alt", { name, n: photos.indexOf(p) + 1 })}
          onClose={() => setViewing(null)}
          aircraft={(p) => photoAircraftDetails(app.store, app.ref, p.file, codeStyle())}
          credit={creditOf(app)}
          actions={actions}
          caption={(p) => {
            const more = also?.(p) ?? [];
            return (
              <>
                {name}
                <small>{p.takenAt ? dateTimeYearLabel(p.takenAt) : t("ui.photos.noTime")}</small>
                {more.length > 0 && <small>{t("ui.photos.alsoIn", { aircraft: series(more) })}</small>}
              </>
            );
          }}
        />
      )}
    </section>
  );
}

/**
 * The viewer's choice of an aircraft's photo (docs/25, "The aircraft's photo"): a mark on the one it shows, its newest
 * until one is chosen, and a button on the others.
 */
export function AircraftPhotoChoice({ airframeId, photo }: { airframeId: string; photo: Photo }) {
  const { app } = useApp();
  // One photo of the outside is its photo whatever is chosen, and a cockpit or a cabin is never one.
  const choices = pictureChoices(app.store, "airframes", airframeId);
  if (choices.length < 2 || !choices.some((p) => p.file === photo.file)) return null;
  if (aircraftPicture(app.store, airframeId)?.file === photo.file) return <span className="photo-viewer__first">{t("ui.photos.isAircraft")}</span>;
  return (
    <button type="button" className="photo-viewer__text-btn" onClick={() => app.setPicture("airframes", airframeId, photo.file)}>
      {t("ui.photos.makeAircraft")}
    </button>
  );
}

/**
 * The photo a flight shows, chosen among its aircraft's (docs/25, "The aircraft's photo"): the aircraft's photo until
 * another is chosen, such as one in the special livery it flew in. A button that opens them in the viewer, starting
 * at the one shown.
 */
export function FlightPhotoChoice({ flightId, name }: { flightId: string; name: string }) {
  const { app } = useApp();
  const [viewing, setViewing] = useState<number | null>(null);
  const f = app.store.get("flights", flightId);
  const photos = pictureChoices(app.store, "flights", flightId);
  if (app.readOnly || !f || photos.length < 2) return null;
  const shown = pictureFor(app.store, "flights", flightId, f.airframeId);
  // Shown because it was chosen, or as the flight's own first photo; otherwise as its aircraft's photo.
  const forFlight = (!!f.picture && f.picture === shown?.file) || photosOf(app.store, "flights", flightId).some((p) => p.file === shown?.file);
  return (
    <>
      <button type="button" className="btn btn--quiet btn--small" onClick={() => setViewing(Math.max(0, photos.findIndex((p) => p.file === shown?.file)))}>
        <Icon name="images" />
        {t("flights.detail.aircraft.choosePhoto")}
      </button>
      {viewing !== null && (
        <PhotoViewer
          photos={photos}
          start={viewing}
          alt={(p) => t("ui.photos.alt", { name, n: photos.indexOf(p) + 1 })}
          onClose={() => setViewing(null)}
          aircraft={(p) => photoAircraftDetails(app.store, app.ref, p.file, codeStyle())}
          credit={creditOf(app)}
          caption={(p) => (
            <>
              {name}
              <small>{p.takenAt ? dateTimeYearLabel(p.takenAt) : t("ui.photos.noTime")}</small>
            </>
          )}
          actions={(p) =>
            p.file === shown?.file ? (
              <>
                <span className="photo-viewer__first">{forFlight ? t("ui.photos.isForFlight") : t("ui.photos.isAircraft")}</span>
                {f.picture && (
                  <button type="button" className="photo-viewer__text-btn" onClick={() => app.setPicture("flights", flightId, null)}>
                    {t("ui.photos.useAircraft")}
                  </button>
                )}
              </>
            ) : (
              <button type="button" className="photo-viewer__text-btn" onClick={() => app.setPicture("flights", flightId, p.file)}>
                {t("ui.photos.showForFlight")}
              </button>
            )
          }
        />
      )}
    </>
  );
}

/** Who took the user's photos, as their credit says it: "Your photo", or "Photo by Sam" on a whole log's link. */
function creditOf(app: ReturnType<typeof useApp>["app"]): string | null {
  if (!app.readOnly) return t("ui.photos.yours");
  return app.sharedBy ? t("ui.photos.by", { name: app.sharedBy }) : null;
}
