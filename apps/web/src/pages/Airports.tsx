// Airports (docs/31-ui.md, "Airports"), from the More menu: every airport with an IATA code, those the log has a
// flight or a sighting at first, each with its flights, transits and sightings and the first and last visits there,
// as `touchdown airports` lists them. "In your log" keeps the log's alone. A search finds any airport, the air bases
// and small airfields without an IATA code too, so the page of any airport opens from here.

import { useEffect, useMemo } from "react";
import { t } from "@touchdown/i18n";
import { AIRPORT_ORDERS, airportList, airportSearchText, shownAirports, sortAirports, type AirportOrder, type AirportRow } from "@touchdown/core/view";
import { Link } from "../lib/link.tsx";
import { useApp } from "../data/context.tsx";
import { textCode } from "../lib/codes.ts";
import { countryName, dateOnly, shortAirport } from "../lib/format.ts";
import { Icon } from "../lib/icons.tsx";
import { Pager, usePaging } from "../components/Pager.tsx";
import { Select } from "../components/Select.tsx";
import { useViewState } from "../lib/viewState.ts";
import { headline } from "../lib/i18n.tsx";

const PAGE_SIZE = 50;

export function Airports() {
  const { app, version } = useApp();
  const { store, ref } = app;
  // Kept for Back (lib/viewState.ts).
  const [q, setQ] = useViewState("q", "");
  // Every airport to start with, as Aircraft types: "In your log" narrows it.
  const [show, setShow] = useViewState<"all" | "log">("show", "all", ["all", "log"]);
  const [sort, setSort] = useViewState<AirportOrder>("sort", "count", AIRPORT_ORDERS);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => airportList(store, ref), [store, ref, version]);
  const countries = useMemo(() => new Set(rows.map((r) => ref.airport(r.id)?.country).filter(Boolean)).size, [rows, ref]);
  const needle = q.trim();
  const all = show === "all";
  // Every airport's search text, made once for the searches out of all of them.
  const searching = all && !!needle;
  const texts = useMemo(
    () => (searching ? new Map([...ref.airports.values()].map((a) => [a.id, airportSearchText(a)])) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ref, version, app.airfieldsLoaded, searching],
  );
  const shown = useMemo(() => sortAirports(shownAirports(ref, rows, { all, search: needle, texts }), sort, ref, needle), [ref, rows, all, needle, texts, sort]);
  // The small airfields are read the first time a search out of every airport finds none, as an airport field reads them.
  useEffect(() => {
    if (all && needle.length >= 3 && !shown.length && !app.airfieldsLoaded) void app.loadAirfields();
  }, [all, needle, shown.length, app]);
  const paging = usePaging(shown, PAGE_SIZE, `${needle}|${show}|${sort}`);
  // By country, the rows of each country under its name.
  const groups: { country: string | null; rows: AirportRow[] }[] = [];
  for (const r of paging.slice) {
    const country = sort === "country" ? countryName(ref.airport(r.id)?.country) : null;
    const last = groups[groups.length - 1];
    if (last && last.country === country) last.rows.push(r);
    else groups.push({ country, rows: [r] });
  }

  return (
    <div className="page airports">
      <h1 className="lead">{headline(rows.length ? t("airport.list.lead", { airports: rows.length, countries }) : t("airport.list.empty"))}</h1>
      <div className="filters" role="search">
        <label className="search">
          <span className="visually-hidden">{t("airport.list.search")}</span>
          <Icon name="search" />
          <input className="input" type="search" placeholder={t("airport.list.searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
        </label>
        <div className="chips" role="radiogroup" aria-label={t("airport.list.show")}>
          {(["all", "log"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={show === k} className="chip" onClick={() => setShow(k)}>
              {t("airport.list.show.option", { show: k })}
            </button>
          ))}
        </div>
        <Select<AirportOrder> label={t("airport.list.sort")} value={sort} onChange={setSort} options={AIRPORT_ORDERS.map((k) => ({ value: k, label: t("airport.list.sort.option", { sort: k }) }))} />
        <span className="filters__count">{t("airport.list.count", { count: shown.length })}</span>
      </div>
      {shown.length > 0 && (
        // By country, the country is each heading, not a column.
        <div className={sort === "country" ? "airports__list airports__list--by-country" : "airports__list"}>
          <Columns />
          <div ref={paging.top} className="list-top" />
          {groups.map((g, i) =>
            g.country === null ? (
              <ul key={i} className="rows">
                {g.rows.map((r) => (
                  <AirportLine key={r.id} id={r.id} row={r} />
                ))}
              </ul>
            ) : (
              <section key={`${g.country}|${i}`} className="airports__country" aria-label={g.country || t("airport.list.cols.country")}>
                <h2 className="airports__country-title">{g.country || "—"}</h2>
                <ul className="rows">
                  {g.rows.map((r) => (
                    <AirportLine key={r.id} id={r.id} row={r} />
                  ))}
                </ul>
              </section>
            ),
          )}
          <Pager paging={paging} kind="airports" />
        </div>
      )}
      {needle && !shown.length && <p className="airports__empty">{t("airport.list.none")}</p>}
    </div>
  );
}

function Columns() {
  return (
    <div className="cols cols--airports" aria-hidden="true">
      <span>{t("airport.list.cols.airport")}</span>
      <span className="airports__country-col">{t("airport.list.cols.country")}</span>
      <span className="num">{t("aircraft.cols.flights")}</span>
      <span className="num airports__wide">{t("airport.transits")}</span>
      <span className="num">{t("aircraft.cols.sightings")}</span>
      <span className="num airports__wide">{t("airport.list.cols.first")}</span>
      <span className="num">{t("airport.list.cols.last")}</span>
    </div>
  );
}

/** One airport: its code and name, its country, then what the log has there, dashes for one it has never been to. */
function AirportLine({ id, row }: { id: string; row: AirportRow }) {
  const { app } = useApp();
  const a = app.ref.airport(id)!;
  const country = countryName(a.country);
  const day = (d: string | null) => (d ? dateOnly(d, { day: "numeric", month: "short", year: "numeric" }) : "—");
  return (
    <li>
      <Link className="row row--airports" to="/airports/$id" params={{ id }}>
        <span className="row__route-wrap">
          <span className="row__route">{textCode(a)}</span>
          {/* Phones hide the country column, so the country moves under the name. */}
          <span className="row__cities">
            {shortAirport(a, app.ref)}
            {country && <span className="row__country-phone">{` · ${country}`}</span>}
          </span>
        </span>
        <span className="row__cell">{country || "—"}</span>
        <span className="row__num tabular">
          {row.flights ? <span className="dot dot--flown" /> : null}
          {row.flights || "—"}
        </span>
        <span className="row__num airports__wide tabular">{row.transits || "—"}</span>
        <span className="row__num tabular">
          {row.sightings ? <span className="dot dot--spotted" /> : null}
          {row.sightings || "—"}
        </span>
        <span className="row__num row__num--date airports__wide tabular">{day(row.first)}</span>
        <span className="row__num row__num--date tabular">{day(row.last)}</span>
      </Link>
    </li>
  );
}
