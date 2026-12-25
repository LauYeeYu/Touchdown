// Lookups over the reference tables, with the user's overrides applied on top
// (docs/10-domain-model.md, "Reference tables").

import type { Airport, AirportHistory, AircraftType, Family, ModelPattern, Operator, RefTables, RegistrationPrefix } from "./types.ts";

export * from "./types.ts";
export * from "./popular.ts";

export interface RefOverrides {
  airports?: Airport[];
  operators?: Operator[];
  aircraftTypes?: AircraftType[];
  familyOverrides?: { designator: string; familyId: string }[];
}

const PRIVATE_OWNER_RE = /^private( owner)?$/i;

function nameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/** A value that names an operator rather than giving its code: lower-case letters, spaces, or longer than a code. */
export function looksLikeOperatorName(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const v = raw.trim();
  return !PRIVATE_OWNER_RE.test(v) && (/[a-z]/.test(v) || /\s/.test(v) || v.length > 3);
}

/**
 * The city to show. OurAirports often adds a district, province or another name in brackets
 * ("Shanghai (Minhang)", "Foggia (FG)", "Gqeberha (Port Elizabeth)") or after a comma ("Manchester, Greater
 * Manchester", "Honolulu, Oahu"). The table keeps them for search.
 */
/**
 * The reference data's names in the interface's language, for showing only (docs/13, "Names in other languages"): by
 * airport id its name and the place it serves, by operator id its name. Matching, search by code and imports keep the
 * data's own names, in English, and the log stores ids. Null: the data's own names.
 */
export interface RefNames {
  airports: Record<string, [string | null, string | null]>;
  operators: Record<string, string>;
}

let shownNames: RefNames | null = null;

/** Show the reference data's names in a language from now on, or as the data has them (null). */
export function showRefNames(names: RefNames | null): void {
  shownNames = names;
}

/** The key of an airport's names: its id, or for an earlier site (RefIndex.airportOn) its id and last day. */
function namesKey(a: Pick<Airport, "id" | "until">): string {
  return a.until ? `${a.id}@${a.until}` : a.id;
}

/** An airport's name as shown: in the interface's language where there is one. An earlier site has its own name. */
export function airportName(a: Pick<Airport, "id" | "name" | "until">): string {
  return shownNames?.airports[namesKey(a)]?.[0] ?? a.name;
}

/** An airline's or other operator's name as shown: in the interface's language where there is one. */
export function operatorName(o: Pick<Operator, "id" | "name">): string {
  return shownNames?.operators[o.id] ?? o.name;
}

/** The place an airport serves, as shown: in the interface's language where there is a name in it, else the data's. */
export function cityName(a: (Pick<Airport, "city"> & { id?: string; until?: string }) | null | undefined): string | null {
  // An earlier site serves the place the airport does now, unless its names say otherwise.
  const shown = a?.id ? (shownNames?.airports[namesKey({ id: a.id, until: a.until })]?.[1] ?? shownNames?.airports[a.id]?.[1]) : null;
  if (shown) return shown;
  return a?.city?.replace(/\s*\(.*\)\s*$/, "").replace(/,.*$/, "").replace(/\s+/g, " ").trim() || null;
}

/** A history row as the airport it was: its id, codes, name, place and position then, and its last day. */
function siteOf(h: AirportHistory): Airport {
  const { airportId, wikidata: _wikidata, ourairports: _ourairports, closed: _closed, ...site } = h;
  return { ...site, id: airportId };
}

function within(date: string | null | undefined, from: string | null, to: string | null): boolean {
  if (!date) return true;
  return (!from || from <= date) && (!to || date <= to);
}

export class RefIndex {
  readonly airports = new Map<string, Airport>();
  readonly operators = new Map<string, Operator>();
  readonly types = new Map<string, AircraftType>();
  readonly families = new Map<string, Family>();
  private airportsByIata = new Map<string, Airport[]>();
  private airportsByIcao = new Map<string, Airport>();
  /** Each airport's earlier sites, the earliest first (docs/13, "Airport history"). */
  private history = new Map<string, AirportHistory[]>();
  /** The earlier sites by the codes they had then. */
  private historyByCode = new Map<string, AirportHistory[]>();
  /** Closed airports in no other table, by id: each one's last row, which stands for it. */
  private closedAirports = new Map<string, AirportHistory>();
  private operatorsByIata = new Map<string, Operator[]>();
  private operatorsByIcao = new Map<string, Operator[]>();
  private operatorsByName = new Map<string, Operator>();
  private patterns = new Map<string, { re: RegExp; source: ModelPattern }[]>();
  private familyOverride = new Map<string, string>();
  private prefixes: (RegistrationPrefix & { re: RegExp; bare: string; dashAt: number })[] = [];
  private referenceOperators: Operator[];
  private referenceAirports: Airport[];
  private ownAirports = new Set<string>();
  /** Changes whenever the airports do (loaded later, the user's own added or changed), for values worked out from them. */
  airportsRevision = 0;

