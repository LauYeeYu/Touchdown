// Share and its dialog (docs/32-modes-and-sharing.md, "Managing links"; docs/31-ui.md, "Share"): the one way to send
// something, on a flight's, a sighting's and an aircraft's page, on Flights and on Home, in every mode but on a share
// link's pages. The dialog makes the thing's link in Standard mode (one per thing) or shows the one it has, to copy,
// send or stop, and opens the image and the video of it (components/FigureDialog.tsx, VideoDialog.tsx). A link is
// public: anyone with the address can open it, without signing in, until it is stopped.

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { Link } from "@tanstack/react-router";
import type { ShareKind } from "@touchdown/core/share";
import { sentenceGap, t } from "@touchdown/i18n";
import { account } from "../data/account.ts";
import { useApp } from "../data/context.tsx";
import { flightStatus } from "@touchdown/core";
import { linkFor, loadShares, shares, sharesNow, TermsNeeded, useShares, type ShareLink } from "../data/shares.ts";
import { standard as standardMode } from "../data/standard.ts";
import { momentLabel } from "../lib/format.ts";
import { tx } from "../lib/i18n.tsx";
import { Icon } from "../lib/icons.tsx";
import { toast } from "./overlay.tsx";
import { sendPreview, shareFigure } from "../lib/preview.ts";
import { drawFigure, pageTheme, prepareFigure, type FigureContent } from "../lib/figure.ts";
import type { Scene, VideoContent } from "../lib/video.ts";
import { FigureDialog } from "./FigureDialog.tsx";
import { VideoDialog } from "./VideoDialogLazy.tsx";
import { StandardTerms, TERMS_VERSION } from "./StandardTerms.tsx";
import { openModal, opened, readiness, useModal } from "../lib/dialog.ts";
import { reducedMotion } from "../lib/reducedMotion.ts";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What Share shares: a record or the whole log, which have links, or the flights Flights shows, which have none. */
export type ShareWhat = ShareKind | "flights";

/**
 * The image Share offers: the page's own, with its statistics, where it has one (a flight's, Home's, Flights'), else
 * what the link shows (lib/preview.ts, shareFigure).
 */
export interface ShareImage {
  content: () => FigureContent;
  name: (ext: string) => string;
}

/** The video Share offers, where there is something to set in motion: a flight, an aircraft's flights, a period. */
export interface ShareVideo {
  content: () => VideoContent;
  name: string;
}

interface ShareProps {
  kind: ShareWhat;
  subject?: string | null;
  anchor?: string | null;
  image?: ShareImage;
  video?: ShareVideo;
  /** The year the image and the video show, where it is not what the link shows: Home's period, beside the whole log's link. */
  year?: string | null;
}

/** How often a link was opened: "Opened 3 times, last 29 Oct 2026, 14:05 UTC+1", "Not opened yet". */
export function openedText(l: ShareLink): string {
  if (!l.timesOpened) return t("sharing.opened.never");
  return l.lastOpenedAt ? t("sharing.opened.last", { count: l.timesOpened, last: momentLabel(Date.parse(l.lastOpenedAt)) }) : t("sharing.opened.times", { count: l.timesOpened });
}

/**
 * The account's name, which a whole log's pages show and its Share dialog says: read when the log's Share button
 * shows, so the dialog opens with its words whole, not with a sentence added once the name arrives. Undefined until
 * read, null when it cannot be.
 */
let ownerName: string | null | undefined;
let ownerReading: Promise<string | null> | null = null;
function readOwner(): Promise<string | null> {
  ownerReading ??= account.me().then(
    (me) => me.name,
    () => null,
  ).then((name) => {
    ownerName = name;
    ownerReading = null;
    return name;
  });
  return ownerReading;
}

/** Copy a link's address, saying so. */
export function copyLink(url: string) {
  void navigator.clipboard?.writeText(url).then(
    () => toast(t("sharing.copy.done")),
    () => toast(t("sharing.copy.failed")),
  );
}

/**
 * Share: a small quiet button on a record's page ("Shared" once the thing has a link), or with `icon` the round button
 * at the end of Home's and Flights' period control (its label "Shared" once the log has a link). Both keep the share
 * icon. Not on a share link's pages.
 */
