// The globe inside a page (docs/31-ui.md, "Globe"): a head row with the page's legend or switches, then the globe
// with Expand in its top corner, zoom buttons and a hint. An airport's globe has Routes and Layout in the other corner. The head row is the same as the flat map's, so switching
// between them moves nothing. Expand shows the whole panel full screen; Esc, Back on Android or Collapse return it
// to the page. Without the Fullscreen API it covers the window instead.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@touchdown/i18n";
import { tx } from "../lib/i18n.tsx";
import { Globe, type GlobeHandle, type GlobeView } from "./Globe.tsx";
import type { MapFlight, MapSpot } from "./maps.tsx";
import { Icon } from "../lib/icons.tsx";
import type { TrackMarker, TrackSample } from "../lib/trackStatus.ts";
import { TrackLoadingNote } from "../lib/trackLoading.tsx";
import { STEP } from "../lib/globeZoom.ts";

interface Props {
  flights: MapFlight[];
  spots: MapSpot[];
  label: string;
  /** The page's legend items or switches, before the Expand button. */
  head?: ReactNode;
  /** Said after the gestures, e.g. how many flights have recorded tracks. */
  note?: string;
  onFlightClick?: (f: MapFlight) => void;
  onAirportClick?: (airportId: string) => void;
  /** Dashed reference great circles (a flight's page draws its great circle beside the recorded track). */
  greatCircles?: [number, number][][];
  /** One flight's recorded positions, for the hover on its track (Globe). */
  samples?: TrackSample[];
  takeoff?: number | null;
  /** The aircraft drawn at a recorded position (Globe). */
  marker?: TrackMarker;
  /** An airport's code and position, for the other airports a flight's globe shows zoomed in (Globe). */
  airportMark?: (airportId: string) => { code: string; at: [number, number] } | null;
  /** The stage's height in a page, to match the flat map it replaces; by default it follows the window. */
  height?: number;
  /** A flight's own globe, framed as close as its route or track fits (Globe). */
  closeUp?: boolean;
  /**
   * An airport's layout: the globe zooms on to its gates, and Routes and Layout glide to its flights' routes, its
   * first view, and to its layout (Globe).
   */
  frame?: [number, number][];
  /** In the page, a finger scrolls the page unless it lands on the track, and two fingers turn and zoom (Globe). */
  fingerScrolls?: boolean;
  /** A globe of many flights that zooms on to any airport's grounds, as Statistics' does (Globe). */
  deep?: boolean;
  className?: string;
}

export function GlobePanel({ flights, spots, label, head, note, onFlightClick, onAirportClick, greatCircles, samples, takeoff, marker, airportMark, height, closeUp, frame, fingerScrolls, deep, className = "" }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const globe = useRef<GlobeHandle>(null);
  const [full, setFull] = useState(false);
  // Whether the globe draws OpenStreetMap's airport maps, which then need its credit on the globe (ODbL).
  const [osm, setOsm] = useState(false);
  // An airport's view the globe shows, its routes or its layout, or neither once turned or zoomed away.
  const [view, setView] = useState<GlobeView | null>(null);

  useEffect(() => {
    const sync = () => setFull(!!panel.current && document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  // The window-covering fallback has no browser gesture to leave it: Esc does.
  useEffect(() => {
    if (!full || document.fullscreenElement) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [full]);

  const toggle = () => {
    if (full) {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => setFull(false));
      else setFull(false);
    } else if (panel.current?.requestFullscreen) {
      panel.current.requestFullscreen().catch(() => setFull(true));
    } else setFull(true);
  };

  const opens = onFlightClick && onAirportClick ? "both" : onAirportClick ? "airport" : onFlightClick ? "route" : "none";
  const zoom = full ? "full" : "page";
  // A touch screen's hint names the two fingers when one finger is the page's.
  const fingers = fingerScrolls && !full && typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  return (
    <div className={`map-wrap globe-panel${full ? " is-full" : ""}${className ? ` ${className}` : ""}`} ref={panel}>
      {head && <div className="legend globe-panel__head">{head}</div>}
      <div className="globe-stage" style={height && !full ? { height } : undefined}>
        <Globe ref={globe} flights={flights} spots={spots} greatCircles={greatCircles} samples={samples} takeoff={takeoff} marker={marker} airportMark={airportMark} onAirportMaps={setOsm} closeUp={closeUp} frame={frame} fingerScrolls={fingerScrolls} deep={deep} onView={setView} contained={!full} onFlightClick={onFlightClick} onAirportClick={onAirportClick} label={t("maps.globe.label", { label, zoom })} />
        {frame && frame.length > 0 && flights.length > 0 && (
          <div className="globe-views" role="group" aria-label={t("maps.globe.views")}>
            <button type="button" className="globe-view" aria-pressed={view === "routes"} onClick={() => globe.current?.show("routes")} aria-label={t("maps.globe.routesLabel")}>
              <Icon name="earth" />
              <span className="globe-view__text">{t("maps.globe.routes")}</span>
            </button>
            <button type="button" className="globe-view" aria-pressed={view === "layout"} onClick={() => globe.current?.show("layout")} aria-label={t("maps.globe.layoutLabel")}>
              <Icon name="tower-control" />
              <span className="globe-view__text">{t("maps.globe.layout")}</span>
            </button>
          </div>
        )}
        <button type="button" className="globe-expand" onClick={toggle} aria-label={full ? t("maps.globe.collapseLabel") : t("maps.globe.expandLabel")}>
          <Icon name={full ? "minimize-2" : "maximize-2"} />
          {full ? t("maps.globe.collapse") : t("maps.globe.expand")}
        </button>
        <div className="globe-controls" aria-label={t("maps.globe.controls")}>
          <button type="button" className="icon-btn globe-btn" onClick={() => globe.current?.zoomBy(STEP)} aria-label={t("maps.globe.zoomIn")} title={t("maps.globe.zoomIn")}>
            <Icon name="plus" />
          </button>
          <button type="button" className="icon-btn globe-btn" onClick={() => globe.current?.zoomBy(1 / STEP)} aria-label={t("maps.globe.zoomOut")} title={t("maps.globe.zoomOut")}>
            <Icon name="minus" />
          </button>
          <button type="button" className="icon-btn globe-btn" onClick={() => globe.current?.reset()} aria-label={t("maps.globe.reset")} title={t("maps.globe.reset")}>
            <Icon name="rotate-ccw" />
          </button>
        </div>
        <TrackLoadingNote waiting={flights.filter((f) => f.pending).length} total={flights.filter((f) => f.pending || f.track).length} one={flights.length === 1} />
        {osm && (
          <p className="globe-credit">
            {tx(
              "maps.globe.osmCredit",
              {},
              {
                link: (text) => (
                  <a href="https://www.openstreetmap.org/copyright" rel="noopener" target="_blank">
                    {text}
                  </a>
                ),
              },
            )}
          </p>
        )}
        <p className="globe-hint">
          {fingers ? t("maps.globe.hintFingers", { opens }) : t("maps.globe.hint", { zoom, opens })}
          {note && ` · ${note}`}
        </p>
      </div>
    </div>
  );
}
