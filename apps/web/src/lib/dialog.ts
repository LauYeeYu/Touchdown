// A modal dialog's backdrop: a click outside the card closes it, as Escape does. Only a click that starts and ends
// outside counts, so selecting text in the card and letting go outside it closes nothing, and a click outside while a
// list in the card is open (a select's options) closes that list only.
//
// A dialog arrives and leaves with a short fade (app.css, "Dialogs arriving and leaving"): its arrival is CSS alone,
// and `leave` holds it on the screen while it fades out, before it closes and its page takes it away. One opened from
// a part of the page (Share from its button, the image and the video from their tiles) opens out of that part instead,
// and goes back into it when it is closed without being used (`openModal`, `leave`'s `into`).

import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent, type SyntheticEvent } from "react";
import { reducedMotion } from "./reducedMotion.ts";

/** Handlers for a modal `<dialog>`: `close` runs on a click on its backdrop. */
export function useBackdropClose(close: () => void) {
  const downOutside = useRef(false);
  const listOpen = useRef(false);

  // Whether a list was open when the press began, noted before anything else hears it: a select closes its list on
  // the same press, before the dialog's own handler runs.
  useEffect(() => {
    const note = () => {
      listOpen.current = !!document.querySelector(":popover-open");
    };
    window.addEventListener("pointerdown", note, true);
    return () => window.removeEventListener("pointerdown", note, true);
  }, []);

  // The backdrop belongs to the dialog element: a click there targets the dialog itself, outside its box.
  const outside = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target !== e.currentTarget) return false;
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  return {
    onPointerDown: (e: PointerEvent<HTMLDialogElement>) => {
      downOutside.current = outside(e) && !listOpen.current;
    },
    onClick: (e: MouseEvent<HTMLDialogElement>) => {
      if (downOutside.current && outside(e)) close();
      downOutside.current = false;
    },
  };
}

/** Milliseconds a dialog takes to leave (app.css, `[data-leaving]`). */
export const LEAVE_MS = 160;

/** Milliseconds a dialog takes to open out of what opened it, and to go back into it. */
export const GROW_MS = 460;
export const SHRINK_MS = 300;
/** Milliseconds a card waits for what it opens to (`openModal`'s `ready`) before it opens anyway. */
const HOLD_MS = 600;

/** Material's emphasised deceleration, for a card opening out of a part of the page, and its acceleration going back. */
const EASE_OUT = "cubic-bezier(0.05, 0.7, 0.1, 1)";
const EASE_IN = "cubic-bezier(0.3, 0, 0.8, 0.15)";

/** A box in a card, from its padding box, with its corners. */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}

/** How a card lies over a part of the page while it opens out of it (`lay`). */
interface Laid {
  /** The card's clip: the part's own shape and size, then the whole card. */
  window: string;
  whole: string;
  /** The move that puts that window over the part. */
  move: string;
  /** Where the part is carried in the card: from its window to what it becomes there. Both have the same centre. */
  from: Box;
  to: Box;
}

/**
 * A corner radius in pixels for a clip, kept between none and half the box's shorter side: Chrome runs a clip's
 * movement on the compositor, free of the page's work, only while its corners are neither square nor wholly round.
 */
function clipRadius(px: number, width: number, height: number): number {
  return Math.max(0.5, Math.min(px, Math.min(width, height) / 2 - 0.5));
}

/** An element's corner radius in pixels, a percentage taken of its shorter side, fit for a clip (`clipRadius`). */
function radiusOf(el: Element, r: DOMRect): number {
  const v = getComputedStyle(el).borderTopLeftRadius;
  const px = v.endsWith("%") ? (parseFloat(v) / 100) * Math.min(r.width, r.height) : parseFloat(v);
  return clipRadius(px || 0, r.width, r.height);
}

/**
 * How a card opens out of a part of the page (Material's container transform): its clip starts as a window of the
 * part's size and corners, the card moved so the window lies on the part, then opens to the whole card as the card
 * moves to its place. Nothing is scaled. The window sits on `inner`'s centre, what the part becomes in the card (Share's
 * map becomes the preview), else on the card's, and the part is carried to the picture there: the inner box inset by
 * its `data-morph-inset`, its own shape fitted in, else the whole card.
 */