export function ShareButton({ icon = false, ...props }: ShareProps & { icon?: boolean }) {
  const { app } = useApp();
  const list = useShares(app.connection?.mode === "standard" && !app.readOnly);
  const [open, setOpen] = useState(false);
  const owner = props.kind === "log" && app.connection?.mode === "standard" && !app.readOnly;
  useEffect(() => {
    if (owner && ownerName === undefined) void readOwner();
  }, [owner]);
  // The button the dialog opens out of and goes back into.
  const button = useRef<HTMLButtonElement>(null);
  if (app.readOnly) return null;
  const link = props.kind === "flights" ? null : linkFor(list, props.kind, props.subject ?? null);
  const dialog = open && <ShareDialog {...props} from={() => button.current} onClose={() => setOpen(false)} />;
  if (icon) {
    const label = props.kind === "flights" ? t("sharing.flights.share") : link ? t("sharing.log.shared") : t("sharing.log.share");
    return (
      <>
        <button ref={button} type="button" className="icon-btn share-log" aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <Icon name="share-2" />
        </button>
        {dialog}
      </>
    );
  }
  return (
    <>
      <button ref={button} type="button" className="btn btn--quiet btn--small" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <Icon name="share-2" />
        {link ? t("sharing.button.shared") : t("sharing.button.share")}
      </button>
      {dialog}
    </>
  );
}

/** The image Share offers, worked out: what it shows and its file's name. */
type MadeImage = { content: FigureContent; name: (ext: string) => string };

/**
 * The Share dialog: the link, in Standard mode, with "All shared links" beside its buttons (elsewhere a line saying links
 * need it, with the way to Settings, after the image and the video), and the image and the video as two tiles of equal
 * weight, each with its map drawn small, opening its own dialog over this one. A file shared or downloaded closes both.
 */
