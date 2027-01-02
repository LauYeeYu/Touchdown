// The user's own photos (docs/25, "Viewing"): a photo in a card or a thumbnail, its blurred preview first, and the
// full-screen viewer, where a photo opens at the size of the screen as its export, zooms to read a registration, shows
// its details as a photo site's photo page does (its aircraft, where and when it was taken, the camera and exposure),
// and downloads the export. Used on records' pages, on share links and in the review of a photos file.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { PHOTO_KINDS, type Photo, type PhotoKind, type PhotoSize } from "@touchdown/core";
import { photoCameraDetails, photoKindName, type PhotoAircraftDetails } from "@touchdown/core/view";
import { t } from "@touchdown/i18n";
import { useModal } from "../lib/dialog.ts";
import { Icon } from "../lib/icons.tsx";
import { copySize, halvedPhotoUrl, halvings, usePhotoFacts, usePhotoFile, type PhotoState } from "../lib/photos.ts";
import { toast } from "./overlay.tsx";
import { Select } from "./Select.tsx";

/** What a photo needs to be shown: its file, its size and its preview. Rows of the log and of a photos file both have it. */
export type ShownPhoto = Pick<Photo, "file" | "width" | "height" | "preview"> & Partial<Pick<Photo, "source" | "takenAt">>;

/**
 * A photo filling its box (as `.photo` cards do), the preview under it until it is read. A photo whose file is gone
 * shows a grey frame saying so; one that cannot be read now (offline, or no storage here) keeps its preview.
 */
export function OwnPhoto({ photo, size = "display", alt, className = "" }: { photo: ShownPhoto; size?: PhotoSize; alt: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  // Read once it comes near the screen: a review of hundreds of photos does not ask for every one at once.
  const near = useNear(box);
  const { url, state } = usePhotoFile(near ? photo : null, size);
  const [nw, nh] = copySize(photo, size);
  const shown = useFitted(url, box, nw, nh);
  const [loaded, setLoaded] = useState(false);
  const preview = photo.preview ? ({ "--preview": `url("${photo.preview}")` } as CSSProperties) : undefined;
  return (
    <div ref={box} className={`photo own-photo${loaded ? " is-ready" : ""}${state === "missing" ? " is-missing" : ""}${className ? ` ${className}` : ""}`} style={preview}>
      {shown && <img src={shown} alt={alt} decoding="async" className={loaded ? "is-loaded" : ""} onLoad={() => setLoaded(true)} />}
      {state === "missing" && (
        <span className="own-photo__gone">
          <Icon name="image-off" />
          {t("ui.photos.missing")}
        </span>
      )}
    </div>
  );
}

/**
 * The URL to show a copy `nw` × `nh` pixels at, filling `box`: its own, or, once made, the copy halved as often as the
 * box allows (`halvings`, lib/photos.ts), so a 2,048 px copy in a card is not shrunk four times over by the browser.
 * When the box changes size, the copy shown stays until the one for the new size is made.
 */
function useFitted(url: string | null, box: RefObject<HTMLElement | null>, nw: number, nh: number): string | null {
  const [area, setArea] = useState<[number, number] | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setArea((a) => (a && a[0] === el.clientWidth && a[1] === el.clientHeight ? a : [el.clientWidth, el.clientHeight])));
    ro.observe(el);
    return () => ro.disconnect();
  }, [box]);
  const times = url && area ? halvings([nw, nh], area, window.devicePixelRatio || 1) : null;
  const [made, setMade] = useState<{ from: string; times: number; url: string } | null>(null);
  useEffect(() => {
    if (!url || !times) return;
    let live = true;
    void halvedPhotoUrl(url, times).then((half) => live && setMade({ from: url, times, url: half ?? url }));
    return () => {
      live = false;
    };
  }, [url, times]);
  if (!url || times === null) return null;
  if (times === 0) return url;
  return made?.from === url ? made.url : null;
}

/** Whether the element has come within a screen's height of the screen: once it has, it stays so. */
function useNear(el: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (near || !node) return;
    if (typeof IntersectionObserver === "undefined") return setNear(true);
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "100% 0px" });
    seen.observe(node);
    return () => seen.disconnect();
  }, [el, near]);
  return near;
}

/** A record's photos as thumbnails; each opens the viewer at it. */
export function PhotoStrip({ photos, alt, onOpen }: { photos: ShownPhoto[]; alt: (i: number) => string; onOpen: (i: number) => void }) {
  return (
    <ul className="photo-strip">
      {photos.map((p, i) => (
        <li key={p.file}>
          <button type="button" className="photo-strip__item" onClick={() => onOpen(i)} aria-label={t("ui.photos.open", { n: i + 1, count: photos.length })}>
            <OwnPhoto photo={p} size="thumb" alt={alt(i)} />
          </button>
        </li>
      ))}
    </ul>
  );
}

