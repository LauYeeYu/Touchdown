// Share or download a map as an image (docs/23-tracks-and-maps.md, "Export: figure"; docs/31-ui.md, "Image"): a
// preview of the image as it will be saved, drawn again on every change, its map moving to make room when the
// statistics come or go, and its choices: the format, the size, light or dark, the statistics and, on a busy map, the
// airport codes. The choices are kept in this browser for the next
// image. Share hands the file to the system's share sheet where the browser can, else it is downloaded. Opened from a
// flight's page, Flights and Home; the page gives what the image shows (lib/figure.ts, FigureContent).

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { t } from "@touchdown/i18n";
import { canShareFile, download, shareFile } from "../lib/download.ts";
import { canEncode, COLOURS, drawFigureLayers, figureFile, FIGURE_FORMATS, FIGURE_SIZES, mapMove, MAX_LABELS, pageTheme, placeCount, prepareFigure, type FigureContent, type FigureFormat, type FigureLayers, type FigureSize, type FigureTheme } from "../lib/figure.ts";
import { Icon } from "../lib/icons.tsx";
import { nf } from "../lib/format.ts";
import { Select } from "./Select.tsx";
import { openModal, readiness, useModal } from "../lib/dialog.ts";
import { localJson, setLocalValue } from "../lib/localValue.ts";
import { reducedMotion } from "../lib/reducedMotion.ts";

interface Choice {
  format: FigureFormat;
  size: FigureSize;
  theme: FigureTheme;
  stats: boolean;
  codes: boolean;
}

const KEY = "td-figure";
/** Milliseconds a file is made for before its button says so, and that it then says so for at least. */
const SLOW = 400;
const SHOWN = 800;
const FORMAT_NAMES: Record<FigureFormat, string> = { png: "PNG", jpeg: "JPEG", webp: "WebP", svg: "SVG", pdf: "PDF" };

/** The last choices made in this browser, else PNG, landscape, the page's theme, no statistics and no codes. */
function stored(): Choice {
  const fallback: Choice = { format: "png", size: "landscape", theme: pageTheme(), stats: false, codes: false };
  const c = localJson<Partial<Choice>>(KEY);
  return {
    format: c?.format && c.format in FIGURE_FORMATS ? c.format : fallback.format,
    size: c?.size && c.size in FIGURE_SIZES ? c.size : fallback.size,
    theme: c?.theme === "light" || c?.theme === "dark" ? c.theme : fallback.theme,
    stats: typeof c?.stats === "boolean" ? c.stats : fallback.stats,
    codes: typeof c?.codes === "boolean" ? c.codes : fallback.codes,
  };
}

/** The one easing (DESIGN.md, "Motion"), the map's move when the statistics come or go, and a fade to another look. */
const EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
const MOVE_MS = 400;
const FADE_MS = 200;
/** How far the statistics' band rises as it comes in, in CSS pixels. */
const RISE = 12;

/** The preview on the screen: its layers in their frame, what they were drawn for, and what moves them now. */
interface Shown {
  frame: HTMLDivElement;
  layers: FigureLayers;
  w: number;
  h: number;
  theme: FigureTheme;
  stats: boolean;
  codes: boolean;
  moving: Animation[];
}

const layersOf = (l: FigureLayers) => (l.stats ? [l.map, l.words, l.stats] : [l.map, l.words]);

/** A layer going: it holds its last frame until it is taken away, as its own movement ends. */
function going(el: Element, keyframes: Keyframe[], timing: KeyframeAnimationOptions): Animation {
  const a = el.animate(keyframes, { ...timing, fill: "forwards" });
  a.finished.then(
    () => el.remove(),
    () => {},
  );
  return a;
}

/**
 * Put the preview drawn for new choices in place of the one shown. When the statistics come or go, the map moves to its
 * new place, the old map laid on the new all the way as one fades into the other, under the title and logo, which stay,
 * and the statistics' band rises as it fades in, or fades out. A new theme or the codes fade the new picture in over the old. A
 * new size, or reduced motion, changes it at once. Only transforms and opacity change, which the compositor runs.
 */
