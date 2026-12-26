// Reference tables shipped with the app (docs/10-domain-model.md, "Reference tables").
// packages/refdata builds them; the app reads them with the user's *_overrides applied on top.

export interface Airport {
  id: string; // ap_<icao lower>, or ap_<ourairports ident lower> when there is no ICAO code; the user's own: a ULID
  icao: string | null;
  iata: string | null;
  name: string;
  city: string | null;
  country: string; // ISO 3166-1 alpha-2
  lat: number;
  lon: number;
  elevationFt: number | null;
  tz: string; // IANA time zone
  /**
   * The last day (YYYY-MM-DD, local) of an airport as it was, from RefIndex.airportOn: an earlier site, earlier codes,
   * or a closed airport. None on the airport as it is.
   */
  until?: string;
}

/**
 * An airport as it was until a day (docs/13, "Airport history"), with its name, place and codes then: the earlier site
 * of a code that moved to a new airport, the codes an airport had before its code moved to another, or a closed
 * airport that is in no other table, whose last row stands for it. The airport as it is comes from the airports table.
 */
export interface AirportHistory extends Omit<Airport, "id" | "until"> {
  airportId: string;
  until: string; // YYYY-MM-DD, the last day (local) as this row has it
  wikidata: string | null; // the old airport's Wikidata item, for its names in other languages
  ourairports: string | null; // its OurAirports ident (a closed airport), for its runways
  /** A closed airport's last row: the airport is in no other table, and this row stands for it after its last day. */
  closed?: boolean;
}

/** A runway of a reference airport (OurAirports' runways.csv): its two ends, low and high, and its width. */
export interface Runway {
  airportId: string;
  leIdent: string | null; // the low end's designator, "13R"
  leLat: number;
  leLon: number;
  heIdent: string | null; // the high end's, "31L"
  heLat: number;
  heLon: number;
  widthFt: number | null;
}

/**
 * A part of an airport's map (OpenStreetMap's aeroway features): its grounds, an apron, a passenger building (a
 * terminal, a satellite or a pier), a taxiway or a gate.
 */
export interface AirportMapPart {
  airportId: string;
  kind: "area" | "apron" | "terminal" | "satellite" | "pier" | "taxiway" | "taxilane" | "gate";
  ref: string | null; // a terminal's "T5", a taxiway's "A", a gate's "23"
  /** Encoded polylines (Google's algorithm, 1e5), one per ring or line, joined by spaces; a gate's is one point. */
  shape: string;
  widthM: number | null; // a taxiway's, where OpenStreetMap gives it
}

export type OperatorKind =
  | "airline"
  | "cargo"
  | "charter"
  | "business"
  | "private"
  | "government"
  | "military"
  | "manufacturer"
  | "lessor"
  | "other";

export interface Operator {
  id: string; // op_<icao lower>; op_iata_<iata lower> when there is no ICAO code; op_private for private owners
  icao: string | null;
  iata: string | null;
  name: string;
  callsign: string | null;
  country: string | null;
  kind: OperatorKind;
  validFrom: string | null; // YYYY-MM-DD
  validTo: string | null; // YYYY-MM-DD; null = still operating
}

export type EngineType = "jet" | "turboprop" | "piston" | "electric" | "other";
export type WakeCategory = "L" | "M" | "H" | "J";
/** What kind of aircraft a type is, as ICAO's aircraft description has it: a landplane, a seaplane, an amphibian, a helicopter, a gyroplane or a tiltrotor. */
export type AircraftKind = "landplane" | "seaplane" | "amphibian" | "helicopter" | "gyroplane" | "tiltrotor";

export interface AircraftType {
  designator: string; // ICAO type designator
  manufacturer: string;
  name: string;
  familyId: string | null;
  engineType: EngineType | null;
  engineCount: number | null;
  wtc: WakeCategory | null;
  kind: AircraftKind | null;
}

export interface Family {
  id: string; // e.g. A320, B737, E175
  name: string;
  manufacturer: string;
}