const MIN_DRAG = 4;

/**
 * A photo fitted to its box that zooms (the wheel, a pinch, a double click or tap, the keys) and pans (a drag). The
 * 2,048 px copy shows while the export itself is read, which then takes its place: the photo as it was exported.
 */
function ZoomImage({ photo, original, alt, zoomRef }: { photo: ShownPhoto; original: PhotoState; alt: string; zoomRef: (z: { by: (f: number) => void; reset: () => void; zoomed: boolean }) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  // The photo being looked at: read before every thumbnail still waiting.
  const display = usePhotoFile(photo, "display", true);
  const [originalIn, setOriginalIn] = useState(false);
  const [copyIn, setCopyIn] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ s: number; x: number; y: number; d: number; mx: number; my: number; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setArea({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setArea({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const w = photo.width ?? 3;
  const h = photo.height ?? 2;
  const fit = area.w && area.h ? Math.min(area.w / w, area.h / h) : 0;
  const fw = w * fit;
  const fh = h * fit;
  // Up to two screen pixels for each of the export's.
  const most = Math.max(2, (w / Math.max(1, fw)) * 2);

  const clamp = useCallback(
    (s: number, x: number, y: number) => {
      const ss = Math.min(most, Math.max(1, s));
      const ox = Math.max(0, (fw * ss - area.w) / 2);
      const oy = Math.max(0, (fh * ss - area.h) / 2);
      return { s: ss, x: Math.min(ox, Math.max(-ox, x)), y: Math.min(oy, Math.max(-oy, y)) };
    },
    [most, fw, fh, area.w, area.h],
  );

  /** Zoom by `f` about a point given from the box's centre. */
  const zoomAt = useCallback((f: number, px: number, py: number) => setView((v) => clamp(v.s * f, px - ((px - v.x) * (v.s * f)) / v.s, py - ((py - v.y) * (v.s * f)) / v.s)), [clamp]);

  useEffect(() => {
    zoomRef({ by: (f) => zoomAt(f, 0, 0), reset: () => setView({ s: 1, x: 0, y: 0 }), zoomed: view.s > 1.01 });
  }, [zoomRef, zoomAt, view.s]);

  const fromCentre = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { px: e.clientX - r.left - r.width / 2, py: e.clientY - r.top - r.height / 2 };
  };

  // The view as it is now, for a gesture that starts from it.
  const shown = useRef(view);
  shown.current = view;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // A trackpad pinch arrives as the wheel with ctrlKey set, but in Safari as gesture events, each with its scale
    // from the gesture's start. Unless the photo takes them, Safari zooms the page instead: the fitted photo made
    // larger, and never the export. A touch screen's pinch is the pointers' (below).
    let pinch: { s: number; x: number; y: number; px: number; py: number } | null = null;
    // Not passive: the page must not scroll or zoom under the photo.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (pinch) return;
      const { px, py } = fromCentre(e);
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), px, py);
    };
    const gestureStart = (e: Event) => {
      if (pointers.current.size) return;
      e.preventDefault();
      const v = shown.current;
      pinch = { s: v.s, x: v.x, y: v.y, ...fromCentre(e as Event & { clientX: number; clientY: number }) };
    };
    const gestureChange = (e: Event) => {
      if (!pinch) return;
      e.preventDefault();
      const { s: s0, x, y, px, py } = pinch;
      const s = s0 * (e as Event & { scale: number }).scale;
      setView(clamp(s, px - ((px - x) * s) / s0, py - ((py - y) * s) / s0));
    };
    const gestureEnd = (e: Event) => {
      if (!pinch) return;
      e.preventDefault();
      pinch = null;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", gestureStart);
    el.addEventListener("gesturechange", gestureChange);
    el.addEventListener("gestureend", gestureEnd);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", gestureStart);
      el.removeEventListener("gesturechange", gestureChange);
      el.removeEventListener("gestureend", gestureEnd);
    };
  }, [zoomAt, clamp]);

  const toggle = (e: { clientX: number; clientY: number }) => {
    if (view.s > 1.01) setView({ s: 1, x: 0, y: 0 });
    else {
      const { px, py } = fromCentre(e);
      // The export's pixels at their own size, or at least two and a half times the fitted photo.
      zoomAt(Math.max(2.5, w / Math.max(1, fw) / window.devicePixelRatio), px, py);
    }
  };

  const lastTap = useRef(0);
  const onPointerDown = (e: React.PointerEvent) => {
    box.current!.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...pointers.current.values()];
    const mx = ps.reduce((n, p) => n + p.x, 0) / ps.length;
    const my = ps.reduce((n, p) => n + p.y, 0) / ps.length;
    const d = ps.length > 1 ? Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y) : 0;
    gesture.current = { s: view.s, x: view.x, y: view.y, d, mx, my, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const ps = [...pointers.current.values()];
    const mx = ps.reduce((n, p) => n + p.x, 0) / ps.length;
    const my = ps.reduce((n, p) => n + p.y, 0) / ps.length;
    if (Math.hypot(mx - g.mx, my - g.my) > MIN_DRAG) g.moved = true;
    if (ps.length > 1 && g.d) {
      g.moved = true;
      const f = Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y) / g.d;
      const { px, py } = fromCentre({ clientX: g.mx, clientY: g.my });
      const s = g.s * f;
      setView(clamp(s, px - ((px - g.x) * s) / g.s + (mx - g.mx), py - ((py - g.y) * s) / g.s + (my - g.my)));
    } else setView(clamp(g.s, g.x + (mx - g.mx), g.y + (my - g.my)));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!pointers.current.size) {
      gesture.current = null;
      // A second tap soon after the first, in place: as a double click.
      if (g && !g.moved && e.pointerType !== "mouse") {
        const now = performance.now();
        if (now - lastTap.current < 320) {
          lastTap.current = 0;
          toggle(e);
        } else lastTap.current = now;
      }
    } else {
      const ps = [...pointers.current.values()];
      gesture.current = { s: view.s, x: view.x, y: view.y, d: 0, mx: ps[0]!.x, my: ps[0]!.y, moved: true };
    }
  };

  // The loading bar and its words sit on the photo's own edges; zoomed, the photo fills the stage, and so do they.
  const fitted = view.s <= 1.01 && fw > 0;
  const edges = fitted ? { left: (area.w - fw) / 2, width: fw, top: (area.h - fh) / 2 } : undefined;
  const corner = fitted ? { left: (area.w - fw) / 2 + 10, bottom: (area.h - fh) / 2 + 10 } : undefined;
  return (
    <div
      ref={box}
      className={`zoom${view.s > 1.01 ? " is-zoomed" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={(e) => toggle(e)}
    >
      <div className="zoom__layer" style={{ width: fw, height: fh, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`, backgroundImage: photo.preview ? `url("${photo.preview}")` : undefined }}>
        {/* The copy fades in over the blurred preview; the export, laid over it, fades in only once it is decoded, so
            the photo never blinks while a large file is drawn. */}
        {display.url && <img className={`zoom__copy${copyIn ? " is-in" : ""}`} src={display.url} alt={alt} draggable={false} decoding="async" onLoad={() => setCopyIn(true)} />}
        {original.url && (
          <img
            className={`zoom__full${originalIn ? " is-in" : ""}`}
            src={original.url}
            alt=""
            draggable={false}
            decoding="async"
            onLoad={(e) => {
              const img = e.currentTarget;
              void img
                .decode()
                .catch(() => undefined)
                .then(() => setOriginalIn(true));
            }}
          />
        )}
      </div>
      {display.state === "missing" && (
        <span className="zoom__gone">
          <Icon name="image-off" />
          {t("ui.photos.missing")}
        </span>
      )}
      {!originalIn && (original.state === "loading" || (original.state === "ready" && !!original.url)) && display.state !== "missing" && (
        <>
          {/* A bar along the top runs while the export is on its way. */}
          <span className="zoom__bar" aria-hidden="true" style={edges} />
          <span className="zoom__loading" role="status" style={corner}>
            <Icon name="loader-circle" className="icon spin" />
            {t("ui.photos.loadingFull")}
          </span>
        </>
      )}
    </div>
  );
}