function lay(d: HTMLDialogElement, part: Element, inner: Element | null): Laid | null {
  const a = part.getBoundingClientRect();
  const b = d.getBoundingClientRect();
  if (!a.width || !a.height || !b.width || !b.height) return null;
  const t = inner?.getBoundingClientRect();
  const into = t && t.width && t.height ? t : null;
  const cx = into ? into.left - b.left + into.width / 2 : b.width / 2;
  const cy = into ? into.top - b.top + into.height / 2 : b.height / 2;
  const left = cx - a.width / 2;
  const top = cy - a.height / 2;
  const r0 = radiusOf(part, a);
  const r1 = clipRadius(parseFloat(getComputedStyle(d).borderTopLeftRadius) || 0, b.width, b.height);
  // The ghost's boxes are from the card's padding box, which scrolls with its content.
  const ox = d.scrollLeft - d.clientLeft;
  const oy = d.scrollTop - d.clientTop;
  let to: Box = { left: ox, top: oy, width: b.width, height: b.height, radius: r1 };
  if (into) {
    const pad = Number((inner as HTMLElement).dataset.morphInset ?? 0);
    const k = Math.min((into.width - 2 * pad) / a.width, (into.height - 2 * pad) / a.height);
    const w = a.width * k;
    const h = a.height * k;
    to = { left: cx - w / 2 + ox, top: cy - h / 2 + oy, width: w, height: h, radius: clipRadius(6, w, h) };
  }
  return {
    window: `inset(${top}px ${b.width - left - a.width}px ${b.height - top - a.height}px ${left}px round ${r0}px)`,
    whole: `inset(0px 0px 0px 0px round ${r1}px)`,
    move: `translate(${a.left - b.left - left}px, ${a.top - b.top - top}px)`,
    from: { left: left + ox, top: top + oy, width: a.width, height: a.height, radius: r0 },
    to,
  };
}

/**
 * The part of the page carried in the card while it opens or goes back: a copy of the picture it shows (a canvas), laid
 * on the picture it becomes, or of the part itself on the page's paper (a button), laid where the window opens. Inert,
 * inside the card's padding box so the card never scrolls for it, and gone once the card has opened or closed.
 */
function ghostOf(part: Element, laid: Laid): { el: HTMLElement; picture: boolean } {
  const el = document.createElement("div");
  el.className = "dialog-ghost";
  el.inert = true;
  const shown = [...part.querySelectorAll("canvas")].filter((c) => c.width && Number(getComputedStyle(c).opacity) > 0.5).pop();
  if (shown) {
    const c = document.createElement("canvas");
    c.width = shown.width;
    c.height = shown.height;
    c.getContext("2d")?.drawImage(shown, 0, 0);
    el.classList.add("dialog-ghost--picture");
    el.append(c);
  } else {
    const copy = part.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.classList.add("dialog-ghost__copy");
    el.append(copy);
  }
  const box = shown ? laid.to : laid.from;
  Object.assign(el.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  return { el, picture: !!shown };
}

/**
 * The movements of a card opening out of a part (`open`) or going back into it, every one of them a transform, a clip
 * or an opacity, which the compositor runs while the page works. The card moves and its clip opens. A picture's copy
 * grows from the part's size to the picture it becomes, its corners with it; a button's copy stays where it is, as the
 * window opens around it. The fades run on the clock, not the easing. The card's own content fades in as it opens, each
 * part of it on its own, so what it shows never doubles the part carried in it: a picture stays whole until it lies on
 * the picture it becomes, then hands over to it; a button's copy goes as the card opens. Going back runs the same
 * backwards, the content going first and the part coming back. The card's own movement comes first.
 */
function movements(d: HTMLDialogElement, ghost: { el: HTMLElement; picture: boolean }, laid: Laid, open: boolean): Animation[] {
  const back = <T>(k: T[]) => (open ? k : [...k].reverse());
  const timing: KeyframeAnimationOptions = open ? { duration: GROW_MS, easing: EASE_OUT } : { duration: SHRINK_MS, easing: EASE_IN, fill: "forwards" };
  const clock: KeyframeAnimationOptions = { duration: timing.duration, easing: "linear", fill: timing.fill };
  const all = [d.animate(back([{ transform: laid.move, clipPath: laid.window }, { transform: "none", clipPath: laid.whole }]), timing)];
  if (ghost.picture) {
    const s = laid.from.width / laid.to.width;
    all.push(ghost.el.animate(back([{ transform: `scale(${s})`, clipPath: `inset(0px round ${laid.from.radius / s}px)` }, { transform: "none", clipPath: `inset(0px round ${laid.to.radius}px)` }]), timing));
  }
  const content = open ? (ghost.picture ? [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1, offset: 0.85 }, { opacity: 1 }] : [{ opacity: 0 }, { opacity: 0, offset: 0.15 }, { opacity: 1, offset: 0.7 }, { opacity: 1 }]) : [{ opacity: 1 }, { opacity: 0, offset: 0.45 }, { opacity: 0 }];
  for (const c of d.children) if (c !== ghost.el && !(c instanceof HTMLDialogElement)) all.push(c.animate(content, clock));
  const part = open ? (ghost.picture ? [{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }] : [{ opacity: 1 }, { opacity: 0, offset: 0.3 }, { opacity: 0 }]) : ghost.picture ? [{ opacity: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 1 }] : [{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }];
  all.push(ghost.el.animate(part, clock));
  return all;
}

