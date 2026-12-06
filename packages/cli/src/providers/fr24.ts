// Flightradar24 aircraft pages, read through a Chrome the user started with --remote-debugging-port and signed
// in to (docs/13-reference-data.md, "Airframe facts"). Opt-in (--fr24): FR24's terms allow access only through
// a human-operated browser, so the user decides whether to use this. One page at a time, a pause between
// pages, answers cached; a bot check stops it, and nothing tries to get past one.
//
// The page gives the model, type code, Mode S code, serial number and a date: before its redesign, a month beside
// the age ("AGE (Oct 2009)"), since then the first flight as a month or a year ("Sep 2024", "1975"). Neither is a
// day, and the month was not always the first flight (for a brand-new aircraft it could be months later, likely
// delivery). So it is never stored, and only rejects an answer when a record is more than a year before it. Its
// details are labelled rows on the old page and terms with their descriptions on the new one, read in the old
// page's words (`termRows`), so a page read now and one kept from before read alike.

import { t } from "@touchdown/i18n/cli";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalMaker, modelFromSource, registrationMatchForm, type AirframeFacts, type Evidence, type RefIndex } from "@touchdown/core";
import { ChromeTab } from "../chrome.ts";
import type { Provider, ProviderResult } from "../airframes.ts";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export interface Fr24Page {
  title: string;
  rows: [string, string][]; // label, value, from the aircraft details block
  fetchedAt: string;
}

export interface Fr24Options {
  port: number;
  delayMs: number;
  cacheDir: string;
  maxAgeDays: number;
  refresh?: boolean;
  offline?: boolean;
}