export interface ViewerProps<P extends ShownPhoto> {
  photos: P[];
  start: number;
  /** The words under a photo: what it shows and when it was taken. */
  caption: (p: P) => ReactNode;
  /** Controls for the photo shown, beside its caption. */
  actions?: (p: P, i: number) => ReactNode;
  /** A row under the caption across the viewer's width: the aircraft on the photo. */
  panel?: (p: P, i: number) => ReactNode;
  /** Opened on this photo's neighbour by the viewer's own buttons or keys. */
  onMove?: (i: number) => void;
  /** The aircraft on a photo in the log, for its details (core photoAircraftDetails). */
  aircraft?: (p: P) => PhotoAircraftDetails[];
  /** Who took it: "Your photo", or "Photo by Sam" on a whole log's link. */
  credit?: string | null;
  alt: (p: P) => string;
  onClose: () => void;
}

/** Whether this browser can hand a photo to the system's share sheet: phones, and some browsers on a computer. */
const canShareFiles = () => typeof navigator.canShare === "function" && navigator.canShare({ files: [new File([], "photo.jpg", { type: "image/jpeg" })] });

/**
 * The export as a file for the share sheet, made as soon as it is read: a browser opens the share sheet only inside the
 * press itself, with no time to read a file first. Null until then, and where the browser cannot share files.
 */
