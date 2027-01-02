// Photos (docs/31-ui.md, "Photos"; docs/25, "The Photos page"), from the More menu once the log has photos: every photo
// of the user's own, once each whatever the number of aircraft on it, newest first under the day it was taken. A search
// finds photos by their aircraft's registration, airline and type, the flight and its airports, their kind and their
// file name; chips narrow them to one kind (the cockpits the user has been in), and a year to one year. A photo opens
// in the viewer, where its kind is changed and its records open. `touchdown photos list` lists the same.

import { useMemo } from "react";
import { t } from "@touchdown/i18n";
import { photoKind, PHOTO_KINDS, type PhotoKind } from "@touchdown/core";
import { photoAircraftDetails, photoKindName, photoList, shownPhotos, type PhotoListItem } from "@touchdown/core/view";
import { useApp } from "../data/context.tsx";
import { Link } from "../lib/link.tsx";
import { codeStyle } from "../lib/codes.ts";
import { dateOnly, dateTimeYearLabel } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { headline } from "../lib/i18n.tsx";
import { useViewState } from "../lib/viewState.ts";
import { Pager, usePaging } from "../components/Pager.tsx";
import { Select } from "../components/Select.tsx";
import { OwnPhoto, PhotoKindSelect, PhotoViewer } from "../components/OwnPhotos.tsx";
import { PhotoKindChips, useViewing } from "../components/RecordPhotos.tsx";

/** A page of tiles: 60 fills whole rows of 3, 4, 5 or 6 tiles, as the grid has at a phone's width to a wide screen's. */
const PAGE_SIZE = 60;