const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5)) - 1]![0]!.toUpperCase()}${MONTHS[Number(ym.slice(5)) - 1]!.slice(1)} ${ym.slice(0, 4)}`;

/** A value the page gives: FR24 writes a dash ("-", or "—" since its redesign) for one it does not know. */
const known = (v: string | undefined): v is string => !!v && !/^[-–—]$/.test(v.trim());

/** A term of the redesigned page with its description, and the codes beside an airline's name. */
export interface Fr24Term {
  term: string;
  value: string;
  codes: string[];
}

/** The redesigned page's terms, named as the page before it named them. */
const TERMS: Record<string, string> = { aircraft: "AIRCRAFT", type: "TYPE CODE", airline: "AIRLINE", operator: "OPERATOR", "icao 24-bit address": "MODE S", msn: "SERIAL NUMBER (MSN)", "first flight": "FIRST FLIGHT" };

/** The redesigned page's terms as the old page's rows: an airline or operator with a "Code" row after it ("B6 / JBU"). */
export function termRows(terms: Fr24Term[]): [string, string][] {
  return terms.flatMap(({ term, value, codes }): [string, string][] => {
    const name = TERMS[term.trim().toLowerCase()];
    if (!name) return [];
    const withCodes = (name === "AIRLINE" || name === "OPERATOR") && codes.length;
    return [[name, value], ...(withCodes ? [["Code", codes.join(" / ")] as [string, string]] : [])];
  });
}

/** The first flight the redesigned page gives: "Sep 2024" → "2024-09", "1975" → "1975". */
export function firstFlightOf(v: string | null): string | null {
  const month = v ? /^([A-Za-z]{3})[a-z]*\s+(\d{4})$/.exec(v.trim()) : null;
  const i = month ? MONTHS.indexOf(month[1]!.toLowerCase()) : -1;
  if (month && i >= 0) return `${month[2]}-${String(i + 1).padStart(2, "0")}`;
  return v && /^\d{4}$/.test(v.trim()) ? v.trim() : null;
}

/** "Oct 2009" → "2009-10". */
export function monthOf(label: string): string | null {
  const m = /\(([A-Za-z]{3})[a-z]*\s+(\d{4})\)/.exec(label);
  const i = m ? MONTHS.indexOf(m[1]!.toLowerCase()) : -1;
  return m && i >= 0 ? `${m[2]}-${String(i + 1).padStart(2, "0")}` : null;
}

export function fr24Facts(registration: string, page: Fr24Page, ref: RefIndex, url: string): AirframeFacts | null {
  const get = (re: RegExp) => page.rows.find(([k, v]) => re.test(k) && known(v))?.[1] ?? null;
  const msn = get(/^SERIAL NUMBER/i);
  if (!msn) return null;
  const model = get(/^AIRCRAFT$/i);
  const code = get(/^TYPE CODE$/i);
  const typeCode = code && ref.type(code) ? code.toUpperCase() : null;
  const ageLabel = page.rows.find(([k]) => /^AGE\b/i.test(k))?.[0] ?? "";
  // A month ("2009-10"), or since the redesign a year alone ("1975").
  const month = monthOf(ageLabel) ?? firstFlightOf(get(/^FIRST FLIGHT$/i));
  const year = month ? Number(month.slice(0, 4)) : 0;
  return {
    provider: "fr24",
    url,
    fetchedAt: page.fetchedAt,
    registration,
    manufacturer: ref.manufacturerOf(typeCode) ?? (model ? canonicalMaker(model, ref) : null),
    msn,
    lineNumber: null,
    typeText: model,
    typeCode,
    firstFlightDate: null,
    deliveryDate: null,
    status: null,
    // A year's slack: a new aircraft flies (and is seen) months before the month FR24 dates it from, while a
    // reused registration is usually years apart.
    notBefore: month ? (month.length === 7 ? `${year - 1}${month.slice(4)}-01` : `${year - 1}-01-01`) : null,
    notBeforeLabel: month ? `is dated from ${month.length === 7 ? monthName(month) : month} by Flightradar24, more than a year after` : null,
    registrations: [],
    icaoHex: /^[0-9a-f]{6}$/i.test(get(/^MODE[ -]?S/i) ?? "") ? get(/^MODE[ -]?S/i)!.toLowerCase() : null,
  };
}

/** "BA / BAW" → "BAW": the ICAO code where the page gives one. */
function codeOf(v: string | null, ref: RefIndex): string | null {
  if (!v) return null;
  const codes = v.split("/").map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z0-9]{2,3}$/.test(c));
  const icao = codes.find((c) => c.length === 3 && ref.operatorByCode(c)?.icao === c);
  if (icao) return icao;
  const iata = codes.find((c) => c.length === 2 && ref.operatorByCode(c));
  return iata ? (ref.operatorByCode(iata)!.icao ?? iata) : null;
}

/**
 * What the page says for a spotting session. The airline is the brand the aircraft flies for (its colours);
 * the operator holding the certificate, when different, goes in the note.
 */
export function fr24Evidence(registration: string, page: Fr24Page, ref: RefIndex, url: string): Evidence | null {
  const get = (re: RegExp) => page.rows.find(([k, v]) => re.test(k) && known(v))?.[1] ?? null;
  const code = get(/^TYPE CODE$/i);
  const typeCode = code && ref.type(code) ? code.toUpperCase() : null;
  const model = get(/^AIRCRAFT$/i);
  // The first "Code" row belongs to the airline, the second to the operator.
  const codes = page.rows.filter(([k]) => /^Code$/i.test(k)).map(([, v]) => v);
  const airline = get(/^AIRLINE$/i);
  const operator = get(/^OPERATOR$/i);
  const airlineCode = codeOf(codes[0] ?? null, ref);
  if (!typeCode && !model && !airlineCode) return null;
  const facts = fr24Facts(registration, page, ref, url);
  return {
    source: "fr24",
    typeCode,
    model: modelFromSource(model, typeCode, ref),
    operator: airlineCode,
    operatorName: airline,
    asOf: page.fetchedAt.slice(0, 10),
    note: operator && airline && operator !== airline ? (codes[1] ? t("cliWrite.providers.fr24.operatedByCode", { operator, code: codes[1] }) : t("cliWrite.providers.fr24.operatedBy", { operator })) : null,
    facts,
    url,
  };
}

/**
 * The page's details: its labelled rows (the page before its redesign), and its terms with their descriptions (since),
 * an airline's codes each before a hidden line naming it ("Airline IATA code").
 */
const READ_DETAILS = `JSON.stringify({
  title: document.title,
  rows: [...document.querySelectorAll("label")].map((l) => [l.textContent.trim(), (l.nextElementSibling?.textContent ?? "").trim()]).filter(([k]) => k),
  terms: [...document.querySelectorAll("dt")].flatMap((dt) => {
    const dd = dt.nextElementSibling;
    if (!dd || dd.tagName !== "DD") return [];
    const codes = [...dd.querySelectorAll("[hidden]")].map((h) => (h.previousElementSibling?.textContent ?? "").trim()).filter(Boolean);
    const name = (dd.querySelector("a") ?? [...dd.childNodes].find((n) => n.textContent.trim()))?.textContent.trim() ?? "";
    return [{ term: dt.textContent.trim(), value: codes.length ? name : dd.textContent.trim(), codes }];
  })
})`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const fr24Url = (registration: string) => `https://www.flightradar24.com/data/aircraft/${encodeURIComponent(registration.toLowerCase())}`;