/**
 * A type's figures from its Wikipedia article (docs/13-reference-data.md, "Type figures"), metric, null where the
 * article gives none. `article` and `revision` say where they were read.
 */
export interface TypeSpecs {
  designator: string;
  article: string;
  revision: number;
  lengthM: number | null;
  /** The wingspan; a helicopter's main rotor diameter. */
  spanM: number | null;
  heightM: number | null;
  fuselageWidthM: number | null;
  wingAreaM2: number | null;
  sweepDeg: number | null;
  mtowKg: number | null;
  rangeKm: number | null;
  cruiseKmh: number | null;
  cruiseMach: number | null;
  seatsTypical: number | null;
  seatsMax: number | null;
  engines: string | null;
}

/** What a type is for, from its classes in Wikidata (docs/13-reference-data.md, "Type figures"). */
export type TypeRole = "airliner" | "business" | "light" | "helicopter" | "military" | "other";

/**
 * A type's figures from Wikidata (docs/13-reference-data.md, "Type figures"), for the types without curated figures
 * and to fill gaps in those. One item a designator, metric, null where the item states none. `item` and `revision`
 * say where they were read.
 */
export interface TypeWikidata {
  designator: string;
  /** The item's id, as "Q6475". */
  item: string;
  revision: number;
  /** The item's English label. */
  label: string | null;
  role: TypeRole | null;
  lengthM: number | null;
  /** The wingspan; a helicopter's main rotor diameter. */
  spanM: number | null;
  heightM: number | null;
  mtowKg: number | null;
  rangeKm: number | null;
  cruiseKmh: number | null;
  seatsMax: number | null;
  engines: string | null;
  /** YYYY-MM-DD, YYYY-MM or YYYY, as precise as the item states it. */
  firstFlight: string | null;
  introduced: string | null;
  built: number | null;
}

/**
 * A type's figures from the specifications template of its English Wikipedia article (docs/13-reference-data.md,
 * "Type figures"), for the types that neither the curated figures nor Wikidata give a length and a span. Metric, null
 * where the template states none. `article` and `revision` say where they were read.
 */
export interface TypeWikipedia {
  designator: string;
  article: string;
  revision: number;
  lengthM: number | null;
  /** The wingspan; a helicopter's main rotor diameter. */
  spanM: number | null;
  heightM: number | null;
  mtowKg: number | null;
}

/** A family's history from its main article's infobox. */
export interface FamilyFacts {
  familyId: string;
  article: string;
  revision: number;
  firstFlight: string | null;
  introduced: string | null;
  built: number | null;
  builtAsOf: string | null;
  status: string | null;
}

/**
 * A family's shape seen from above, for its silhouettes (G11): what its figures do not say. Fractions are of the
 * length, the half-span or the fuselage's width. `checked`: a person has compared the drawing with the real aircraft
 * (G11), so it may be shown.
 */
