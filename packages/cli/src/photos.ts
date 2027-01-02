// `touchdown photos DIR…` (docs/25, "touchdown photos DIR"): the user's exported photos, each read by the agent for
// its registration and matched to that day's record, uploaded to the storage's photos/ directory with two copies, and
// left in the inbox as one photos file for the review on the Import page. Nothing reaches the log until then.

import { series, t } from "@touchdown/i18n/cli";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import sharp from "sharp";
import {
  chooseValues,
  copyStore,
  flightsNear,
  isInside,
  matchOnBoard,
  photoCandidatesAt,
  PHOTO_KINDS,
  readingKind,
  readPhotoKind,
  type PhotoKind,
  matchAircraft,
  matchReading,
  photoFileNames,
  photoLeftOut,
  matchKey,
  proposalKey,
  registrationMatchForm,
  type NewSighting,
  PHOTO_SIZES,
  photoAirport,
  photoCandidates,
  photoDay,
  photoFileName,
  photoName,
  PHOTOS_SCHEMA,
  PHOTOS_VERSION,
  photoTakenAt,
  photoTimeAtPlace,
  READ_HOW,
  readPhotoFacts,
  readPhotosFile,
  RefIndex,
  refOverridesOf,
  saveSighting,
  type AlsoOnPhoto,
  type InboxPhoto,
  type OtherAircraft,
  type PhotoCandidate,
  type PhotoReading,
  type PhotoPicture,
  type PhotosFile,
  type Store,
} from "@touchdown/core";
import { StorageFull } from "@touchdown/storage";
import { findAgent, runAgentOnPhotos, type Agent, type AgentImage } from "./agents.ts";
import { lookupAirframes } from "./airframes.ts";
import { registrationLookups } from "./lookups.ts";
import { CACHE_DAYS, DEFAULT_CACHE, DEFAULT_CHROME_PORT, DEFAULT_FR24_DELAY_S, providers as factProviders } from "./providers/index.ts";
import { freeName, inboxPlace, loadLog, stamp, type InboxPlace } from "./log.ts";
import { privatePath, ROOT, shownPath, userPath } from "./paths.ts";
import { agentForRun, AGENT_NAME, savedSendPhotos, savedStorage, saveSendPhotos, type AgentChoice } from "./settings.ts";
import { refTables } from "./reftables.ts";
import { chosenStorage, type OpenedStorage } from "./storage.ts";
import { findRecord } from "./change.ts";
import { plain } from "./read.ts";
import { recordTitle } from "@touchdown/core/view";
import { bold, dim, green, red, tc, yellow } from "./term.ts";
import { askPictures, pictureChoices, picturesNamed, type NewPicture } from "./pictureChoice.ts";

export const photosHelp = () => t("cli.help.photos");

const PROMPT_FILE = join(ROOT, "prompts/photos.md");
/** What the agent has read, by photo, so a run that stopped does not send a photo again. */
const READINGS_FILE = privatePath("cache/photo-readings.json");
/**
 * The readings' version: a reading made with an earlier prompt is read again. 2: whether a photo shows the whole
 * aircraft. 3: the other aircraft whose whole body is on it. 4: what each photo shows (docs/25, "Kinds of photo").
 */
const READING = "4";
const readingKey = (checker: string, name: string) => `${READING}:${checker}:${name}`;
/** A reading as kept: with the day whose records the agent was shown, none in a reading kept before the day was. */
type KeptReading = PhotoReading & { day?: string | null };
/**
 * The reading kept for a photo. One made before kinds stands where it says the kind: a photo of no aircraft, or at
 * version 3 one of the aircraft seen whole, of the outside. One of a part, left out then, is read again for its kind.
 */
const keptOf = (readings: Record<string, KeptReading>, checker: string, name: string): KeptReading | undefined => {
  const now = readings[readingKey(checker, name)];
  if (now) return now;
  const three = readings[`3:${checker}:${name}`];
  if (three && (!three.aircraft || three.view === "whole")) return three.aircraft ? { ...three, kind: "outside" } : three;
  const two = readings[`2:${checker}:${name}`];
  return two && !two.aircraft ? two : undefined;
};
/** Whether the agent read the photo before, with any prompt: read again now, it is said so. */
const readBefore = (readings: Record<string, KeptReading>, checker: string, name: string) => ["2", "3", READING].some((v) => readings[`${v}:${checker}:${name}`]);
/**
 * What the agent read of a photo, while it holds. One made with the records of another day than the photo's day at its
 * place (a camera on another time zone, found since) is read again, a photo left out aside: no record decides that.
 */
function readingOf(readings: Record<string, KeptReading>, checker: string, f: Found): PhotoReading | undefined {
  const kept = keptOf(readings, checker, f.name);
  if (!kept) return undefined;
  const { day, ...reading } = kept;
  // A reading kept without its day was made with the camera's.
  return photoLeftOut(reading) || (day === undefined ? f.cameraDay : day) === photoDay(f.takenAt) ? reading : undefined;
}
/** The long edge of the copy the agent sees; larger images are made smaller by the agents themselves. */
const AGENT_EDGE = 1568;
/** Photos taken this close together are one burst, most often of one aircraft, and go in one call. */
const BURST_MS = 30_000;
const PER_CALL = 8;
const CALLS_AT_ONCE = 3;
const UPLOADS_AT_ONCE = 4;
const TIMEOUT_MS = 240_000;