function useShareFile(url: string | null, name: string, can: boolean): File | null {
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    setFile(null);
    if (!url || !can) return;
    let live = true;
    void fetch(url)
      .then((r) => r.blob())
      .then(
        (b) => live && setFile(new File([b], name, { type: b.type || "image/jpeg" })),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [url, name, can]);
  return file;
}

/** The photo to the system's share sheet; closing the sheet without choosing is no fault. */
function sharePhoto(file: File) {
  navigator.share({ files: [file] }).catch((e: unknown) => {
    if ((e as DOMException).name === "AbortError") return;
    toast(t("ui.photos.shareFailed", { problem: (e as Error).message }));
  });
}

/** Whether the details are open, kept in this browser: open at first where there is room for them. */
const DETAILS_KEY = "td-photo-details";
function detailsAtFirst(): boolean {
  try {
    const kept = localStorage.getItem(DETAILS_KEY);
    if (kept !== null) return kept === "1";
  } catch {
    // Not kept: by the screen's width.
  }
  return window.matchMedia("(min-width: 1100px)").matches;
}

/** A record's photos over the page, one at a time, with the next and previous ones; Escape or the close button ends it. */
export function PhotoViewer<P extends ShownPhoto>({ photos, start, caption, actions, panel, aircraft, credit, alt, onClose, onMove }: ViewerProps<P>) {
  const { ref, close, props } = useModal(onClose);
  const [i, setI] = useState(Math.min(start, photos.length - 1));
  const zoom = useRef<{ by: (f: number) => void; reset: () => void; zoomed: boolean } | null>(null);
  const setZoom = useCallback((z: { by: (f: number) => void; reset: () => void; zoomed: boolean }) => (zoom.current = z), []);
  const p = photos[i];
  // The export, read as soon as the photo opens: shown, read for its details, and downloaded.
  const original = usePhotoFile(p ?? null, "original", true);
  const facts = usePhotoFacts(p ?? null, original.state === "ready");
  // Shared as it is downloaded: the export, under its own file name.
  const [shareable] = useState(canShareFiles);
  const fileName = p ? (p.source ?? `${p.file}.jpg`) : "";
  const shareFile = useShareFile(original.url, fileName, shareable);
  const [details, setDetails] = useState(detailsAtFirst);
  const toggleDetails = () => {
    setDetails((d) => {
      try {
        localStorage.setItem(DETAILS_KEY, d ? "0" : "1");
      } catch {
        // Not kept: open as now until the viewer closes.
      }
      return !d;
    });
  };

  useEffect(() => {
    ref.current?.showModal();
  }, [ref]);

  const go = (d: number) => {
    const to = (i + d + photos.length) % photos.length;
    setI(to);
    onMove?.(to);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("select, input, textarea, [role=listbox]")) return;
    if (e.key === "+" || e.key === "=") zoom.current?.by(1.4);
    else if (e.key === "-") zoom.current?.by(1 / 1.4);
    else if (e.key === "0") zoom.current?.reset();
    else if (e.key === "ArrowRight" && photos.length > 1 && !zoom.current?.zoomed) go(1);
    else if (e.key === "ArrowLeft" && photos.length > 1 && !zoom.current?.zoomed) go(-1);
    else return;
    e.preventDefault();
  };

  if (!p) return null;
  return (
    <dialog ref={ref} className={`photo-viewer${details ? " has-details" : ""}`} aria-label={t("ui.photos.viewer")} onKeyDown={onKey} {...props}>
      <div className="photo-viewer__bar">
        <span className="photo-viewer__count">{photos.length > 1 ? t("ui.photos.count", { n: i + 1, count: photos.length }) : ""}</span>
        <span className="photo-viewer__tools">
          <button type="button" className="photo-viewer__btn" onClick={toggleDetails} aria-pressed={details} aria-label={t("ui.photos.details.title")} title={t("ui.photos.details.title")}>
            <Icon name="info" />
          </button>
          <a
            className={`photo-viewer__btn${original.url ? "" : " is-waiting"}`}
            href={original.url ?? undefined}
            download={p.source ?? `${p.file}.jpg`}
            aria-disabled={!original.url}
            aria-label={t("ui.photos.download")}
            title={t("ui.photos.download")}
          >
            <Icon name={original.url ? "download" : "loader-circle"} />
          </a>
          {shareable && (
            <button
              type="button"
              className={`photo-viewer__btn${shareFile ? "" : " is-waiting"}`}
              aria-disabled={!shareFile}
              onClick={() => shareFile && sharePhoto(shareFile)}
              aria-label={t("ui.photos.share")}
              title={t("ui.photos.share")}
            >
              <Icon name={shareFile ? "share-2" : "loader-circle"} />
            </button>
          )}
          <button type="button" className="photo-viewer__btn" onClick={() => zoom.current?.by(1 / 1.4)} aria-label={t("ui.photos.zoomOut")} title={t("ui.photos.zoomOut")}>
            <Icon name="zoom-out" />
          </button>
          <button type="button" className="photo-viewer__btn" onClick={() => zoom.current?.by(1.4)} aria-label={t("ui.photos.zoomIn")} title={t("ui.photos.zoomIn")}>
            <Icon name="zoom-in" />
          </button>
          <button type="button" className="photo-viewer__btn" onClick={close} aria-label={t("common.close")} title={t("common.close")}>
            <Icon name="x" />
          </button>
        </span>
      </div>
      <div className="photo-viewer__stage">
        <ZoomImage key={p.file} photo={p} original={original} alt={alt(p)} zoomRef={setZoom} />
        {photos.length > 1 && (
          <>
            <button type="button" className="photo-viewer__btn photo-viewer__prev" onClick={() => go(-1)} aria-label={t("ui.photos.previous")} title={t("ui.photos.previous")}>
              <Icon name="chevron-left" />
            </button>
            <button type="button" className="photo-viewer__btn photo-viewer__next" onClick={() => go(1)} aria-label={t("ui.photos.next")} title={t("ui.photos.next")}>
              <Icon name="chevron-right" />
            </button>
          </>
        )}
      </div>
      <div className="photo-viewer__foot">
        <div className="photo-viewer__caption">{caption(p)}</div>
        {actions && <div className="photo-viewer__actions">{actions(p, i)}</div>}
        {panel && <div className="photo-viewer__panel">{panel(p, i)}</div>}
      </div>
      <p className="photo-viewer__hint">{t("ui.photos.hint")}</p>
      {details && (
        <aside className="photo-details" aria-label={t("ui.photos.details.title")}>
          {(aircraft?.(p) ?? []).map((a) => (
            <section key={`${a.table}:${a.id}`} className="photo-details__aircraft">
              <h2 className="photo-details__registration">{a.registration}</h2>
              {a.about && <p className="photo-details__about">{a.about}</p>}
              {a.lines.length > 0 && <DetailList lines={a.lines} />}
            </section>
          ))}
          <DetailList lines={photoCameraDetails(facts?.facts ?? null, { takenAt: p.takenAt ?? null, width: p.width, height: p.height, source: p.source ?? null }, facts?.bytes ?? null)} />
          {!facts && original.state !== "missing" && <p className="photo-details__note">{t("ui.photos.details.reading")}</p>}
          {credit && <p className="photo-details__credit">{credit}</p>}
          {original.url && (
            <a className="photo-details__download" href={original.url} download={p.source ?? `${p.file}.jpg`}>
              <Icon name="download" />
              {t("ui.photos.download")}
            </a>
          )}
        </aside>
      )}
    </dialog>
  );
}

/**
 * What a photo shows, in the viewer (docs/25, "Kinds of photo"): the site's select as a dark pill, with the five kinds.
 * A photo of several aircraft has one kind, so the change is the photo's, on every record it goes with.
 */
export function PhotoKindSelect({ value, onChange }: { value: PhotoKind; onChange: (kind: PhotoKind) => void }) {
  return <Select value={value} options={PHOTO_KINDS.map((k) => ({ value: k, label: photoKindName(k) }))} onChange={onChange} label={t("ui.photos.kind")} className="photo-viewer__select photo-viewer__kind" />;
}

function DetailList({ lines }: { lines: { key: string; label: string; value: string }[] }) {
  return (
    <dl className="photo-details__list">
      {lines.map((l) => (
        <div key={l.key}>
          <dt>{l.label}</dt>
          <dd>{l.value}</dd>
        </div>
      ))}
    </dl>
  );
}