export function ShareDialog({ kind, subject = null, anchor = null, image, video, year = null, from, onClose }: ShareProps & { from?: () => Element | null; onClose: () => void }) {
  const { app } = useApp();
  const standard = app.connection?.mode === "standard";
  const linkKind = kind === "flights" ? null : kind;
  // A file shared or downloaded closes this dialog with its own: then neither goes back into what opened it.
  const sent = useRef(false);
  // The terms and the image and video dialogs open over this one: their Escape and their closing are theirs (`useModal`).
  // It opens out of the button that opened it, and goes back into it (lib/dialog.ts).
  const { ref: dialog, close, props: dialogProps } = useModal(onClose, () => (sent.current ? null : (from?.() ?? null)));
  const done = () => {
    sent.current = true;
    close();
  };
  const imagePicture = useRef<HTMLSpanElement>(null);
  const videoPicture = useRef<HTMLSpanElement>(null);
  const list = useShares(standard && linkKind !== null);
  const link = linkKind ? linkFor(list, linkKind, subject) : null;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [terms, setTerms] = useState(false);
  const [termsProblem, setTermsProblem] = useState<string | null>(null);
  const linkTitle = useId();
  // A whole log's pages name the account's owner, so the dialog says so: left out if the name cannot be read.
  const named = kind === "log" && standard;
  const [owner, setOwner] = useState<string | null | undefined>(named ? ownerName : null);
  // Until the links and the owner's name are read, the link's part waits, so its words appear once and stay. Links
  // that cannot be read leave it as with none, its button off.
  const [unread, setUnread] = useState(false);
  const ready = (list !== null || unread) && owner !== undefined;
  // The card opens once the link's part has its words, so it does not change size as it opens (lib/dialog.ts).
  const waiting = standard && linkKind !== null && !ready;
  const [laidOut] = useState(readiness);
  useEffect(() => {
    if (!waiting) laidOut.resolve();
  }, [waiting, laidOut]);
  // The image or the video dialog over this one; this dialog stays under it until a file is sent.
  const [figure, setFigure] = useState<MadeImage | null>(null);
  const [film, setFilm] = useState<{ content: VideoContent; name: string } | null>(null);
  // The image, worked out once when the dialog opens: the tiles draw its map, and Image opens it. Undefined while it is
  // worked out, null when there is none.
  const [made, setMade] = useState<MadeImage | null | undefined>(undefined);
  const makeImage = async (): Promise<MadeImage | null> => {
    if (image) return { content: image.content(), name: image.name };
    if (!linkKind) return null;
    return shareFigure(app, { kind: linkKind, subject }).catch(() => null);
  };
  const openImage = async () => {
    const m = made ?? (await makeImage());
    if (m) setFigure(m);
    else toast(t("flights.figure.failed"));
  };
  useEffect(() => {
    openModal(dialog.current, from?.(), null, waiting ? laidOut.done : undefined);
    // The dialog itself takes the focus, not its first button: the image and the video are of equal weight, so
    // neither is chosen for Enter.
    dialog.current?.focus();
    // The image is worked out once the card's first frame is out, not in the tap that opens it: on a phone it takes
    // longer than a frame, and the tiles draw it only once the card has opened (FileTile).
    let live = true;
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => void makeImage().then((m) => live && setMade(m)));
    });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
    // The image is worked out for what the dialog opened on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (named) void readOwner().then(setOwner);
  }, [named]);
  useEffect(() => {
    if (standard && linkKind && !sharesNow()) loadShares().catch(() => setUnread(true));
  }, [standard, linkKind]);
  // A whole log's link shows its planned flights still to come, as the app does (docs/32, "What a link shows").
  const planned = kind === "log" && app.store.all("flights").some((f) => flightStatus(f, app.ref) === "upcoming");
  const titled = kind === "log" && (owner || planned) && (
    <>
      {owner && (
        <>
          {sentenceGap()}
          {tx("sharing.dialog.owner", { owner: <bdi>{owner}</bdi> })}
        </>
      )}
      {planned && (
        <>
          {sentenceGap()}
          {t("sharing.dialog.planned")}
        </>
      )}
    </>
  );

  const make = async () => {
    if (!linkKind) return;
    setBusy(true);
    setProblem(null);
    try {
      const link = await shares.make(linkKind, subject, anchor);
      // Its preview for chat apps, drawn here (lib/preview.ts). The link works without one.
      if (!link.previewFingerprint) void sendPreview(app, link).catch((e: unknown) => console.warn("The link's preview was not made:", e));
    } catch (e) {
      if (e instanceof TermsNeeded) setTerms(true);
      else setProblem(message(e));
    }
    setBusy(false);
  };
  const stop = async (l: ShareLink) => {
    if (!window.confirm(t("sharing.stop.confirm", { kind: linkKind ?? "log" }))) return;
    setBusy(true);
    try {
      await shares.stop(l.id);
      toast(t("sharing.stop.done"));
      close();
    } catch (e) {
      setProblem(message(e));
      setBusy(false);
    }
  };
  const setPhotos = async (id: string, on: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      await shares.setPhotos(id, on);
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };
  const send = (l: ShareLink) => void navigator.share?.({ url: l.url }).catch(() => {});
  const period = { period: year ? "year" : "all", year: year ?? "" };

  // The link first where one can be made (Standard mode). Elsewhere the image and the video come first, and the line
  // on links after them.
  const filesFirst = !linkKind || !standard;
  const linkSection = linkKind && (
    <section className="share-section" aria-labelledby={linkTitle}>
      <h3 className="share-section__title" id={linkTitle}>
        {t("sharing.section.link")}
      </h3>
      {!standard ? (
        <>
          <p className="share-dialog__text">{t("sharing.needStandard")}</p>
          <Link className="share-dialog__all" to="/settings" onClick={close}>
            {t("sharing.changeInSettings")}
          </Link>
        </>
      ) : !ready ? (
        <div className="share-section__waiting" aria-busy="true" />
      ) : (
        <>
          {link ? (
            <>
              <p className="share-dialog__text">
                {t("sharing.dialog.shared")}
                {titled}
              </p>
              <span className="link-box share-dialog__link">
                <code>{link.url}</code>
                <button type="button" className="icon-btn link-box__copy" aria-label={t("sharing.copy.label")} title={t("sharing.copy.label")} onClick={() => copyLink(link.url)}>
                  <Icon name="copy" />
                </button>
              </span>
              <p className="share-dialog__meta">{openedText(link)}</p>
              {linkKind === "log" && (
                <label className="check share-dialog__option">
                  <input type="checkbox" checked={link.photos} disabled={busy} onChange={(e) => void setPhotos(link.id, e.target.checked)} />
                  {t("sharing.photos.label")}
                </label>
              )}
            </>
          ) : (
            <p className="share-dialog__text">
              {t("sharing.dialog.new", { kind: linkKind })}
              {titled}
            </p>
          )}
          {problem && (
            <p className="status-line status-line--error" role="alert">
              <Icon name="circle-x" />
              <span>{problem}</span>
            </p>
          )}
          {/* "All shared links" beside the link's buttons where the row has room, else under them. */}
          <div className="share-section__actions share-section__actions--link">
            <div className="share-section__buttons">
              {link ? (
                <>
                  <button type="button" className="btn btn--primary btn--small" onClick={() => copyLink(link.url)}>
                    <Icon name="copy" />
                    {t("sharing.copy.button")}
                  </button>
                  {"share" in navigator && (
                    <button type="button" className="btn btn--quiet btn--small" onClick={() => send(link)}>
                      <Icon name="share-2" />
                      {t("sharing.send")}
                    </button>
                  )}
                  <button type="button" className="btn btn--quiet btn--small btn--danger" disabled={busy} onClick={() => void stop(link)}>
                    {t("sharing.stop.button")}
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn--primary btn--small" disabled={busy || !list} onClick={() => void make()}>
                  <Icon name="link" />
                  {busy ? t("sharing.making") : t("sharing.create")}
                </button>
              )}
            </div>
            <Link className="share-dialog__all" to="/shares" onClick={close}>
              {t("sharing.all")}
            </Link>
          </div>
        </>
      )}
    </section>
  );
  // The image and the video side by side, neither above the other: each says what it is, so no title over them.
  const filesSection = (
    <div className={`share-section share-tiles${video ? "" : " share-tiles--one"}`}>
      <FileTile kind="image" label={t("sharing.file.image", period)} line={t("sharing.file.image.line")} content={made === undefined ? undefined : (made?.content ?? null)} picture={imagePicture} onOpen={() => void openImage()} />
      {video && (
        <FileTile
          kind="video"
          label={t("sharing.file.video", period)}
          line={t("sharing.file.video.line")}
          content={made === undefined ? undefined : (made?.content ?? null)}
          picture={videoPicture}
          film={video.content}
          onOpen={() => setFilm({ content: video.content(), name: video.name })}
        />
      )}
    </div>
  );

  return (
    <dialog ref={dialog} className="share-dialog share-dialog--share" aria-labelledby="share-title" tabIndex={-1} {...dialogProps}>
      <h2 id="share-title" className="share-dialog__title">
        {t("sharing.dialog.title", { kind })}
      </h2>
      {filesFirst ? filesSection : linkSection}
      {filesFirst ? linkSection : filesSection}
      <div className="share-dialog__foot">
        <button type="button" className="btn btn--ghost btn--small" onClick={close}>
          {link ? t("common.done") : t("common.cancel")}
        </button>
      </div>
      {figure && <FigureDialog content={figure.content} fileName={figure.name} from={() => (sent.current ? null : imagePicture.current)} onClose={() => setFigure(null)} onSent={done} />}
      {film && <VideoDialog content={film.content} fileName={film.name} from={() => (sent.current ? null : videoPicture.current)} onClose={() => setFilm(null)} onSent={done} />}
      <StandardTerms
        open={terms}
        busy={busy}
        problem={termsProblem}
        acceptLabel={t("sharing.terms.accept")}
        busyLabel={t("sharing.making")}
        onAccept={() => {
          setBusy(true);
          setTermsProblem(null);
          void standardMode.accept(TERMS_VERSION).then(
            () => {
              setTerms(false);
              setBusy(false);
              void make();
            },
            (e: unknown) => {
              setTermsProblem(message(e));
              setBusy(false);
            },
          );
        }}
        onDecline={() => setTerms(false)}
      />
    </dialog>
  );
}