interface Options {
  /** Directories and JPEG files. */
  dirs: string[];
  /**
   * The records every photo goes with (`--to`, as Add photos on a sighting's page): no agent reads them. The first is
   * each photo's subject, the others the other aircraft on it.
   */
  to: string[];
  /** `--choose PHOTO=REG[,REG…]`, given again for more photos: the aircraft on a photo as the user knows them. */
  choose: Chosen[];
  /** `--at AIRPORT`: where the photos were taken, as the user says, in place of where the day's flights put them. */
  at: string | null;
  checker?: AgentChoice;
  dryRun: boolean;
  yes: boolean;
  model?: string;
  /** `--picture PHOTO`, given again for more: made its aircraft's photo (docs/25, "The aircraft's photo"). */
  pictures: string[];
  /** `--fr24`: a new sighting's lookups read Flightradar24 too, through the Chrome on `chromePort`. */
  fr24: boolean;
  chromePort: number;
  /** `--kind KIND`: what every photo shows, as the user says, in place of what the agent sees (docs/25, "Kinds of photo"). */
  kind: PhotoKind | null;
}

function options(args: string[]): Options {
  const o: Options = { dirs: [], to: [], choose: [], at: null, dryRun: false, yes: false, pictures: [], fr24: false, chromePort: DEFAULT_CHROME_PORT, kind: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--help" || a === "-h") {
      console.log(photosHelp());
      process.exit(0);
    } else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--yes") o.yes = true;
    else if (a === "--agent") {
      const v = args[++i];
      if (v !== "claude" && v !== "codex" && v !== "none") fail(t("cliWrite.photos.agentFlag"));
      o.checker = v;
    } else if (a === "--model") o.model = args[++i];
    else if (a === "--fr24") o.fr24 = true;
    else if (a === "--chrome-port") o.chromePort = Number(args[++i]) || DEFAULT_CHROME_PORT;
    else if (a === "--to") {
      const v = args[++i];
      if (!v || v.startsWith("-")) fail(t("cliWrite.photos.toFlag"));
      o.to.push(v);
    } else if (a === "--at") {
      const v = args[++i];
      if (!v || v.startsWith("-")) fail(t("cliWrite.photos.atFlag"));
      o.at = v;
    } else if (a === "--choose") {
      const c = parseChoose(args[++i] ?? "");
      if (!c) fail(t("cliWrite.photos.chooseFlag"));
      o.choose.push(c);
    } else if (a === "--kind") {
      const v = readPhotoKind(args[++i]);
      if (!v) fail(t("cliWrite.photos.kindFlag", { kinds: PHOTO_KINDS.join(", ") }));
      o.kind = v;
    } else if (a === "--picture") {
      const v = args[++i];
      if (!v || v.startsWith("-")) fail(t("cliWrite.pictures.flag"));
      o.pictures.push(v);
    }
    else if (a.startsWith("-")) fail(t("cliWrite.photos.unknownOption", { option: a }));
    else o.dirs.push(userPath(a));
  }
  if (!o.dirs.length) fail(photosHelp());
  if (o.choose.length && o.to.length) fail(t("cliWrite.photos.chooseWithTo", { option: "--choose" }));
  if (o.at && o.to.length) fail(t("cliWrite.photos.chooseWithTo", { option: "--at" }));
  return o;
}

/** A photo and the registrations of the aircraft on it, as `--choose` gives them: the first its subject's. */
export interface Chosen {
  photo: string;
  registrations: string[];
}

const REGISTRATION_RE = /^[A-Z0-9][A-Z0-9-]{1,19}$/;

/** `DSC0001.jpg=N123AB,N456CD`: the photo's file name and its aircraft's registrations, each once; null if it is not that. */
export function parseChoose(v: string): Chosen | null {
  const at = v.lastIndexOf("=");
  const photo = v.slice(0, at).trim();
  const registrations: string[] = [];
  for (const r of v.slice(at + 1).split(",").map((x) => x.trim().toUpperCase())) {
    if (!REGISTRATION_RE.test(r)) return null;
    if (!registrations.some((x) => registrationMatchForm(x) === registrationMatchForm(r))) registrations.push(r);
  }
  return at > 0 && photo && registrations.length && registrations.length <= MAX_OTHERS + 1 ? { photo, registrations } : null;
}

/** The reading of a photo whose aircraft the user gave: each registration read in full and sure. */
export function givenReading(registrations: string[]): PhotoReading {
  const read = (registration: string) => ({ registration, how: "read" as const, sure: true, airline: null, type: null });
  return { aircraft: true, kind: "outside", ...read(registrations[0]!), note: null, others: registrations.slice(1).map(read), given: true };
}

/** Whether a photo is the one named: its file name, with or without its directory and extension, or its name in the storage. */
const isNamed = (f: Pick<Found, "source" | "name">, name: string) => {
  const stem = (s: string) => s.toLowerCase().replace(/\.jpe?g$/, "");
  return stem(basename(name)) === stem(f.source) || name.toLowerCase() === f.name;
};

function fail(message: string): never {
  console.error(red(message));
  process.exit(2);
}

/** A photo found in a directory, before it is read by the agent. */
interface Found {
  path: string;
  source: string;
  name: string;
  bytes: number;
  takenAt: string | null;
  /** The day by the camera's clock and zone, before the photo is given its time at its place. */
  cameraDay: string | null;
  hasLocation: boolean;
}

