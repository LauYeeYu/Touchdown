// A record's own photos on its page (docs/25, "Viewing"): thumbnails that open the viewer, and adding photos from
// this device (docs/25, "Adding photos in the web app"). The first photo is the record's picture. On a share link the
// photos show without the controls.

import { useRef, useState } from "react";
import { photosOf, type Photo, type PhotoOwner } from "@touchdown/core";
import { t } from "@touchdown/i18n";
import { useApp } from "../data/context.tsx";
import { dateTimeLabel } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { addPhotoFiles, PhotoAddFailed } from "../lib/photos.ts";
import { toast } from "./overlay.tsx";
import { PhotoStrip, PhotoViewer } from "./OwnPhotos.tsx";

export function RecordPhotos({ table, id, name }: { table: PhotoOwner; id: string; name: string }) {
  const { app } = useApp();
  const photos = photosOf(app.store, table, id);
  const [viewing, setViewing] = useState<number | null>(null);
  const [adding, setAdding] = useState<{ done: number; count: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const canAdd = !app.readOnly && !!app.sync;
  if (app.readOnly && !photos.length) return null;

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
              <small>{p.takenAt ? dateTimeLabel(p.takenAt) : t("ui.photos.noTime")}</small>
            </>
          )}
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

/** Photos to look at, with no controls: an aircraft's on its page, a sighting's on a share link. */
export function PhotoSection({ photos, name }: { photos: Photo[]; name: string }) {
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
          caption={(p) => (
            <>
              {name}
              <small>{p.takenAt ? dateTimeLabel(p.takenAt) : t("ui.photos.noTime")}</small>
            </>
          )}
        />
      )}
    </section>
  );
}