export interface SilhouetteShape {
  kind: "jet" | "prop" | "helicopter";
  /** The nose's length in fuselage widths (1.6 a round airliner's, 3 a pointed one), and the tail cone's. */
  nose?: number;
  tail?: number;
  /**
   * A T-tail's fin and the fairing at its top, seen from above as a narrow strip (a 727's, a Tu-154's): the tail cone
   * narrows straight in to its width (of the fuselage's), which then runs to a point at the end, from `length` fuselage
   * widths before it.
   */
  fairing?: { width: number; length: number };
  /** A helicopter's tail boom, as a share of the length: a thin tube behind the cabin. */
  boom?: number;
  /**
   * The wing: its root's leading edge along the fuselage, its root chord (of the length), the tip's chord (of the root's).
   * `tipTanks`: fuel tanks on the tips (the older Learjets'). `ogee`: an ogee delta's curved leading edge (Concorde's),
   * swept steeply along the fuselage, then less, out to a short tip, or with `crank` a double delta's (a Tu-144's),
   * straight to the crank at that fraction of the reach and of the way back to the tip, then straight to the tip.
   * `pods`: the main landing gear's fairings at that fraction of the half-span, reaching back past the trailing edge (a
   * Tu-154's). `glove`: a swing wing's fixed glove (a Tu-160's), from the fuselage at `at` of the length out to the
   * leading edge at `reach` of the half-span. `swept`: a swing wing's sweep in degrees when swept back, its outer panel
   * turning under the glove, swept back its leading edge starting at the glove's corner; it is drawn spread, and a hover
   * sweeps it (components/Silhouette.tsx); `sweptSpan` its span swept back, in metres, as its article states it.
   * `fold`: folding wings' span folded, in metres (a 777X's, a Hornet's, from the curated `wingFolds`): each folds up
   * about a hinge along the line of flight, the part outboard of it upright at that span; it is drawn spread, and a
   * hover folds it.
   */
  wing: {
    at: number;
    root: number;
    tip: number;
    device?: "winglet" | "raked" | "sharklet" | "blended" | null;
    tipTanks?: boolean;
    ogee?: boolean;
    crank?: [number, number];
    pods?: number;
    glove?: { at: number; reach: number };
    swept?: number;
    sweptSpan?: number;
    fold?: number;
  };
  /**
   * Engines on the wing at fractions of the half-span, `ahead` of their length ahead of the leading edge (0.7 unless
   * given, an Il-86's on long pylons nearly all; `over`: over or under the wing's rear and past its trailing edge by
   * `past` of their length, half unless given, as a HondaJet's above it and Concorde's nozzles below it show from
   * above; `long` fuselage widths long where given, an SR-71's from its inlet's spike to its nozzle), beside the tail
   * (two, their centre at `at` of the length where the tailplane does not set it, `long` fuselage widths long and
   * `apart` widths from the centreline where given: a Tu-16's in its wing roots, a Tu-22's on its back;
   * four in pairs side by side, an Il-62's; a 727's third, in the tail cone, does not show from above), one in the fin
   * over the tail cone (`fin`, a DC-10's, wider than the fuselage where it narrows), one on top of the rear fuselage
   * (`top`, a Cirrus SF50's), or one in the nose as well as those on the wing (`nose`, a trimotor's). `paired`: each
   * place on the wing a pod of two engines side by side (a B-52's).
   */
  engines?: { wing?: number[]; ahead?: number; over?: boolean; past?: number; rear?: 2 | 3 | 4; at?: number; long?: number; apart?: number; fin?: boolean; top?: boolean; nose?: boolean; paired?: boolean; size?: number };
  /**
   * Foreplanes behind the cockpit (a Tu-144's): along the length, and their span (of the wingspan). `chord`: their root's
   * chord (of the length), for a fighter's small swept delta, its leading edge swept back. `retracts`: they fold into the
   * fuselage for cruise, as a hover shows.
   */
  canard?: { at: number; span: number; chord?: number; retracts?: boolean };
  /** A radar dome over the fuselage (an E-3's): its centre along the length, and its diameter in metres. */
  radome?: { at: number; diameter: number };
  /**
   * Twin booms (a Cessna 337's) at a fraction of the half-span, carrying the tailplane between them; the fuselage a pod
   * that ends at `pod` of the length, with a propeller at each end. `pusher: false`: none at the pod's end, as on a
   * P-38, whose engines are at the booms' fronts, or a jet's (a Vampire's).
   */
  booms?: { at: number; pod: number; pusher?: boolean };
  /** A helicopter's tail fan in a shroud in its fin (a fenestron), in place of a tail rotor. */
  fenestron?: boolean;
  /**
   * A helicopter's rotors, where it has not one main rotor and a tail rotor: two in tandem over its ends (a Chinook's,
   * its length then from the front rotor's tip to the rear one's), two on one mast turning opposite ways (`coaxial`, a
   * Kamov's), or two side by side on masts close together, meshing (`intermeshing`, a K-MAX's). None has a tail rotor.
   */
  rotors?: "tandem" | "coaxial" | "intermeshing";
  /** A gyroplane: its rotor turned by the air, a pusher propeller behind the cabin, and no tail rotor. */
  gyro?: boolean;
  /**
   * A helicopter's one main rotor turns clockwise seen from above, as most French and Russian designs' do; anticlockwise,
   * as most others', unless given. A hover shows it (components/Silhouette.tsx).
   */
  clockwise?: boolean;
  /**
   * A tiltrotor: the nacelles at its wingtips turn from forward, as drawn, to upright, their proprotors (`blades` each)
   * with them, as a hover shows.
   */
  tilts?: boolean;
  /**
   * The tailplane: its span (of the wingspan; none for a delta), its root's leading edge along the fuselage and its sweep.
   * `beyond`: a T-tail's on top of a swept fin, whose tips may reach past the tail cone (a Tu-134's).
   */
  stab: { span: number; at: number; sweep: number; root?: number; beyond?: boolean };
  /** Propellers' diameter in metres, at the engines or the nose. */
  prop?: number;
  /** A helicopter's main rotor blades, a tiltrotor's proprotor's. */
  blades?: number;
  /** For drawing only, where the figures give none: the fuselage's width (m) and the wing's sweep (degrees). */
  width?: number;
  sweep?: number;
}