function show(box: HTMLElement, was: Shown | null, next: Omit<Shown, "frame" | "moving">): Shown {
  for (const a of was?.moving ?? []) a.cancel();
  let frame = was?.frame;
  if (!was || !frame || was.w !== next.w || was.h !== next.h) {
    frame = document.createElement("div");
    frame.className = "figure-preview__image figure-preview__layers";
    frame.style.width = `${next.w}px`;
    frame.style.height = `${next.h}px`;
    box.replaceChildren(frame);
    was = null;
  }
  frame.style.background = COLOURS[next.theme].paper;
  const shown: Shown = { ...next, frame, moving: [] };
  const old = was?.layers;
  const look = !!was && (was.theme !== next.theme || was.codes !== next.codes);
  if (!was || !old || reducedMotion() || (!look && was.stats === next.stats)) {
    frame.replaceChildren(...layersOf(next.layers));
    return shown;
  }
  if (look) {
    const leaving = document.createElement("div");
    leaving.append(...layersOf(old));
    frame.replaceChildren(...layersOf(next.layers), leaving);
    shown.moving = [going(leaving, [{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: EASE })];
    return shown;
  }
  // The move in CSS pixels: the canvases are drawn at the device's pixel ratio.
  const m = mapMove(old.place, next.layers.place);
  const px = next.w / next.layers.map.width;
  const [k, x, y] = [m.k, m.x * px, m.y * px];
  const timing = { duration: MOVE_MS, easing: EASE };
  const still = "translate(0px, 0px) scale(1)";
  const there = `translate(${x}px, ${y}px) scale(${k})`;
  const back = `translate(${-x / k}px, ${-y / k}px) scale(${1 / k})`;
  // The map made larger, which covers the frame all along, lies under the other, whole. The other fades over it, early
  // in the move, so the two sizes of the same dots and codes show together only for a few frames.
  const grows = k > 1;
  const under = grows ? old.map : next.layers.map;
  const over = grows ? next.layers.map : old.map;
  frame.replaceChildren(under, over, next.layers.words, ...(old.stats ? [old.stats] : []), ...(next.layers.stats ? [next.layers.stats] : []));
  shown.moving = grows
    ? [
        going(old.map, [{ transform: still }, { transform: there }], timing),
        next.layers.map.animate([{ transform: back, opacity: 0 }, { opacity: 1, offset: 0.6 }, { transform: still, opacity: 1 }], timing),
      ]
    : [
        going(old.map, [{ transform: still, opacity: 1 }, { opacity: 0, offset: 0.6 }, { transform: there, opacity: 0 }], timing),
        next.layers.map.animate([{ transform: back }, { transform: still }], timing),
      ];
  if (old.stats) shown.moving.push(going(old.stats, [{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: EASE }));
  if (next.layers.stats) shown.moving.push(next.layers.stats.animate([{ opacity: 0, transform: `translateY(${RISE}px)` }, { opacity: 1, transform: "translateY(0px)" }], { ...timing, delay: 80, fill: "backwards" }));
  return shown;
}

/**
 * `onSent` runs once the file was shared or downloaded, as the dialog leaves: the Share dialog under it leaves with it.
 * Cancel, Escape and the backdrop run `onClose` only.
 */
export function FigureDialog({ content, fileName, from, onClose, onSent }: { content: FigureContent; fileName: (ext: string) => string; from?: () => Element | null; onClose: () => void; onSent?: () => void }) {
  // Opened from Share's tile, it opens out of the tile, its map becoming the preview, and goes back into it unless the
  // file was sent (lib/dialog.ts). It opens once the preview is drawn, so the map hands over to it.
  const { ref: dialog, close, props: dialogProps } = useModal(onClose, from, () => holder.current);
  const holder = useRef<HTMLDivElement>(null);
  const [drawn] = useState(readiness);
  const [choice, setChoice] = useState<Choice>(stored);
  const [ready, setReady] = useState(false);
  const [resized, setResized] = useState(0);
  const shown = useRef<Shown | null>(null);
  // The button being worked on, while a file takes long enough to make that the wait shows (`SLOW`).
  const [busy, setBusy] = useState<"share" | "download" | null>(null);
  // Whether a file is being made, so a second press waits for it, without the buttons changing.
  const working = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The file last made and its choices, so a second press shares or downloads it without making it again.
  const made = useRef<{ key: string; blob: Blob } | null>(null);
  // The choices of a file made but not shared, because the browser wanted a fresh press.
  const [waiting, setWaiting] = useState<string | null>(null);
  const formatLabel = useId();
  const sizeLabel = useId();
  const webp = useMemo(() => canEncode("image/webp"), []);
  const hasStats = !!content.stats?.length;
  const busyMap = useMemo(() => placeCount(content) > MAX_LABELS, [content]);
  const format = choice.format === "webp" && !webp ? "png" : choice.format;
  const name = fileName(FIGURE_FORMATS[format].ext);
  const shareable = useMemo(() => canShareFile(name, FIGURE_FORMATS[format].type), [name, format]);

  useEffect(() => {
    openModal(dialog.current, from?.(), holder.current, drawn.done);
    void prepareFigure(content).then(() => setReady(true));
    // The content is taken when the dialog opens, and stays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The preview is drawn again when its room changes (a window resized, a phone turned).
  useEffect(() => {
    const box = holder.current;
    if (!box) return;
    let last = `${box.clientWidth}x${box.clientHeight}`;
    const ro = new ResizeObserver(() => {
      const now = `${box.clientWidth}x${box.clientHeight}`;
      if (now !== last) setResized((n) => n + 1);
      last = now;
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  const set = (c: Partial<Choice>) => {
    const next = { ...choice, ...c };
    setChoice(next);
    setLocalValue(KEY, JSON.stringify(next));
  };
  const withStats = choice.stats && hasStats;
  const withCodes = choice.codes && busyMap;
  const key = `${format}|${choice.size}|${choice.theme}|${withStats}|${withCodes}`;

  // The preview: the image itself, drawn at the size it takes on the screen, in layers (`show`). Every size of it is
  // laid out in proportion to its width, so the preview is the saved image made smaller.
  useEffect(() => {
    const box = holder.current;
    if (!ready || !box || !box.clientWidth || !box.clientHeight) return;
    const size = FIGURE_SIZES[choice.size];
    const scale = Math.min((box.clientWidth - 32) / size.width, (box.clientHeight - 32) / size.height);
    const w = Math.max(1, Math.floor(size.width * scale));
    const h = Math.max(1, Math.floor(size.height * scale));
    const dpr = window.devicePixelRatio || 1;
    const layers = drawFigureLayers({ ...content, stats: withStats ? content.stats : undefined, codes: withCodes, width: w * dpr, height: h * dpr, theme: choice.theme });
    shown.current = show(box, shown.current, { layers, w, h, theme: choice.theme, stats: withStats, codes: withCodes });
    drawn.resolve();
  }, [drawn, ready, resized, choice.size, choice.theme, withStats, withCodes, content]);

  // Share or download the file, made for these choices unless it was made already. A file that took too long to make
  // for the press waits for another (`waiting`).
  // The button says it is making the image only while it does, and only once that has taken a moment: most files are
  // made in a fraction of a second, which a changing button would only make flash. Once it says so, it does for long
  // enough to read, while the file is already shared or saved. The share sheet's own wait (until an app is picked, or
  // the app has sent it) leaves the buttons as they were, so a sheet closed in a way the browser misses strands
  // nothing.
  const send = async (how: "share" | "download") => {
    if (working.current) return;
    setProblem(null);
    setWaiting(null);
    const direct = made.current?.key === key;
    if (!direct) {
      working.current = true;
      let shownAt = 0;
      const slow = window.setTimeout(() => {
        shownAt = performance.now();
        setBusy(how);
      }, SLOW);
      try {
        const size = FIGURE_SIZES[choice.size];
        made.current = { key, blob: await figureFile({ ...content, stats: withStats ? content.stats : undefined, codes: withCodes, width: size.width, height: size.height, theme: choice.theme }, format, size.dpi) };
      } catch (e) {
        setProblem(e instanceof Error ? e.message : t("flights.figure.failed"));
        return;
      } finally {
        window.clearTimeout(slow);
        working.current = false;
        const left = shownAt ? SHOWN - (performance.now() - shownAt) : 0;
        if (left > 0) window.setTimeout(() => setBusy(null), left);
        else setBusy(null);
      }
    }
    const blob = made.current!.blob;
    if (how === "download") {
      download(name, blob, blob.type);
      onSent?.();
      return close();
    }
    try {
      const sent = await shareFile(new File([blob], name, { type: blob.type }), direct);
      if (sent === "shared") {
        onSent?.();
        return close();
      }
      if (sent === "again") setWaiting(key);
    } catch {
      setProblem(t("flights.figure.shareFailed"));
    }
  };

  const formats = (Object.keys(FIGURE_FORMATS) as FigureFormat[]).filter((f) => f !== "webp" || webp);
  return (
    <dialog ref={dialog} className="share-dialog figure-dialog" {...dialogProps} aria-labelledby="figure-title">
      <h2 id="figure-title" className="share-dialog__title">
        {t("flights.figure.dialog.title", { share: shareable ? "yes" : "no" })}
      </h2>
      <div ref={holder} className="figure-preview" role="img" aria-label={t("flights.figure.preview")} data-morph-inset="16">
        <p className="share-dialog__meta">{t("flights.figure.drawing")}</p>
      </div>
      <div className="figure-options">
        <div className="figure-option">
          <span className="figure-option__label" id={formatLabel}>
            {t("flights.figure.format.label")}
          </span>
          <Select value={format} labelledBy={formatLabel} options={formats.map((f) => ({ value: f, label: FORMAT_NAMES[f] }))} onChange={(f) => set({ format: f })} />
        </div>
        <div className="figure-option">
          <span className="figure-option__label" id={sizeLabel}>
            {t("flights.figure.size.label")}
          </span>
          <Select
            value={choice.size}
            labelledBy={sizeLabel}
            options={(Object.keys(FIGURE_SIZES) as FigureSize[]).map((s) => ({ value: s, label: t("flights.figure.size.option", { size: s, width: nf.format(FIGURE_SIZES[s].width), height: nf.format(FIGURE_SIZES[s].height) }) }))}
            onChange={(s) => set({ size: s })}
          />
        </div>
        <div className="figure-option">
          <span className="figure-option__label">{t("settings.display.theme")}</span>
          <div className="segmented segmented--small" role="group" aria-label={t("settings.display.theme")}>
            <button type="button" className="seg" aria-pressed={choice.theme === "light"} onClick={() => set({ theme: "light" })}>
              <Icon name="sun" />
              {t("settings.display.theme.light")}
            </button>
            <button type="button" className="seg" aria-pressed={choice.theme === "dark"} onClick={() => set({ theme: "dark" })}>
              <Icon name="moon" />
              {t("settings.display.theme.dark")}
            </button>
          </div>
        </div>
        {(hasStats || busyMap) && (
          <div className="figure-option figure-checks">
            {hasStats && (
              <label className="check">
                <input type="checkbox" checked={choice.stats} onChange={(e) => set({ stats: e.target.checked })} />
                {t("flights.figure.stats.label")}
              </label>
            )}
            {busyMap && (
              <label className="check">
                <input type="checkbox" checked={choice.codes} onChange={(e) => set({ codes: e.target.checked })} />
                {t("flights.figure.codes.label")}
              </label>
            )}
          </div>
        )}
      </div>
      {waiting === key && (
        <p className="status-line status-line--good figure-hint" role="status">
          <Icon name="circle-check" />
          <span>{t("flights.figure.ready")}</span>
        </p>
      )}
      {problem && (
        <p className="status-line status-line--error" role="alert">
          <Icon name="circle-x" />
          <span>{problem}</span>
        </p>
      )}
      <div className="share-dialog__foot">
        <button type="button" className="btn btn--ghost btn--small" onClick={close}>
          {t("common.cancel")}
        </button>
        <button type="button" className={`btn ${shareable ? "btn--quiet" : "btn--primary"} btn--small`} disabled={busy !== null || !ready} onClick={() => void send("download")}>
          <Icon name={busy === "download" ? "loader-circle" : "download"} />
          {busy === "download" ? t("flights.figure.making") : t("flights.figure.download", { format: FORMAT_NAMES[format] })}
        </button>
        {shareable && (
          <button type="button" className="btn btn--primary btn--small" disabled={busy !== null || !ready} onClick={() => void send("share")}>
            <Icon name={busy === "share" ? "loader-circle" : "share-2"} />
            {busy === "share" ? t("flights.figure.making") : t("flights.figure.share")}
          </button>
        )}
      </div>
    </dialog>
  );
}