export function Photos() {
  const { app, version } = useApp();
  const { store, ref } = app;
  // Kept for Back (lib/viewState.ts).
  const [q, setQ] = useViewState("q", "");
  const [kindChosen, setKind] = useViewState<PhotoKind | "">("kind", "", ["", ...PHOTO_KINDS]);
  const [year, setYear] = useViewState("year", "");

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const items = useMemo(() => photoList(store, ref), [store, ref, version]);
  const aircraft = useMemo(() => new Set(items.flatMap((i) => i.records.map((m) => (m.table === "flights" ? store.get("flights", m.id) : store.get("sightings", m.id))?.airframeId ?? `${m.table}:${m.id}`))).size, [items, store]);
  const years = useMemo(() => [...new Set(items.map((i) => i.day?.slice(0, 4)).filter((y): y is string => !!y))].sort().reverse(), [items]);
  const needle = q.trim();
  const shownYear = years.includes(year) ? year : "";
  // The kinds the search and the year leave, each with its count; a kind none of them has shows all.
  const searched = useMemo(() => shownPhotos(items, { year: shownYear, search: needle }), [items, shownYear, needle]);
  const kinds = PHOTO_KINDS.map((k) => [k, searched.filter((i) => i.kind === k).length] as [PhotoKind, number]).filter(([, n]) => n > 0);
  const kind = kindChosen && kinds.some(([k]) => k === kindChosen) ? kindChosen : "";
  const shown = kind ? searched.filter((i) => i.kind === kind) : searched;
  const paging = usePaging(shown, PAGE_SIZE, `${needle}|${kind}|${shownYear}`);
  const viewer = useViewing(items.map((i) => i.photo), paging.slice.map((i) => i.photo));

  // The page's photos under the day they were taken.
  const groups: { day: string | null; items: PhotoListItem[] }[] = [];
  for (const i of paging.slice) {
    const last = groups[groups.length - 1];
    if (last && last.day === i.day) last.items.push(i);
    else groups.push({ day: i.day, items: [i] });
  }
  const byFile = new Map(items.map((i) => [i.photo.file, i]));

  const tile = (i: PhotoListItem) => {
    const one = i.labels.length === 1 ? i.labels[0]! : null;
    return (
      <li key={i.photo.file} className="photo-tile">
        <button type="button" className="photo-tile__open" onClick={() => viewer.open(paging.slice.indexOf(i))} aria-label={t("ui.photos.open", { n: paging.start + paging.slice.indexOf(i) + 1, count: shown.length })}>
          <OwnPhoto photo={i.photo} size="thumb" alt="" />
        </button>
        <div className="photo-tile__words">
          <p className="photo-tile__title">
            <span>{i.labels.map((l) => l.registration).join(" · ")}</span>
            {i.kind !== "exterior" && <span className="photo-tile__how">{photoKindName(i.kind)}</span>}
          </p>
          <p className="photo-tile__detail">{one ? one.detail : t("import.photos.aircraftCount", { count: i.labels.length })}</p>
        </div>
      </li>
    );
  };

  return (
    <div className="page page--wide photos-page">
      <h1 className="lead">{headline(items.length ? t("ui.photos.page.lead", { count: items.length, aircraft }) : t("ui.photos.page.empty"))}</h1>
      {items.length > 0 && (
        <div className="filters" role="search">
          <label className="search">
            <span className="visually-hidden">{t("ui.photos.page.search")}</span>
            <Icon name="search" />
            <input className="input" type="search" placeholder={t("ui.photos.page.searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
          </label>
          <PhotoKindChips total={searched.length} kinds={kinds} kind={kind} onChange={setKind} />
          {years.length > 1 && <Select label={t("ui.photos.page.year")} value={shownYear} onChange={setYear} options={[{ value: "", label: t("ui.photos.page.allYears") }, ...years.map((y) => ({ value: y, label: y }))]} />}
          <span className="filters__count">{t("ui.photos.total", { count: shown.length })}</span>
        </div>
      )}
      <div ref={paging.top} className="list-top" />
      {groups.map((g) => (
        <section key={g.day ?? "none"} className="photo-day" aria-label={g.day ? dateOnly(g.day, { day: "numeric", month: "long", year: "numeric" }) : t("import.photos.noTime")}>
          <h2 className="photo-day__title">
            {g.day ? dateOnly(g.day, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : t("import.photos.noTime")}
            <span>{t("ui.photos.total", { count: g.items.length })}</span>
          </h2>
          <ul className="photo-tiles">{g.items.map(tile)}</ul>
        </section>
      ))}
      <Pager paging={paging} kind="photos" />
      {items.length > 0 && !shown.length && <p className="photos-page__none">{t("ui.photos.page.none")}</p>}
      {viewer.isOpen && (
        <PhotoViewer
          photos={viewer.list}
          start={viewer.start}
          alt={(p) => byFile.get(p.file)?.labels.map((l) => l.registration).join(", ") ?? p.file}
          onClose={viewer.close}
          caption={(p) => (
            <>
              {byFile.get(p.file)?.labels.map((l) => l.registration).join(" · ")}
              <small>{p.takenAt ? dateTimeYearLabel(p.takenAt) : t("ui.photos.noTime")}</small>
            </>
          )}
          aircraft={(p) => photoAircraftDetails(store, ref, p.file, codeStyle())}
          credit={t("ui.photos.yours")}
          actions={app.readOnly ? undefined : (p) => <PhotoKindSelect value={photoKind(p)} onChange={(k) => app.setPhotoKind(p.file, k)} />}
          panel={(p) => {
            const item = byFile.get(p.file);
            if (!item) return null;
            return (
              <div className="photo-aircraft" role="group" aria-label={t("ui.photos.aircraft")}>
                <span className="photo-aircraft__label">{t("ui.photos.aircraft")}</span>
                <ul className="photo-aircraft__list">
                  {item.records.map((m, n) => (
                    <li key={`${m.table}:${m.id}`}>
                      <Link className="photo-aircraft__suggest" {...(m.table === "flights" ? { to: "/flights/$id", params: { id: m.id } } : { to: "/spotting/$id/edit", params: { id: m.id } })}>
                        <span className="photo-aircraft__words">
                          <b>{item.labels[n]!.registration}</b>
                          {item.labels[n]!.detail && <span>{item.labels[n]!.detail}</span>}
                        </span>
                        <Icon name="arrow-right" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            );
          }}
        />
      )}
    </div>
  );
}