  constructor(tables: RefTables, overrides: RefOverrides = {}) {
    this.referenceOperators = tables.operators;
    this.referenceAirports = [...tables.airports];
    for (const h of [...(tables.airportHistory ?? [])].sort((a, b) => (a.until < b.until ? -1 : a.until > b.until ? 1 : 0))) {
      this.history.set(h.airportId, [...(this.history.get(h.airportId) ?? []), h]);
      for (const code of [h.iata, h.icao]) if (code) this.historyByCode.set(code, [...(this.historyByCode.get(code) ?? []), h]);
      if (h.closed) this.closedAirports.set(h.airportId, h);
    }
    this.setAirports(overrides.airports ?? []);
    for (const o of [...tables.operators, ...(overrides.operators ?? [])]) this.addOperator(o);
    for (const t of [...tables.aircraftTypes, ...(overrides.aircraftTypes ?? [])]) this.types.set(t.designator, t);
    for (const f of tables.families) this.families.set(f.id, f);
    for (const o of overrides.familyOverrides ?? []) this.familyOverride.set(o.designator, o.familyId);
    for (const p of tables.modelPatterns) {
      const list = this.patterns.get(p.designator) ?? [];
      list.push({ re: new RegExp(p.pattern), source: p });
      this.patterns.set(p.designator, list);
    }
    this.prefixes = tables.registrationPrefixes
      .map((p) => ({ ...p, re: new RegExp(p.pattern), bare: p.prefix.replace(/-/g, ""), dashAt: p.prefix.indexOf("-") }))
      .sort((a, b) => b.bare.length - a.bare.length);
  }

  /** The reference airports, then the user's own on top. */
  private setAirports(own: Airport[]) {
    this.airportsRevision++;
    this.airports.clear();
    this.airportsByIata.clear();
    this.airportsByIcao.clear();
    this.ownAirports.clear();
    for (const a of this.referenceAirports) this.addAirport(a);
    for (const a of own) this.addOwnAirport(a);
  }

  /**
   * Add reference airports loaded after the index was built: the small airfields, which the app loads only when a
   * record needs one (docs/13, "Airports"). The user's own airports stay on top.
   */
  addReferenceAirports(list: readonly Airport[]) {
    const own = [...this.ownAirports].map((id) => this.airports.get(id)!);
    this.referenceAirports.push(...list);
    this.setAirports(own);
  }

  /** Add or replace an airport of the user's own (an airport_overrides row). Later lookups find it by its codes. */
  addOwnAirport(a: Airport) {
    this.airportsRevision++;
    this.addAirport(a);
    this.ownAirports.add(a.id);
  }

  /** Whether an airport is one the user added, not one from the reference data. */
  isOwnAirport(id: string | null | undefined): boolean {
    return !!id && this.ownAirports.has(id);
  }

  private addAirport(a: Airport) {
    const old = this.airports.get(a.id);
    if (old) this.removeAirportCodes(old);
    this.airports.set(a.id, a);
    if (a.iata) this.airportsByIata.set(a.iata, [...(this.airportsByIata.get(a.iata) ?? []), a]);
    if (a.icao) this.airportsByIcao.set(a.icao, a);
  }

  private removeAirportCodes(a: Airport) {
    if (a.iata) this.airportsByIata.set(a.iata, (this.airportsByIata.get(a.iata) ?? []).filter((x) => x.id !== a.id));
    if (a.icao && this.airportsByIcao.get(a.icao)?.id === a.id) this.airportsByIcao.delete(a.icao);
  }