export async function photosCommand(args: string[]): Promise<void> {
  const o = options(args);
  const ref = new RefIndex(refTables());

  // ---------- the storage and the log ----------

  if (!savedStorage()) fail(t("cliWrite.photos.noStorage"));
  let storage: OpenedStorage;
  try {
    storage = (await chosenStorage())!;
  } catch (e) {
    fail(t("cliWrite.photos.storageFailed", { error: (e as Error).message }));
  }
  const loaded = await loadLog(ref, { storage });
  const log = loaded.store;
  if (!log) fail(t("cliWrite.photos.noLog"));
  // Where the photos were taken: the airport given with --at, else where the day's flights put the user (core photoAirport).
  ref.setUserOverrides(refOverridesOf(log));
  const at = o.at ? ref.airportByCode(o.at.trim().toUpperCase()) : null;
  if (o.at && !at) fail(t("cliWrite.photos.atUnknown", { code: o.at }));
  const whereTaken = (takenAt: string | null) => at?.id ?? photoAirport(log, takenAt);
  for (const p of loaded.problems) console.log(yellow(p));

  // ---------- the files ----------

  const found: Found[] = [];
  for (const dir of o.dirs) {
    const isFile = existsSync(dir) && statSync(dir).isFile() && /\.jpe?g$/i.test(dir);
    if (!isFile && (!existsSync(dir) || !statSync(dir).isDirectory())) fail(t("cliWrite.photos.notDirectory", { dir: shownPath(dir) }));
    const paths = isFile ? [dir] : readdirSync(dir).filter((f) => /\.jpe?g$/i.test(f) && !f.startsWith(".")).sort().map((f) => join(dir, f));
    for (const path of paths) {
      const f = basename(path);
      const data = new Uint8Array(readFileSync(path));
      const facts = readPhotoFacts(data);
      const takenAt = photoTakenAt(facts);
      found.push({ path, source: f, name: await photoName(data), bytes: data.length, takenAt, cameraDay: photoDay(takenAt), hasLocation: facts.hasLocation });
    }
  }
  if (!found.length) fail(t("cliWrite.photos.none"));

  // Known already: the same export (its name), or the same file under the same name taken at the same instant (its
  // time may be given at its place, below).
  const have = log.all("photos");
  const known = new Set(have.map((p) => p.file));
  const sourceKey = (source: string | null, takenAt: string | null) => `${source ?? ""}|${takenAt ? Date.parse(takenAt) : ""}`;
  const knownSource = new Set(have.map((p) => sourceKey(p.source, p.takenAt)));
  const seen = new Set<string>();
  const fresh = found.filter((f) => {
    if (known.has(f.name) || knownSource.has(sourceKey(f.source, f.takenAt)) || seen.has(f.name)) return false;
    seen.add(f.name);
    return true;
  });
  console.log(t("cliWrite.photos.found", { count: found.length, dirs: o.dirs.map(shownPath).join(", ") }));
  if (found.length > fresh.length) console.log(dim(t("cliWrite.photos.known", { count: found.length - fresh.length })));
  if (!fresh.length) return;
  const located = fresh.filter((f) => f.hasLocation).length;
  if (located) console.log(yellow(t("cliWrite.photos.located", { count: located })));
  const undated = fresh.filter((f) => !f.takenAt).length;
  if (undated) console.log(yellow(t("cliWrite.photos.undated", { count: undated })));

  // Photos whose aircraft the user gave (--choose): their registrations stand for the agent's reading, and the agent
  // is not sent them.
  const given = new Map<string, PhotoReading>();
  for (const c of o.choose) {
    const f = found.find((x) => isNamed(x, c.photo));
    if (!f) fail(t("cliWrite.photos.chooseNotHere", { photo: c.photo }));
    given.set(f.name, givenReading(c.registrations));
  }
  const givenCount = fresh.filter((f) => given.has(f.name)).length;
  if (givenCount) console.log(t("cliWrite.photos.given", { count: givenCount }));

  // Photos given their records need no agent: every one goes with them, matched with no doubt, the first record its
  // subject's and the others those of the other aircraft on it.
  const targets: { table: "flights" | "sightings"; id: string }[] = [];
  for (const given of o.to) {
    const f = findRecord({ store: log, ref }, given);
    if (!("row" in f)) fail([f.error, ...f.candidates.map((c) => `  ${c.id}  ${c.label}`)].join("\n"));
    if (!targets.some((m) => m.table === f.row.table && m.id === f.row.id)) targets.push(f.row);
  }
  const target = targets[0] ?? null;
  if (target) console.log(t("cliWrite.photos.toRecord", { count: fresh.length, record: series(targets.map((m) => plain(recordTitle(log, ref, m.table, m.id, "iata")))) }));
  const alsoGiven: AlsoOnPhoto[] = targets.slice(1).map((m) => ({ registration: (m.table === "flights" ? log.get("flights", m.id) : log.get("sightings", m.id))?.registration ?? null, match: m, sure: true, proposal: null }));

  // A camera on another time zone (daylight saving time not set, home time after a flight) dates its photos by that
  // zone, a day off at times: each photo's time at the place of its record, the one given or one of a day near the
  // camera's, and again once it is matched (core photoTimeAtPlace).
  const retimed = new Set<string>();
  const atPlace = (f: Found, owner: InboxPhoto["match"]) => {
    const at = photoTimeAtPlace(log, ref, f.takenAt, owner);
    if (at !== f.takenAt) [f.takenAt] = [at, retimed.add(f.name)];
  };
  for (const f of fresh) atPlace(f, target);

  const days = [...new Set(fresh.map((f) => photoDay(f.takenAt)).filter((d): d is string => !!d))].sort();
  for (const day of days) {
    const n = fresh.filter((f) => photoDay(f.takenAt) === day).length;
    const records = photoCandidates(log, day).length;
    console.log(dim(`  ${t("cliWrite.photos.day", { day, count: n, records })}`));
  }

  // ---------- the agent ----------

  const choice = o.dryRun || target || givenCount === fresh.length ? "none" : await agentForRun(o.checker);
  if (typeof choice === "object") fail(choice.error);
  let agent: Agent | null = null;
  if (choice !== "none" && (await mayRead(choice))) {
    const a = findAgent(choice);
    if ("error" in a) console.log(yellow(t("cliWrite.photos.noAgent", { error: a.error })));
    else if (!a.images) console.log(yellow(t("cliWrite.agents.noImages", { agent: a.name, version: a.version })));
    else agent = a;
  }

  const readings = loadReadings();
  const toRead = agent ? fresh.filter((f) => !given.has(f.name) && !readingOf(readings, agent!.checker, f)) : [];
  const batches = batchesOf(toRead);
  if (agent && batches.length) {
    console.log(t("cliWrite.photos.calls", { count: toRead.length, calls: batches.length, agent: agent.name }));
    const reread = toRead.filter((f) => readBefore(readings, agent!.checker, f.name)).length;
    if (reread) console.log(dim(`  ${t("cliWrite.photos.readAgain", { count: reread })}`));
    if (!o.yes && !(await confirm(t("cliWrite.photos.goAhead")))) return;
  }
  if (o.dryRun) {
    console.log(dim(t("cliWrite.photos.dryRun")));
    return;
  }

  if (agent && batches.length) {
    const prompt = readFileSync(PROMPT_FILE, "utf8");
    let done = 0;
    let failed = 0;
    await inTurns(batches, CALLS_AT_ONCE, async (batch) => {
      try {
        const answers = await readBatch(agent!, prompt, batch, log, ref, whereTaken, o.model, o.kind);
        for (const f of batch) {
          const r = answers.get(f.name);
          if (r) readings[readingKey(agent!.checker, f.name)] = { ...r, day: photoDay(f.takenAt) };
        }
        saveReadings(readings);
      } catch (e) {
        failed += batch.length;
        console.log(yellow(`  ${t("cliWrite.photos.callFailed", { error: (e as Error).message })}`));
      }
      done += batch.length;
      process.stdout.write(dim(`\r  ${t("cliWrite.photos.reading", { done, count: toRead.length })}   `));
    });
    process.stdout.write("\n");
    if (failed) console.log(yellow(t("cliWrite.photos.unread", { count: failed })));
  }

  // ---------- matching ----------

  const placed: { f: Found; kind: PhotoKind; reading: PhotoReading | null; match: InboxPhoto["match"]; sure: boolean; proposal: NewSighting | null; also: AlsoOnPhoto[] }[] = [];
  const noAircraft: Found[] = [];
  for (const f of fresh) {
    if (target) {
      placed.push({ f, kind: o.kind ?? "outside", reading: null, match: target, sure: true, proposal: null, also: alsoGiven });
      continue;
    }
    const reading = given.get(f.name) ?? (agent ? (readingOf(readings, agent.checker, f) ?? null) : null);
    // No aircraft: not a photo for the log, unless the user said what it shows.
    if (!o.kind && photoLeftOut(reading)) {
      noAircraft.push(f);
      continue;
    }
    const kind = o.kind ?? readingKind(reading);
    const day = photoDay(f.takenAt);
    const candidates = day ? photoCandidates(log, day) : [];
    // Taken on board (a cockpit, a cabin, a window view): the flight the user was on then (core matchOnBoard). With no
    // flight near its time, a cockpit seen at a museum, as a photo of the outside is matched.
    const onBoard = isInside(kind) ? matchOnBoard(reading, flightsNear(log, f.takenAt), ref) : null;
    const { match, sure } = onBoard?.match ? onBoard : matchReading(reading, candidates);
    if (match) atPlace(f, match);
    // The other aircraft whose whole body is on it, each matched as the subject is; one the subject's record has already is left out.
    const also: AlsoOnPhoto[] = [];
    for (const o of reading?.others ?? []) {
      const m = matchAircraft(o, candidates);
      const same = (x: InboxPhoto["match"]) => !!x && !!m.match && x.table === m.match.table && x.id === m.match.id;
      if (same(match) || also.some((a) => same(a.match))) continue;
      if (!m.match && o.registration && also.some((a) => a.registration && registrationMatchForm(a.registration) === registrationMatchForm(o.registration!))) continue;
      also.push({ registration: o.how === "none" ? null : o.registration, match: m.match, sure: m.sure, proposal: null });
    }
    placed.push({ f, kind, reading, match, sure, proposal: null, also: onBoard?.match ? [] : also });
  }
  if (retimed.size) console.log(yellow(t("cliWrite.photos.retimed", { count: retimed.size })));
  // Files an earlier run uploaded for photos now left out go: no row names them.
  const there = new Set((await storage.backend.listFiles("photos")).map((f) => f.name));
  const inLog = new Set(log.all("photos").map((p) => p.file));
  for (const f of noAircraft) {
    if (inLog.has(f.name)) continue;
    for (const n of photoFileNames(f.name)) if (there.has(n)) await again(() => storage.backend.removeFile("photos", n)).catch(() => undefined);
  }
  const place = inboxPlace(storage);
  if (!placed.length) {
    console.log(t("cliWrite.photos.nothingToAdd", { count: noAircraft.length }));
    await takeOutOfEarlier(place, noAircraft.map((f) => f.name), null);
    return;
  }

  // A registration read in full that no record of that day has: a new sighting is offered for it in the review,
  // filled from the lookups as `touchdown spot` fills one (the log, OpenSky's snapshot, adsbdb, Flightradar24 with
  // --fr24), with its aircraft's serial number and transponder address as `touchdown airframes` finds them, so the one
  // review imports them all.
  const unknown = placed.filter((p) => !p.match && p.reading?.registration && p.reading.how === "read" && photoDay(p.f.takenAt));
  const unknownOthers = placed.flatMap((p) => {
    const day = photoDay(p.f.takenAt);
    const read = new Set((p.reading?.others ?? []).filter((o) => o.how === "read" && o.registration).map((o) => registrationMatchForm(o.registration!)));
    return day ? p.also.filter((a) => !a.match && a.registration && read.has(registrationMatchForm(a.registration))).map((a) => ({ a, takenAt: p.f.takenAt })) : [];
  });
  if (unknown.length || unknownOthers.length) {
    const say = (l: string) => console.log(dim(`  ${l}`));
    const lookups = registrationLookups(ref, log, { adsbdb: true, fr24: o.fr24, chromePort: o.chromePort, offline: false }, { progress: say, problem: () => undefined });
    const sources = factProviders(ref, say, o.fr24 ? { port: o.chromePort, delayMs: DEFAULT_FR24_DELAY_S * 1000, cacheDir: DEFAULT_CACHE, maxAgeDays: CACHE_DAYS, refresh: false, offline: false } : null);
    // The facts are looked up on a copy of the log holding the new sightings, as for the log's own aircraft.
    const work = copyStore(log);
    const made = new Map<string, NewSighting>();
    // At the airport the user was at when the photo was taken (core photoAirport), for the first photo of it that day.
    const propose = async (registration: string, takenAt: string | null): Promise<NewSighting> => {
      const day = photoDay(takenAt)!;
      const k = `${registrationMatchForm(registration)}|${day}`;
      let n = made.get(k);
      if (!n) {
        const airport = airportCode(ref, whereTaken(takenAt));
        const typed = { registration, date: day, ...(airport ? { airport } : {}) };
        const evidence = await lookups.lookUp(typed.registration, day).catch(() => []);
        const v = chooseValues(typed, evidence, ref, day).values;
        // A model the lookups know without its type code: the code, when only one type has that model.
        const types = !v.typeCode && v.model ? ref.typesForModel(v.model) : [];
        n = { registration: v.registration ?? typed.registration, date: day, airport: v.airport ?? airport, operator: v.operator ?? null, typeCode: v.typeCode ?? (types.length === 1 ? types[0]! : null), model: v.model ?? null };
        saveSighting(work, ref, { seenOn: n.date, registrationRaw: n.registration, airportRaw: n.airport, operatorRaw: n.operator, typeCodeRaw: n.typeCode, modelRaw: n.model });
        const report = await lookupAirframes(work, ref, { providers: sources, only: [n.registration], log: say });
        if (report.stored.length) n.facts = report.stored.map((x) => x.facts);
        made.set(k, n);
      }
      return n;
    };
    try {
      for (const p of unknown) p.proposal = await propose(p.reading!.registration!, p.f.takenAt);
      for (const { a, takenAt } of unknownOthers) a.proposal = await propose(a.registration!, takenAt);
    } finally {
      await lookups.close();
      ref.setUserOverrides(refOverridesOf(log));
    }
    console.log(dim(t("cliWrite.photos.proposed", { count: made.size })));
  }

  // ---------- each aircraft's photo ----------

  // The photo each aircraft shows from now on (docs/25, "The aircraft's photo"): named with --picture, or asked at a
  // terminal before the uploads, and kept in the photos file for its review to make with the import.
  const proposals = new Map(placed.flatMap((p) => (p.proposal ? [[proposalKey(p.proposal), p.proposal] as const] : [])));
  // Only a photo of the outside is an aircraft's photo.
  const newPictures: NewPicture[] = placed.flatMap((p) => {
    const pick = p.kind !== "outside" ? null : p.match ? matchKey(p.match) : p.proposal ? proposalKey(p.proposal) : null;
    return pick ? [{ file: p.f.name, source: p.f.source, takenAt: p.f.takenAt, pick, look: async () => p.f.path }] : [];
  });
  let pictures: PhotoPicture[] = [];
  if (o.pictures.length) {
    const named = picturesNamed(o.pictures, newPictures, log, proposals);
    if ("error" in named) fail(named.error);
    pictures = named;
  } else if (!o.yes && !o.dryRun && process.stdin.isTTY && process.stdout.isTTY) {
    const choices = pictureChoices(log, newPictures, proposals, undefined, (n) => storage.backend.readFile("photos", n));
    if (choices.length && (await confirm(t("cliWrite.pictures.chooseNow", { count: choices.length }), false))) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        pictures = await askPictures(choices, rl);
      } finally {
        rl.close();
      }
    }
  }

  // ---------- the files, then the inbox file ----------

  // The copies add about a sixth to the exports; checked before any file goes up.
  const total = Math.round(placed.reduce((n, p) => n + p.f.bytes, 0) * 1.17);
  const free = await storage.files.freeSpace?.().catch(() => null);
  if (free != null && free < total) fail(t("cliWrite.photos.noSpace", { need: mb(total), free: mb(free) }));
  const sizes: (Awaited<ReturnType<typeof copies>> | null)[] = [];
  let sent = 0;
  const failed: string[] = [];
  await inTurns(
    placed.map((p, i) => ({ p, i })),
    UPLOADS_AT_ONCE,
    async ({ p, i }) => {
      try {
        const c = await copies(p.f);
        // A photo's files already in the storage are not sent again, except the small copy: written now, it tells
        // `photos unused` the photo is on its way to the log, until this run's photos file names it (core unused.ts).
        for (const [file, data] of c.files) if (!there.has(file) || file === photoFileName(p.f.name, "thumb")) await again(async () => storage.backend.writeFile("photos", file, await data()));
        sizes[i] = c;
      } catch (e) {
        // A full storage stops everything; anything else leaves this photo for the next run.
        if (e instanceof StorageFull) throw e;
        sizes[i] = null;
        failed.push(`${p.f.source} (${(e as Error).message})`);
      }
      sent++;
      process.stdout.write(dim(`\r  ${t("cliWrite.photos.uploading", { done: sent, count: placed.length, size: mb(total) })}   `));
    },
  );
  process.stdout.write("\n");
  if (failed.length) console.log(yellow(t("cliWrite.photos.notUploaded", { count: failed.length, files: failed.slice(0, 4).join(", ") })));
  const up = placed.flatMap((p, i) => (sizes[i] ? [{ ...p, c: sizes[i]! }] : []));
  if (!up.length) {
    await takeOutOfEarlier(place, noAircraft.map((f) => f.name), null);
    process.exit(1);
  }

  const file: PhotosFile = {
    schema: PHOTOS_SCHEMA,
    version: PHOTOS_VERSION,
    createdAt: new Date().toISOString(),
    checker: agent?.checker ?? null,
    photos: up.map((p) => ({ file: p.f.name, width: p.c.width, height: p.c.height, bytes: p.c.bytes, takenAt: p.f.takenAt, source: p.f.source, preview: p.c.preview, match: p.match, sure: p.sure, reading: p.reading, proposal: p.proposal, ...(p.also.length ? { also: p.also } : {}), kind: p.kind })),
  };
  // A picture among the photos that went up, or one in the log kept as it is.
  const upFiles = new Set(up.map((p) => p.f.name));
  const keptPictures = pictures.filter((c) => upFiles.has(c.file) || inLog.has(c.file));
  if (keptPictures.length) file.pictures = keptPictures;
  const name = await freeName(place, `photos-${stamp()}`);
  await writePhotosFile(place, name, file);

  const sure = up.filter((p) => p.sure && p.also.every((a) => a.sure)).length;
  console.log(green(t("cliWrite.photos.written", { count: up.length, name, place: place.name })));
  await takeOutOfEarlier(place, [...up.map((p) => p.f.name), ...noAircraft.map((f) => f.name)], name);
  console.log(`  ${tc("cliWrite.photos.summary", { sure, review: up.length - sure }, { bold })}`);
  if (keptPictures.length) console.log(dim(`  ${t("cliWrite.pictures.inFile", { count: keptPictures.length })}`));
  // The first few by name and how many more, so the line never reads as the whole list.
  if (noAircraft.length) console.log(dim(`  ${t("cliWrite.photos.leftOut", { count: noAircraft.length, files: noAircraft.slice(0, 6).map((f) => f.source).join(", "), more: Math.max(0, noAircraft.length - 6) })}`));
  console.log(dim(t("cliWrite.photos.next")));
}