export interface ModelPattern {
  designator: string;
  pattern: string; // regex source, matched against the standard model form (e.g. "A321-271NX")
  example: string;
}

export interface RegistrationPrefix {
  prefix: string; // as written in the display form, e.g. "N", "B-", "B-H", "JA", "D-"
  country: string; // ISO 3166-1 alpha-2
  pattern: string; // regex source matched against the display form, e.g. "^N[1-9][0-9A-HJ-NP-Z]{0,4}$"
}

export interface RefTables {
  airports: Airport[];
  operators: Operator[];
  aircraftTypes: AircraftType[];
  families: Family[];
  modelPatterns: ModelPattern[];
  registrationPrefixes: RegistrationPrefix[];
  /** The airports' earlier sites; none in tables built without them. */
  airportHistory?: AirportHistory[];
}

// On-disk layout of one reference table: column names once, then one array per row.
export interface RefTableFile {
  table: string;
  version: string; // build date, YYYY-MM-DD
  sources: string[]; // attribution lines
  columns: string[];
  rows: unknown[][];
}

export function rowsToObjects<T>(file: RefTableFile): T[] {
  return file.rows.map((row) => {
    const out: Record<string, unknown> = {};
    file.columns.forEach((c, i) => (out[c] = row[i] ?? null));
    return out as T;
  });
}

/**
 * The user's own airport (an airport_overrides row) in the reference shape. Null while it lacks a position or a time
 * zone, which every airport needs (distances, maps, local times).
 */
export function airportFromOverride(row: {
  id: string;
  icao: string | null;
  iata: string | null;
  name: string | null;
  city: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
  elevationFt: number | null;
  tz: string | null;
}): Airport | null {
  if (row.lat === null || row.lon === null || !row.tz) return null;
  return {
    id: row.id,
    icao: row.icao,
    iata: row.iata,
    name: row.name ?? row.icao ?? row.iata ?? row.id,
    city: row.city,
    country: row.country ?? "",
    lat: row.lat,
    lon: row.lon,
    elevationFt: row.elevationFt,
    tz: row.tz,
  };
}

/** The user's own operator (an operator_overrides row) in the reference shape. */
export function operatorFromOverride(row: {
  id: string;
  icao: string | null;
  iata: string | null;
  name: string | null;
  callsign: string | null;
  country: string | null;
  kind: OperatorKind | null;
  validFrom: string | null;
  validTo: string | null;
}): Operator {
  return {
    id: row.id,
    icao: row.icao,
    iata: row.iata,
    name: row.name ?? row.icao ?? row.iata ?? "Operator",
    callsign: row.callsign,
    country: row.country,
    kind: row.kind ?? "other",
    validFrom: row.validFrom,
    validTo: row.validTo,
  };
}
