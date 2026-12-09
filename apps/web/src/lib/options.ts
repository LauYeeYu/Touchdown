// A select's options for the log's airlines and airports: the label shown, and what else its search finds them by
// (Select, `terms`): their codes, and the reference data's own names, in English, when the label is in another
// language.

import { cityName, type RefIndex } from "@touchdown/core";
import type { SelectOption } from "../components/Select.tsx";
import { airportWithCode } from "./codes.ts";
import { airlineLabel } from "./format.ts";

export function airlineOption(id: string, ref: RefIndex): SelectOption {
  const o = ref.operator(id);
  return { value: id, label: airlineLabel(id, ref), terms: [o?.iata, o?.icao, o?.name] };
}

export function airportOption(id: string, ref: RefIndex): SelectOption {
  const a = ref.airport(id);
  return { value: id, label: airportWithCode(id, ref), terms: [a?.iata, a?.icao, a?.name, a?.city, cityName(a)] };
}