/**
 * The picture a tile shows, drawn once for both: the image without its statistics, too small to read there. The video's
 * frames have the same title and logo over the same map.
 */
const tilePictures = new WeakMap<FigureContent, { key: string; canvas: HTMLCanvasElement }>();

function tilePicture(content: FigureContent, width: number, height: number): HTMLCanvasElement {
  const theme = pageTheme();
  const key = `${width}x${height}|${theme}`;
  let made = tilePictures.get(content);
  if (made?.key !== key) {
    made = { key, canvas: drawFigure({ ...content, stats: undefined, width, height, theme }) };
    tilePictures.set(content, made);
  }
  const copy = document.createElement("canvas");
  copy.width = width;
  copy.height = height;
  copy.getContext("2d")?.drawImage(made.canvas, 0, 0);
  return copy;
}

/** The video run through in its tile while the pointer is over it, then held on its last frame before it starts again. */
const RUN_MS = 4000;
const HOLD_MS = 900;

/**
 * Image or Video: one button, the map the file shows drawn small over its name and a line on what it is. The map waits
 * on a shimmer until drawn, once the dialog has opened, and a file with no map to show keeps the panel with its icon. The video's has a play button
 * and a bar a third run. While the pointer is over it, or it has the keyboard's focus, the video itself plays there,
 * the whole of it in `RUN_MS`, the bar keeping up and the play button gone, then the picture comes back. Not with
 * reduced motion. `picture` is the frame its dialog opens out of, its map carried to the preview.
 */
