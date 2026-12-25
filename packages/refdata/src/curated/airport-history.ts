// Airports' history that Wikidata does not give with its day yet (scripts/airport-history.ts, docs/13, "Airport
// history"). A row gives the airport's id as the tables have it now and the last day (local) of what the row says:
//
// - an earlier site: its name and position, with its codes, place and time zone the airport's unless given;
// - a code the airport had before its code moved to another airport: the code alone, with the airport's own name,
//   place and position;
// - a closed airport in no other table (`closed: true`): its own id (`ap_<icao>`), codes, name, place, country,
//   position and time zone, and its last day, after which the row stands for it.
//
// `ourairports` is a closed site's ident at OurAirports, for its elevation and runways; `wikidata` its item, for its
// names in other languages.

import type { AirportHistory } from "../../../core/src/ref/types.ts";

export type CuratedAirportHistory = Pick<AirportHistory, "airportId" | "until"> & Partial<Omit<AirportHistory, "airportId" | "until">>;

export const airportHistory: CuratedAirportHistory[] = [
  // Hohhot Shengle opened at midnight on 26 November 2026, as Baita closed (Xinhua, 26 November 2026).
  { airportId: "ap_zbhh", until: "2026-11-25", name: "Hohhot Baita International Airport", lat: 40.84966, lon: 111.8246, wikidata: "Q3238282", ourairports: "ZBHH" },
  // Athens International opened on 28 March 2001 and took ATH from Ellinikon, which closed. Wikidata knows the opening
  // only to the month.
  { airportId: "ap_lgav", until: "2001-03-27", icao: "LGAT", iata: "ATH", name: "Ellinikon International Airport", lat: 37.89843, lon: 23.72947, wikidata: "Q1430898", ourairports: "GR-0098" },
  // Suvarnabhumi took every flight, and BKK, at 03:00 on 28 September 2006. Don Mueang reopened in 2007 as DMK.
  { airportId: "ap_vtbd", until: "2006-09-27", iata: "BKK" },
  // Qatar Airways and the other airlines moved to Hamad, which has DOH, on 27 May 2014. Wikidata ends Doha
  // International's DOH on 26 May, but nothing it gives took the code over on either day: Hamad's own DOH starts with
  // its soft opening on 30 April, when ten airlines began there.
  { airportId: "ap_otbd", until: "2014-05-26", iata: "DOH" },
  // Rajiv Gandhi International opened on 23 March 2008 with HYD, and Begumpet stopped its scheduled flights.
  { airportId: "ap_vohy", until: "2008-03-22", iata: "HYD" },
  // Berlin Tegel's last departure was Air France's to Paris on 8 November 2020, after its airlines had moved to BER.
  { airportId: "ap_eddt", until: "2020-11-08", closed: true, icao: "EDDT", iata: "TXL", name: "Berlin Tegel Airport", city: "Berlin", country: "DE", lat: 52.55968, lon: 13.28778, tz: "Europe/Berlin", wikidata: "Q9688", ourairports: "DE-0876" },
];