/**
 * Each dialog opening out of a part of the page, until it has opened (`opened`): how to stop that opening, and whether
 * it is still held on its first frame (`openModal`'s `ready`).
 */
const opening = new WeakMap<Element, { done: Promise<void>; stop: () => void; held: () => boolean }>();

/**
 * Resolves once the dialog holding `el` has opened, its shadow come in; at once when it is not opening. Work too heavy
 * for a frame waits for it, so it never holds the movement up (Share's tiles drawing their map).
 */
export function opened(el: Element | null | undefined): Promise<void> {
  const d = el?.closest("dialog");
  return (d && opening.get(d)?.done) || Promise.resolve();
}

/** A promise and what resolves it: what a dialog waits for before it opens (`openModal`'s `ready`). */
export function readiness(): { done: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const done = new Promise<void>((r) => (resolve = r));
  return { done, resolve };
}

/**
 * Open a modal dialog. With `from`, a part of the page still on the screen, the card opens out of that part (`lay`),
 * carrying it along: a picture rides to the picture it becomes, `inner`, and hands over to it at the end; a button's
 * copy fades as the card opens (`movements`). With `ready`, the card waits on its first frame, no more than the part as
 * it lies on the page while the page dims, until what it opens to is drawn and has its size (the image's preview, the
 * link once read), for at most `HOLD_MS`: it is then laid out again and opens. So it never changes size, nor stops,
 * while it moves. `data-growing` keeps the CSS arrival off, as a transition would win over this. At once with reduced
 * motion.
 */
export function openModal(d: HTMLDialogElement | null, from?: Element | null, inner?: Element | null, ready?: Promise<unknown>) {
  if (!d || d.open) return;
  const moving = !!from?.isConnected && !reducedMotion();
  if (moving) d.setAttribute("data-growing", "");
  d.showModal();
  if (!moving) return;
  const part = from!;
  let ghost: HTMLElement | null = null;
  let running: Animation[] = [];
  const clear = () => {
    for (const a of running) a.cancel();
    running = [];
    ghost?.remove();
    ghost = null;
  };
  // The movement as the card and the part lie now, held on its first frame or run.
  const start = (paused: boolean) => {
    clear();
    const laid = part.isConnected && d.open ? lay(d, part, inner ?? null) : null;
    if (!laid) return false;
    const g = ghostOf(part, laid);
    d.append(g.el);
    ghost = g.el;
    running = movements(d, g, laid, true);
    if (paused) for (const a of running) a.pause();
    return true;
  };
  let stopped = false;
  let held = !!ready;
  const stop = () => {
    stopped = true;
    clear();
    d.removeAttribute("data-growing");
  };
  const run = async () => {
    if (ready) await Promise.race([ready.catch(() => undefined), new Promise((r) => window.setTimeout(r, HOLD_MS))]);
    held = false;
    if (stopped || !start(false)) return stop();
    const card = running[0]!;
    await card.finished.catch(() => undefined);
    if (stopped || card.playState !== "finished") return;
    stop();
    // Its shadow comes in once it has opened (dialogs.css): the opening ends with it.
    void getComputedStyle(d).boxShadow;
    await Promise.all(d.getAnimations().map((a) => a.finished.catch(() => undefined)));
  };
  if (ready && !start(true)) return d.removeAttribute("data-growing");
  const done = run();
  const record = { done, stop, held: () => held };
  opening.set(d, record);
  void done.finally(() => {
    if (opening.get(d) === record) opening.delete(d);
  });
}