  /** Add an operator (the user's own, from operator_overrides). Later lookups find it by code or name. */
  addOperator(o: Operator) {
    this.operators.set(o.id, o);
    if (o.iata) this.operatorsByIata.set(o.iata, [...(this.operatorsByIata.get(o.iata) ?? []), o]);
    if (o.icao) this.operatorsByIcao.set(o.icao, [...(this.operatorsByIcao.get(o.icao) ?? []), o]);
    const key = nameKey(o.name);
    // A name maps to one operator: the user's own wins, then one still operating.
    const cur = this.operatorsByName.get(key);
    if (!cur || o.id.startsWith("op_") === false || (cur.validTo && !o.validTo)) this.operatorsByName.set(key, o);
  }

  /**
   * Replace the user's own airports, operators and family choices with the ones the log holds now. They change after
   * the index is built: by sync (a browser signed in again starts empty and the log arrives later) and by edits.
   */
  setUserOverrides(overrides: Pick<RefOverrides, "airports" | "operators" | "familyOverrides">) {
    this.setAirports(overrides.airports ?? []);
    this.operators.clear();
    this.operatorsByIata.clear();
    this.operatorsByIcao.clear();
    this.operatorsByName.clear();
    for (const o of [...this.referenceOperators, ...(overrides.operators ?? [])]) this.addOperator(o);
    this.familyOverride.clear();
    for (const o of overrides.familyOverrides ?? []) this.familyOverride.set(o.designator, o.familyId);
  }

  /**
   * Airport by IATA (3 letters) or ICAO (4 characters) code, any case. Given a day, the airport that had the code then,
   * as it was then (airportOn): a code an earlier site had, such as Berlin Schönefeld's SXF, finds its airport, and a
   * code that moved to another airport, such as Bangkok's BKK before 28 September 2006, finds the one that had it. A
   * code no airport has now finds the one that had it last, a closed airport's too (Berlin Tegel's TXL). The user's own
   * airport with the code comes first.
   */
  airportByCode(code: string | null | undefined, day?: string | null): Airport | null {
    if (!code) return null;
    const c = code.trim().toUpperCase();
    const now = c.length === 4 ? this.airportsByIcao.get(c) : c.length === 3 ? this.byIata(c) : undefined;
    if (now && this.ownAirports.has(now.id)) return now;
    const earlier = (this.historyByCode.get(c) ?? []).filter((h) => !this.ownAirports.has(h.airportId));
    // The airport that had the code on that day: the first row with it whose last day is not before the day.
    const then = day ? earlier.find((h) => day <= h.until) : undefined;
    if (then) return this.airportOn(then.airportId, day);
    if (now) return now;
    const last = earlier.at(-1);
    return last ? this.airportOn(last.airportId, last.until) : null;
  }

  /** An IATA code can sit on a closed field and its replacement; prefer the one with an ICAO code. */
  private byIata(c: string): Airport | undefined {
    const list = this.airportsByIata.get(c) ?? [];
    return list.find((a) => a.icao) ?? list[0];
  }

  /** An airport by id: from the tables, the user's own, or a closed airport's last row (docs/13, "Airport history"). */
  airport(id: string | null | undefined): Airport | null {
    if (!id) return null;
    const a = this.airports.get(id);
    if (a) return a;
    const closed = this.closedAirports.get(id);
    return closed ? siteOf(closed) : null;
  }

  /**
   * The airport as it was on a day (docs/13, "Airport history"): for a day on or before an earlier site's last day,
   * that site, with its name, position and codes then; else the airport as it is. A flight is placed by its day
   * (flightDay), so a flight before an airport moved is shown where it flew. The user's own airport has no history.
   */
  airportOn(id: string | null | undefined, day: string | null | undefined): Airport | null {
    const now = this.airport(id);
    if (!now || !day || this.ownAirports.has(now.id)) return now;
    const h = this.history.get(now.id)?.find((x) => day <= x.until);
    return h ? siteOf(h) : now;
  }

  /**
   * An airport's earlier sites and codes, the earliest first: for its page, which names them. A closed airport's last
   * row is the airport itself, not one of them.
   */
  earlierSites(id: string | null | undefined): AirportHistory[] {
    return id && !this.ownAirports.has(id) ? (this.history.get(id) ?? []).filter((h) => !h.closed) : [];
  }

  /** A closed airport's last day, for one in no other table (Berlin Tegel's 8 November 2020), else null. */
  closedAfter(id: string | null | undefined): string | null {
    return (id && !this.airports.has(id) && this.closedAirports.get(id)?.until) || null;
  }