function FileTile({
  kind,
  label,
  line,
  content,
  picture,
  film,
  onOpen,
}: {
  kind: "image" | "video";
  label: string;
  line: string;
  content: FigureContent | null | undefined;
  picture: RefObject<HTMLSpanElement | null>;
  film?: () => VideoContent;
  onOpen: () => void;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const screen = useRef<HTMLCanvasElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const [drawn, setDrawn] = useState(false);
  const [playing, setPlaying] = useState(false);
  const run = useRef<{ stop: () => void } | null>(null);
  // The video's scene, made once: what it shows does not change while the dialog is open.
  const scene = useRef<Promise<Scene | null> | null>(null);
  const lineId = useId();
  useEffect(() => {
    const el = box.current;
    if (!el || !content) return;
    let live = true;
    // Drawn once the dialog has opened: the map takes longer than a frame to draw, and would stop its movement.
    void prepareFigure(content)
      .then(() => opened(el))
      .then(() => {
        if (!live || !el.clientWidth || !el.clientHeight) return;
        const dpr = window.devicePixelRatio || 1;
        const canvas = tilePicture(content, Math.round(el.clientWidth * dpr), Math.round(el.clientHeight * dpr));
        canvas.className = "share-tile__canvas";
        el.replaceChildren(canvas);
        setDrawn(true);
      });
    return () => {
      live = false;
    };
  }, [content]);
  useEffect(() => () => run.current?.stop(), []);

  const play = () => {
    const el = screen.current;
    if (!film || !el || run.current || reducedMotion()) return;
    let on = true;
    let frame = 0;
    run.current = {
      stop: () => {
        on = false;
        cancelAnimationFrame(frame);
        run.current = null;
        setPlaying(false);
        bar.current?.style.removeProperty("--at");
      },
    };
    // The video's code and its fine land load the first time, as for the video's own dialog.
    scene.current ??= import("../lib/video.ts").then(async (v) => {
      const c = film();
      await v.prepareVideo(c);
      return v.makeScene(c, { ...v.VIDEO_SIZES.landscape, theme: pageTheme(), seconds: v.defaultSeconds(c) });
    }).catch(() => null);
    void scene.current.then((sc) => {
      if (!on || !sc || !el.clientWidth) return;
      const dpr = window.devicePixelRatio || 1;
      el.width = Math.round(el.clientWidth * dpr);
      el.height = Math.round(el.clientHeight * dpr);
      const ctx = el.getContext("2d");
      if (!ctx) return;
      const k = el.width / sc.width;
      const start = performance.now();
      const tick = (now: number) => {
        if (!on) return;
        const at = Math.min(1, ((now - start) % (RUN_MS + HOLD_MS)) / RUN_MS);
        ctx.setTransform(k, 0, 0, k, 0, 0);
        sc.draw(ctx, at * sc.duration);
        bar.current?.style.setProperty("--at", String(at));
        frame = requestAnimationFrame(tick);
      };
      tick(start);
      setPlaying(true);
    });
  };
  const stop = () => run.current?.stop();

  const state = `${drawn ? " is-drawn" : content === null ? " is-empty" : " shimmer"}${playing ? " is-playing" : ""}`;
  const video = kind === "video" && content !== null;
  return (
    <button
      type="button"
      className={`share-tile share-tile--${kind}`}
      aria-haspopup="dialog"
      aria-describedby={lineId}
      onClick={() => {
        stop();
        onOpen();
      }}
      onPointerEnter={video ? play : undefined}
      onPointerLeave={video ? stop : undefined}
      onFocus={video ? (e) => e.currentTarget.matches(":focus-visible") && play() : undefined}
      onBlur={video ? stop : undefined}
    >
      <span ref={picture} className={`share-tile__picture${state}`} aria-hidden="true">
        <span ref={box} className="share-tile__map" />
        {content === null && <Icon name={kind === "image" ? "image" : "film"} />}
        {video && (
          <>
            <canvas ref={screen} className="share-tile__film" />
            <span className="share-tile__play">
              <Icon name="play" />
            </span>
            <span ref={bar} className="share-tile__bar">
              <span />
            </span>
          </>
        )}
      </span>
      <span className="share-tile__name">
        <Icon name={kind === "image" ? "image" : "film"} />
        {label}
      </span>
      <span className="share-tile__line" id={lineId}>
        {line}
      </span>
    </button>
  );
}