/**
 * Whether a page is worth keeping: one with the serial number. FR24 shows it only when the signed-in plan includes
 * it, so a page without one may be a plan's view, not FR24's whole answer, and is read again next time.
 */
export const hasSerial = (page: Pick<Fr24Page, "rows">) => page.rows.some(([k, v]) => /^SERIAL NUMBER/i.test(k) && known(v));

/**
 * Reads aircraft pages one at a time through the user's Chrome, with a pause between pages and a cache. Only a page
 * with the serial number is kept: one without it is read again, and one kept before is dropped (`--offline` still
 * uses it, having nothing else).
 */
export function fr24Pages(opts: Fr24Options) {
  let tab: ChromeTab | null = null;
  let last = 0;
  const cachePath = (reg: string) => join(opts.cacheDir, "fr24", registrationMatchForm(reg) + ".json");
  const read = async (reg: string, url: string): Promise<Fr24Page | { blocked: string }> => {
    const p = cachePath(reg);
    if (existsSync(p)) {
      const c = JSON.parse(readFileSync(p, "utf8")) as Fr24Page;
      if (opts.offline || (!opts.refresh && hasSerial(c) && Date.now() - Date.parse(c.fetchedAt) < opts.maxAgeDays * 86_400_000)) return c;
    }
    if (opts.offline) return { blocked: t("cliWrite.providers.fr24.offline") };
    if (!tab) tab = await ChromeTab.open(opts.port);
    if (!tab) return { blocked: t("cliWrite.providers.fr24.noChrome", { port: opts.port }) };
    const wait = last + opts.delayMs - Date.now();
    if (wait > 0) await sleep(wait);
    await tab.goto(url);
    last = Date.now();
    const details = JSON.parse(await tab.evaluate<string>(READ_DETAILS)) as Omit<Fr24Page, "fetchedAt"> & { terms?: Fr24Term[] };
    const page = { title: details.title, rows: [...details.rows, ...termRows(details.terms ?? [])] };
    if (/just a moment|attention required|captcha/i.test(page.title)) return { blocked: t("cliWrite.providers.fr24.botCheck") };
    const out: Fr24Page = { ...page, fetchedAt: new Date().toISOString() };
    if (hasSerial(out)) {
      mkdirSync(join(opts.cacheDir, "fr24"), { recursive: true });
      writeFileSync(p, JSON.stringify(out));
    } else rmSync(p, { force: true });
    return out;
  };
  return {
    read,
    async close() {
      await tab?.close();
      tab = null;
    },
  };
}

export function fr24Provider(ref: RefIndex, opts: Fr24Options): Provider {
  const pages = fr24Pages(opts);
  let stopped: string | null = null;
  return {
    id: "fr24",
    name: "Flightradar24",
    prefer: [],
    gives: ["msn"],
    async lookup(registration): Promise<ProviderResult> {
      if (stopped) return { kind: "blocked", reason: stopped };
      const url = fr24Url(registration);
      const page = await pages.read(registration, url);
      if ("blocked" in page) {
        stopped = page.blocked;
        return { kind: "blocked", reason: page.blocked };
      }
      const facts = fr24Facts(registration, page, ref, url);
      return facts ? { kind: "found", candidates: [facts] } : { kind: "none" };
    },
    close: pages.close,
  };
}