/** Whether photos may go to the agent: asked the first time at a terminal, no by default. */
async function mayRead(choice: Exclude<AgentChoice, "none">): Promise<boolean> {
  const saved = savedSendPhotos();
  if (saved !== null) return saved;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(dim(t("cliWrite.photos.notAllowed", { agent: AGENT_NAME[choice] })));
    return false;
  }
  const yes = await confirm(t("cliWrite.photos.allow", { agent: AGENT_NAME[choice] }), false);
  saveSendPhotos(yes);
  console.log(dim(t(yes ? "cliWrite.agent.photosOn" : "cliWrite.agent.photosOff")));
  return yes;
}

async function confirm(question: string, byDefault = true): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return byDefault;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await rl.question(`${question} ${byDefault ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
    return a ? a.startsWith("y") : byDefault;
  } finally {
    rl.close();
  }
}

/** Bursts in order, packed into calls of a few photos; a long burst is split. */
export function batchesOf<T extends { takenAt: string | null }>(photos: T[]): T[][] {
  const sorted = [...photos].sort((a, b) => String(a.takenAt ?? "").localeCompare(String(b.takenAt ?? "")));
  const bursts: T[][] = [];
  for (const p of sorted) {
    const last = bursts.at(-1);
    const prev = last?.at(-1);
    const near = prev?.takenAt && p.takenAt && Date.parse(p.takenAt) - Date.parse(prev.takenAt) <= BURST_MS && photoDay(p.takenAt) === photoDay(prev.takenAt);
    if (last && near) last.push(p);
    else bursts.push([p]);
  }
  const calls: T[][] = [];
  for (const burst of bursts) {
    for (let i = 0; i < burst.length; i += PER_CALL) {
      const part = burst.slice(i, i + PER_CALL);
      const last = calls.at(-1);
      // Short bursts of one day share a call.
      if (last && last.length + part.length <= PER_CALL && photoDay(last[0]!.takenAt) === photoDay(part[0]!.takenAt)) last.push(...part);
      else calls.push(part);
    }
  }
  return calls;
}

const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    photos: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: { type: "integer" },
          aircraft: { type: "boolean" },
          kind: { type: ["string", "null"], enum: [...PHOTO_KINDS, null] },
          registration: { type: ["string", "null"] },
          how: { type: "string", enum: [...READ_HOW] },
          sure: { type: "boolean" },
          airline: { type: ["string", "null"] },
          type: { type: ["string", "null"] },
          box: { type: ["array", "null"], items: { type: "number" }, minItems: 4, maxItems: 4 },
          note: { type: "string" },
          others: {
            type: "array",
            items: {
              type: "object",
              properties: {
                registration: { type: ["string", "null"] },
                how: { type: "string", enum: [...READ_HOW] },
                sure: { type: "boolean" },
                airline: { type: ["string", "null"] },
                type: { type: ["string", "null"] },
              },
              required: ["registration", "how", "sure", "airline", "type"],
              additionalProperties: false,
            },
          },
        },
        required: ["n", "aircraft", "kind", "registration", "how", "sure", "airline", "type", "box", "note", "others"],
        additionalProperties: false,
      },
    },
  },
  required: ["photos"],
  additionalProperties: false,
} as const;

interface Answer {
  n: number;
  aircraft: boolean;
  kind: PhotoKind | null;
  registration: string | null;
  how: PhotoReading["how"];
  sure: boolean;
  airline: string | null;
  type: string | null;
  box: number[] | null;
  note: string;
  others: OtherAircraft[];
}

/**
 * One call: the records of the photos' day and the flights near their time as candidates, and each photo; a second for
 * close-ups of the aircraft not read. `kind`: what every photo shows, as the user said.
 */
async function readBatch(agent: Agent, prompt: string, batch: Found[], log: Store, ref: RefIndex, whereTaken: (takenAt: string | null) => string | null, model?: string, kind?: PhotoKind | null): Promise<Map<string, PhotoReading>> {
  const day = photoDay(batch[0]!.takenAt);
  const candidates: PhotoCandidate[] = [];
  for (const f of batch) for (const c of photoCandidatesAt(log, f.takenAt)) if (!candidates.some((x) => x.table === c.table && x.id === c.id)) candidates.push(c);
  const payload = (closeUp: boolean, photos: Found[]) =>
    JSON.stringify({
      day,
      airport: airportName(ref, whereTaken(batch[0]!.takenAt)),
      candidates: candidates.map((c) => describe(log, ref, c)),
      photos: photos.map((f) => ({ n: batch.indexOf(f) + 1, takenAt: f.takenAt })),
      ...(kind ? { kind } : {}),
      ...(closeUp ? { closeUp: true } : {}),
    });
  const ask = async (photos: Found[], images: AgentImage[], closeUp: boolean) => {
    const r = await runAgentOnPhotos(agent, prompt, payload(closeUp, photos), images, ANSWER_SCHEMA, { timeoutMs: TIMEOUT_MS, model });
    return checkAnswer(r.answer, photos.map((f) => batch.indexOf(f) + 1));
  };
  const first = await ask(batch, await Promise.all(batch.map(async (f, i) => ({ label: `Photo ${i + 1}`, jpeg: await agentCopy(f.path) }))), false);
  // An aircraft the agent found but could not read: a close-up of it, cut from the export, may show the registration.
  const again = batch.filter((f, i) => {
    const a = first.get(i + 1);
    return a?.aircraft && (a.kind ?? "outside") === "outside" && a.how === "none" && a.box && a.box[2]! < 0.7;
  });
  if (again.length) {
    try {
      const closeUps = await Promise.all(again.map(async (f) => ({ label: `Photo ${batch.indexOf(f) + 1}`, jpeg: await closeUp(f.path, first.get(batch.indexOf(f) + 1)!.box!) })));
      const second = await ask(again, closeUps, true);
      // The close-up shows the subject only: the other aircraft stay as the whole photo showed them.
      for (const [n, a] of second) if (a.how !== "none") first.set(n, { ...a, box: first.get(n)?.box ?? a.box, others: first.get(n)?.others ?? [] });
    } catch {
      // The first answers stand: the review places these photos.
    }
  }
  const out = new Map<string, PhotoReading>();
  batch.forEach((f, i) => {
    const a = first.get(i + 1);
    if (!a) return;
    const kind = a.aircraft ? (readPhotoKind(a.kind) ?? "outside") : null;
    out.set(f.name, { ...readingOfAircraft(a), aircraft: a.aircraft, kind, note: clean(a.note, 300), others: kind === "outside" ? a.others.slice(0, MAX_OTHERS).map(readingOfAircraft) : [] });
  });
  return out;
}

const MAX_OTHERS = 8;

/** One aircraft as the agent read it, made tidy: no registration where none was read, sure only of one read. */
const readingOfAircraft = (a: Pick<OtherAircraft, "registration" | "how" | "sure" | "airline" | "type">): OtherAircraft => {
  const registration = a.how === "none" ? null : clean(a.registration, 20);
  return { registration, how: registration ? a.how : "none", sure: a.sure && a.how !== "none" && !!registration, airline: clean(a.airline, 80), type: clean(a.type, 8) };
};

const clean = (s: string | null | undefined, max: number) => {
  const v = (s ?? "").trim().slice(0, max);
  return v || null;
};

/** The answer for the photos numbered `ns`; anything else in it is dropped. */
function checkAnswer(answer: unknown, ns: number[]): Map<number, Answer> {
  const out = new Map<number, Answer>();
  const list = (answer as { photos?: unknown } | null)?.photos;
  if (!Array.isArray(list)) throw new Error(t("cliWrite.photos.badAnswer"));
  for (const a of list as Answer[]) {
    if (!a || typeof a !== "object" || !ns.includes(a.n) || out.has(a.n)) continue;
    if (typeof a.aircraft !== "boolean" || typeof a.sure !== "boolean" || !(READ_HOW as readonly string[]).includes(a.how)) continue;
    const box = Array.isArray(a.box) && a.box.length === 4 && a.box.every((x) => typeof x === "number" && x >= 0 && x <= 1) ? a.box : null;
    const others = (Array.isArray(a.others) ? a.others : []).filter((o) => o && typeof o === "object" && typeof o.sure === "boolean" && (READ_HOW as readonly string[]).includes(o.how));
    out.set(a.n, { ...a, box, others });
  }
  return out;
}

/** A record as the agent sees it: its registration, airline and type ("D-AIKL", "Lufthansa", "A333"). */
function describe(log: Store, ref: RefIndex, c: PhotoCandidate) {
  const s = c.table === "sightings" ? log.get("sightings", c.id) : null;
  const f = c.table === "flights" ? log.get("flights", c.id) : null;
  const operatorId = s?.operatorId ?? f?.airlineId ?? null;
  return { registration: c.registration, airline: ref.operator(operatorId)?.name ?? null, type: s?.typeCode ?? f?.typeCode ?? null, flown: c.table === "flights" };
}

/** An airport's ICAO code, else its IATA, for a new sighting. */
const airportCode = (ref: RefIndex, id: string | null): string | null => {
  const ap = ref.airport(id);
  return ap ? (ap.icao ?? ap.iata ?? null) : null;
};

/** An airport's code and name, for the agent: "EGLL London Heathrow Airport". */
const airportName = (ref: RefIndex, id: string | null): string | null => {
  const ap = ref.airport(id);
  return ap ? [ap.icao ?? ap.iata, ap.name].filter(Boolean).join(" ") : null;
};

/** The copy the agent sees: the whole photo, upright, with no metadata. */
async function agentCopy(path: string): Promise<Uint8Array> {
  return new Uint8Array(await sharp(path).rotate().resize({ width: AGENT_EDGE, height: AGENT_EDGE, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer());
}

/** A close-up of the aircraft in `box` (fractions of the upright photo), with room around it. */
async function closeUp(path: string, box: number[]): Promise<Uint8Array> {
  const upright = await sharp(path).rotate().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = upright.info;
  const [x, y, bw, bh] = box as [number, number, number, number];
  const cx = (x + bw / 2) * w;
  const cy = (y + bh / 2) * h;
  const side = Math.max(bw * w, bh * h) * 1.25;
  const cw = Math.min(w, Math.max(side, AGENT_EDGE / 2));
  const ch = Math.min(h, Math.max(side * 0.75, AGENT_EDGE / 3));
  const left = Math.round(Math.min(Math.max(0, cx - cw / 2), w - cw));
  const top = Math.round(Math.min(Math.max(0, cy - ch / 2), h - ch));
  return new Uint8Array(await sharp(upright.data).extract({ left, top, width: Math.round(cw), height: Math.round(ch) }).resize({ width: AGENT_EDGE, height: AGENT_EDGE, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer());
}

/**
 * A photo's files: the export as it is (its metadata kept, as the user chose), and a 2,048 px and a 480 px copy,
 * upright and without metadata; with the size of the upright export and a tiny blurred preview.
 */
async function copies(f: Found) {
  const meta = await sharp(f.path).metadata();
  const turned = (meta.orientation ?? 1) >= 5;
  const width = (turned ? meta.height : meta.width) ?? 0;
  const height = (turned ? meta.width : meta.height) ?? 0;
  const smaller = (edge: number, quality: number) => async () =>
    new Uint8Array(await sharp(f.path).rotate().resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true }).jpeg({ quality, mozjpeg: true }).toBuffer());
  const display = await smaller(PHOTO_SIZES.display, 84)();
  const thumb = await smaller(PHOTO_SIZES.thumb, 80)();
  const tiny = await sharp(f.path).rotate().resize({ width: 24, height: 24, fit: "inside" }).jpeg({ quality: 50 }).toBuffer();
  const files: [string, () => Promise<Uint8Array>][] = [
    [photoFileName(f.name, "original"), async () => new Uint8Array(readFileSync(f.path))],
    [photoFileName(f.name, "display"), async () => display],
    [photoFileName(f.name, "thumb"), async () => thumb],
  ];
  return { width, height, bytes: f.bytes + display.length + thumb.length, preview: `data:image/jpeg;base64,${tiny.toString("base64")}`, files };
}

async function writePhotosFile(place: InboxPlace, name: string, file: PhotosFile): Promise<void> {
  const data = new TextEncoder().encode(JSON.stringify(file, null, 2) + "\n");
  await place.write(name, data);
  const back = await place.read(name);
  if (!back || back.length !== data.length) throw new Error(t("cliWrite.log.readBackDiffers", { name, place: place.name }));
  const r = readPhotosFile(JSON.parse(new TextDecoder().decode(back)));
  if ("error" in r) throw new Error(t("cliWrite.log.writtenUnreadable", { name, error: r.error }));
}

/**
 * The photos this run placed or left out are taken out of the earlier photos files in the inbox that hold them: this
 * run's file has them, matched to the log as it is now, or they are left out. A file left with none is removed. So each
 * photo waits in one file, and a review that leaves out or discards a photo never takes the files another one names.
 */
async function takeOutOfEarlier(place: InboxPlace, names: string[], written: string | null): Promise<void> {
  const mine = new Set(names);
  if (!mine.size) return;
  let count = 0;
  const files: string[] = [];
  const removed: string[] = [];
  for (const other of await place.list()) {
    if (other === written || !other.startsWith("photos-")) continue;
    let r: PhotosFile | { error: string };
    try {
      const data = await place.read(other);
      r = data ? readPhotosFile(JSON.parse(new TextDecoder().decode(data))) : { error: "gone" };
    } catch {
      continue;
    }
    if ("error" in r) continue;
    const rest = r.photos.filter((p) => !mine.has(p.file));
    if (rest.length === r.photos.length) continue;
    count += r.photos.length - rest.length;
    files.push(other);
    // A picture chosen among the photos moved out goes with them.
    const pictures = r.pictures?.filter((c) => !mine.has(c.file));
    if (rest.length) await writePhotosFile(place, other, { ...r, photos: rest, pictures: pictures?.length ? pictures : undefined });
    else {
      await place.remove(other);
      removed.push(other);
    }
  }
  if (count) console.log(yellow(`  ${t("cliWrite.photos.takenOut", { count, files: files.join(", "), fileCount: files.length })}`));
  if (removed.length) console.log(dim(`  ${t("cliWrite.photos.emptied", { files: removed.join(", "), fileCount: removed.length })}`));
}

function loadReadings(): Record<string, KeptReading> {
  try {
    return JSON.parse(readFileSync(READINGS_FILE, "utf8")) as Record<string, KeptReading>;
  } catch {
    return {};
  }
}

function saveReadings(r: Record<string, KeptReading>) {
  mkdirSync(privatePath("cache"), { recursive: true });
  writeFileSync(READINGS_FILE, JSON.stringify(r), { mode: 0o600 });
}

/** A request that failed on the way (a dropped connection) is tried again, three more times, waiting longer each time. */
async function again<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (e) {
      if (e instanceof StorageFull || attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, [2000, 5000, 15000][attempt]));
    }
  }
}

async function inTurns<T>(items: T[], atOnce: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(atOnce, items.length) }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}

const mb = (bytes: number) => t("cliWrite.photos.mb", { mb: Math.max(1, Math.round(bytes / 1e6)) });

// For tests: the name a file gets from where it is.
export const sourceName = (path: string) => basename(path);