/**
 * Close a modal dialog as it leaves: the card and its backdrop fade out (`data-leaving`), then it closes and `then`
 * runs. With `into`, a part of the page still on the screen, the card goes back into that part, the way it opened
 * run backwards (`inner` as for `openModal`), as its backdrop fades (`data-shrinking`). At once with reduced motion,
 * or when it is not open. Asked again while it leaves, it does nothing more. Closed while it opens, it stops opening, and
 * while it still waits to open, no more than the part it opens out of, it closes at once.
 */
export function leave(d: HTMLDialogElement | null, then?: () => void, into?: Element | null, inner?: Element | null) {
  if (!d?.open) return then?.();
  if (d.hasAttribute("data-leaving") || d.hasAttribute("data-shrinking")) return;
  const growing = opening.get(d);
  growing?.stop();
  if (growing?.held()) {
    d.close();
    return then?.();
  }
  const still = reducedMotion();
  const laid = !still && into?.isConnected ? lay(d, into, inner ?? null) : null;
  if (laid) {
    d.setAttribute("data-shrinking", "");
    const ghost = ghostOf(into!, laid);
    d.append(ghost.el);
    // Held at their end until it closes, so it does not flash back first, then let go.
    const all = movements(d, ghost, laid, false);
    const gone = () => {
      d.close();
      for (const a of all) a.cancel();
      ghost.el.remove();
      d.removeAttribute("data-shrinking");
      then?.();
    };
    all[0]!.finished.then(gone, gone);
    return;
  }
  d.setAttribute("data-leaving", "");
  window.setTimeout(
    () => {
      // Cleared in the same moment it closes, so it arrives again as new if it is opened again.
      d.removeAttribute("data-leaving");
      d.close();
      then?.();
    },
    still ? 0 : LEAVE_MS,
  );
}

/**
 * A modal dialog that leaves before its page takes it away: `ref` for the `<dialog>`, `close` for everything that
 * closes it (its buttons, a save), and `props` for Escape and the backdrop, which leave the same way. `onClose` runs
 * once, after it has left. Escape, a close or a click that comes up from a dialog inside it (React passes events on
 * through its tree, as from the image dialog over the Share dialog) is that dialog's, not this one's. `into`, asked as
 * it leaves, is the part of the page it goes back into, and `inner` what that part became in it (`leave`).
 */
export function useModal(onClose: () => void, into?: () => Element | null, inner?: () => Element | null) {
  const ref = useRef<HTMLDialogElement>(null);
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });
  const gone = useRef(false);
  const end = useCallback(() => {
    if (gone.current) return;
    gone.current = true;
    latest.current();
  }, []);
  const target = useRef({ into, inner });
  useEffect(() => {
    target.current = { into, inner };
  });
  const close = useCallback(() => leave(ref.current, end, target.current.into?.(), target.current.inner?.()), [end]);
  const backdrop = useBackdropClose(close);
  const own = (e: SyntheticEvent<HTMLDialogElement>) => e.target === e.currentTarget;
  const props = {
    ...backdrop,
    onCancel: (e: SyntheticEvent<HTMLDialogElement>) => {
      if (!own(e)) return;
      e.preventDefault();
      close();
    },
    // Closed some other way (the browser), without leaving: the page still takes it away.
    onClose: (e: SyntheticEvent<HTMLDialogElement>) => {
      if (own(e)) end();
    },
  };
  return { ref, close, props };
}
