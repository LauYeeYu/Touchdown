// Earlier sites of airports that Wikidata does not link to their new airport yet (scripts/airport-history.ts, docs/13,
// "Airport history"). A row gives the airport's id as the tables have it now, the last day (local) at the earlier site,
// and the site's name and position; its codes, place and time zone are the airport's unless given. `ourairports` is
// the closed site's ident at OurAirports, for its elevation and runways; `wikidata` its item, for its names in other
// languages.

import type { AirportHistory } from "../../../core/src/ref/types.ts";

export type CuratedAirportHistory = Pick<AirportHistory, "airportId" | "until" | "name" | "lat" | "lon"> & Partial<Pick<AirportHistory, "icao" | "iata" | "city" | "elevationFt" | "tz" | "wikidata" | "ourairports">>;

export const airportHistory: CuratedAirportHistory[] = [
  // Hohhot Shengle opened at midnight on 26 November 2026, as Baita closed (Xinhua, 26 November 2026).
  { airportId: "ap_zbhh", until: "2026-11-25", name: "Hohhot Baita International Airport", lat: 40.84966, lon: 111.8246, wikidata: "Q3238282", ourairports: "ZBHH" },
];