  /**
   * Operator by IATA (2 characters) or ICAO (3 letters) code, any case. IATA codes are reused over
   * time, so the one valid on `date` wins: one whose dates cover the day before one without dates.
   * Without a date the one still operating wins. A few codes are held by two airlines at once in
   * different regions (sharedIataCodes in the reference data): among those valid on the date, one from
   * `countries`, the countries of the record's airports, wins.
   */
  operatorByCode(code: string | null | undefined, date?: string | null, countries?: readonly (string | null | undefined)[]): Operator | null {
    if (!code) return null;
    const raw = code.trim();
    if (PRIVATE_OWNER_RE.test(raw)) return this.operators.get("op_private") ?? null;
    const c = raw.toUpperCase();
    const list = c.length === 3 ? this.operatorsByIcao.get(c) : c.length === 2 ? this.operatorsByIata.get(c) : undefined;
    // Not a code (or an unknown one): try the operator's name, as written in a sheet ("Hyundai").
    if (!list?.length) return this.operatorsByName.get(nameKey(raw)) ?? null;
    if (list.length === 1) return list[0]!;
    const onDate = list.filter((o) => within(date, o.validFrom, o.validTo));
    const local = countries?.length ? onDate.filter((o) => o.country && countries.includes(o.country)) : [];
    const valid = local.length ? local : onDate;
    // An operator without dates fits every day only because its period is not recorded, and it is often the
    // code's present holder. On a date, one whose recorded dates cover it comes first.
    const dated = date ? valid.filter((o) => o.validFrom || o.validTo) : [];
    const pool = dated.length ? dated : valid.length ? valid : list;
    return pool.find((o) => !o.validTo) ?? [...pool].sort((a, b) => (b.validTo ?? "").localeCompare(a.validTo ?? ""))[0]!;
  }

  operator(id: string | null | undefined): Operator | null {
    return id ? (this.operators.get(id) ?? null) : null;
  }

  type(designator: string | null | undefined): AircraftType | null {
    return designator ? (this.types.get(designator.toUpperCase()) ?? null) : null;
  }

  familyIdOf(designator: string | null | undefined): string | null {
    if (!designator) return null;
    const d = designator.toUpperCase();
    return this.familyOverride.get(d) ?? this.types.get(d)?.familyId ?? null;
  }

  family(id: string | null | undefined): Family | null {
    return id ? (this.families.get(id) ?? null) : null;
  }

  manufacturerOf(designator: string | null | undefined): string | null {
    return this.type(designator)?.manufacturer ?? null;
  }

  hasPatterns(designator: string): boolean {
    return this.patterns.has(designator);
  }

  /** Does a standard-form model match one of the type's patterns? null when the type has no patterns. */
  modelMatchesType(model: string, designator: string): boolean | null {
    const list = this.patterns.get(designator.toUpperCase());
    if (!list) return null;
    return list.some((p) => p.re.test(model));
  }

  /** Example models in the standard form for a type ("A321-271NX"), as the model patterns give them. */
  modelExamples(designator: string): string[] {
    return (this.patterns.get(designator.toUpperCase()) ?? []).map((p) => p.source.example).filter(Boolean);
  }

  /** Type designators whose patterns match a standard-form model. */
  typesForModel(model: string): string[] {
    const out: string[] = [];
    for (const [designator, list] of this.patterns) if (list.some((p) => p.re.test(model))) out.push(designator);
    return out.sort();
  }

  /**
   * Registration prefix for a registration written with or without its dash. Returns the display form
   * (with the country's dash) when a prefix pattern matches; the longest matching prefix wins.
   */
  classifyRegistration(compact: string): { prefix: RegistrationPrefix; display: string } | null {
    const v = compact.toUpperCase();
    const hasDash = v.includes("-");
    const bareInput = v.replace(/-/g, "");
    for (const p of this.prefixes) {
      if (!bareInput.startsWith(p.bare)) continue;
      const candidates = hasDash ? [v] : [];
      if (p.dashAt >= 0) candidates.push(bareInput.slice(0, p.dashAt) + "-" + bareInput.slice(p.dashAt));
      else candidates.push(bareInput);
      for (const cand of candidates) if (p.re.test(cand)) return { prefix: p, display: cand };
    }
    return null;
  }
}
