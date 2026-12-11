// A record's or an aircraft's picture: the user's own photo when it has one (docs/25, requirement P3), else a
// reference photo from planespotters.net, always credited with the photographer and a link.

import { useEffect, useState } from "react";
import { t } from "@touchdown/i18n";
import { useApp } from "../data/context.tsx";
import { tx } from "../lib/i18n.tsx";
import { OwnPhoto, type ShownPhoto } from "./OwnPhotos.tsx";

interface PhotoInfo {
  src: string;
  link: string;
  photographer: string;
}

const requests = new Map<string, Promise<PhotoInfo | null>>();

function fetchPhoto(reg: string): Promise<PhotoInfo | null> {
  let p = requests.get(reg);
  if (p) return p;
  const key = `td-photo-${reg}`;
  let cached: (PhotoInfo & { none?: boolean }) | null = null;
  try {
    cached = JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    cached = null;
  }
  p = cached
    ? Promise.resolve(cached.none ? null : cached)
    : fetch(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(reg)}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((j: { photos?: { thumbnail_large: { src: string }; link: string; photographer: string }[] }) => {
          const ph = j.photos?.[0];
          const out = ph ? { src: ph.thumbnail_large.src, link: ph.link, photographer: ph.photographer } : null;
          try {
            sessionStorage.setItem(key, JSON.stringify(out ?? { none: true }));
          } catch {
            /* session storage unavailable */
          }
          return out;
        })
        .catch(() => null);
  requests.set(reg, p);
  return p;
}

function usePhoto(reg: string | null | undefined) {
  const [state, setState] = useState<{ reg: string | null; info: PhotoInfo | null; done: boolean }>({ reg: null, info: null, done: false });
  useEffect(() => {
    if (!reg) return;
    let live = true;
    fetchPhoto(reg).then((info) => live && setState({ reg, info, done: true }));
    return () => {
      live = false;
    };
  }, [reg]);
  // Without a registration there is nothing to look up: done at once, not loading. (The first state's `reg` is null
  // too, so it must not be taken for the answer.)
  if (!reg) return { reg: null, info: null, done: true };
  return state.reg === reg ? state : { reg, info: null, done: false };
}

/** The user's own photo when the record or aircraft has one (docs/25), else planespotters.net's of the registration. */
export function Photo({ reg, alt, own = null }: { reg: string | null | undefined; alt: string; own?: ShownPhoto | null }) {
  if (own) return <OwnPhoto photo={own} alt={alt} />;
  return <SpottersPhoto reg={reg} alt={alt} />;
}

function SpottersPhoto({ reg, alt }: { reg: string | null | undefined; alt: string }) {
  const { info, done } = usePhoto(reg);
  const [loaded, setLoaded] = useState(false);
  return (
    <div className={`photo${done ? "" : " is-loading"}${loaded ? " is-ready" : ""}`}>
      {info && <img src={info.src} alt={alt} decoding="async" referrerPolicy="no-referrer" className={loaded ? "is-loaded" : ""} onLoad={() => setLoaded(true)} />}
      <span className={`photo__fallback${done ? "" : " shimmer"}`}>{reg ?? t("ui.photo.noRegistration")}</span>
    </div>
  );
}

export function Credit({ reg, short = false, own = null }: { reg: string | null | undefined; short?: boolean; own?: ShownPhoto | null }) {
  if (own) return <OwnCredit />;
  return <SpottersCredit reg={reg} short={short} />;
}

/** Whose photo it is: the user's, or on a whole log's link its owner's. */
function OwnCredit() {
  const { app } = useApp();
  if (app.readOnly && !app.sharedBy) return null;
  return <p className="credit">{app.readOnly ? t("ui.photos.by", { name: app.sharedBy ?? "" }) : t("ui.photos.yours")}</p>;
}

function SpottersCredit({ reg, short }: { reg: string | null | undefined; short: boolean }) {
  const { info, done } = usePhoto(reg);
  if (!reg) return null;
  if (!done) return <p className="credit">{t("ui.photo.looking")}</p>;
  if (!info) return <p className="credit">{t("ui.photo.none")}</p>;
  return (
    <p className="credit">
      {tx(
        "ui.photo.credit",
        { short: short ? "yes" : "no", photographer: info.photographer },
        {
          link: (text) => (
            <a href={info.link} target="_blank" rel="noopener">
              {text}
            </a>
          ),
        },
      )}
    </p>
  );
}
