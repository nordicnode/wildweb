import { BIOMES, TRIBES } from "./constants";
import type { BiomeId, TribeId } from "./types";

// The Blight story around the Hearts (ADR-0280): the Heart history ledger and
// the season story chapters. `GET /blight/history` carries the data; this pure
// view-model turns it into plain-words lines, so the panel and tests agree.

export interface HeartLedgerTribe {
  tribe: TribeId | null;
  damage: number;
  strikers: number;
}

export interface HeartLedgerClan {
  clanName: string;
  damage: number;
}

export interface HeartLedgerHeart {
  id: number;
  week: number;
  cell: number;
  biome: BiomeId;
  maxHp: number;
  hp: number;
  placedAt: string | null;
  defeatedAt: string | null;
  cleared: boolean;
  /** Total damage dealt to this Heart by everyone. */
  damage: number;
  /** Damage by tribe, biggest first. */
  tribes: HeartLedgerTribe[];
  /** Damage by clan, biggest first. */
  clans: HeartLedgerClan[];
  /** The player's own part. */
  myDamage: number;
  myStrikes: number;
  /** Tribe of the striker who landed the breaking blow (null when unknown). */
  brokenByTribe: TribeId | null;
  /** True when the player's own strike broke it. */
  brokenByMe: boolean;
  /** Permanent region name once the land is named (null before). */
  region: string | null;
  /** The season story chapter this break became (null while it still beats). */
  chapter: number | null;
}

export interface HeartLedgerChapter {
  chapter: number;
  heartId: number;
  week: number;
  biome: BiomeId;
  region: string | null;
  clanName: string | null;
  brokenByTribe: TribeId | null;
  defeatedAt: string | null;
}

export interface HeartLedger {
  /** The current Blight week. */
  week: number;
  /** First week of the current 4-week season. */
  seasonStartWeek: number;
  /** Every Heart broken this season, in chapter order. */
  chapters: HeartLedgerChapter[];
  /** This and the last seven weeks' Hearts, newest first. */
  hearts: HeartLedgerHeart[];
}

export const HEART_LEDGER_EMPTY =
  "No Blight Hearts have been recorded yet. Strike a Heart from the Blight tab and it will be remembered here.";

export const HEART_LEDGER_NO_CHAPTERS =
  "No chapter is written yet this season. Every Blight Heart the tribes break adds one.";

export interface HeartLedgerRow {
  id: number;
  title: string;
  /** Where the Heart stands: beating with its HP, broken, or cleared. */
  state: string;
  /** Damage by tribe in plain words, biggest first. */
  tribesLine: string | null;
  /** The top clan's share. */
  clansLine: string | null;
  /** The player's own part. */
  mine: string | null;
  /** Who landed the breaking blow. */
  brokenLine: string | null;
  /** The naming ceremony's gift. */
  regionLine: string | null;
  /** The season story chapter of this break. */
  chapterLine: string | null;
  broken: boolean;
}

export interface HeartLedgerModel {
  /** One line for the whole ledger: the season and its chapter count. */
  seasonLine: string;
  rows: HeartLedgerRow[];
  /** The season story, one line per chapter. */
  chapters: string[];
  /** Plain-words empty states. */
  empty: string;
  emptyChapters: string;
}

function biomeName(biome: string): string {
  return typeof biome === "string" && Object.hasOwn(BIOMES, biome)
    ? BIOMES[biome as BiomeId].name
    : "wilds";
}

function tribeName(tribe: TribeId | null): string {
  return tribe && Object.hasOwn(TRIBES, tribe) ? TRIBES[tribe].name : "Unknown tribe";
}

export function heartLedgerRow(heart: HeartLedgerHeart): HeartLedgerRow {
  const broken = heart.defeatedAt !== null || heart.hp <= 0;
  const title = `Heart of the ${biomeName(heart.biome)}`;
  let state: string;
  if (broken) {
    state = heart.cleared
      ? "Broken, and the land around it is clear."
      : "Broken. The land clears at the next pulse.";
  } else {
    state = `Still beating: ${heart.hp} / ${heart.maxHp} HP.`;
  }
  const tribes = heart.tribes.filter((entry) => entry.damage > 0);
  const tribesLine =
    tribes.length > 0
      ? tribes.map((entry) => `${tribeName(entry.tribe)} ${entry.damage}`).join(" · ")
      : null;
  const topClan = heart.clans.find((entry) => entry.damage > 0) ?? null;
  const clansLine = topClan ? `Top clan: ${topClan.clanName} (${topClan.damage}).` : null;
  const mine =
    heart.myDamage > 0
      ? `You dealt ${heart.myDamage} damage in ${heart.myStrikes} strike${heart.myStrikes === 1 ? "" : "s"}.`
      : null;
  let brokenLine: string | null = null;
  if (broken) {
    if (heart.brokenByMe) {
      brokenLine = "The breaking blow was yours.";
    } else if (heart.brokenByTribe) {
      brokenLine = `The ${tribeName(heart.brokenByTribe)} tribe struck the breaking blow.`;
    }
  }
  const regionLine = heart.region ? `The land was named ${heart.region}.` : null;
  const chapterLine =
    heart.chapter !== null && heart.chapter > 0
      ? `Season story, chapter ${heart.chapter}.`
      : null;
  return {
    id: heart.id,
    title,
    state,
    tribesLine,
    clansLine,
    mine,
    brokenLine,
    regionLine,
    chapterLine,
    broken,
  };
}

export function heartLedgerChapterLine(chapter: HeartLedgerChapter): string {
  const place = chapter.region ? ` at ${chapter.region}` : "";
  const by = chapter.brokenByTribe
    ? `, broken by the ${tribeName(chapter.brokenByTribe)} tribe`
    : "";
  const clan = chapter.clanName
    ? chapter.region
      ? `; the ${chapter.clanName} clan named the land`
      : `; the ${chapter.clanName} clan answered the call`
    : "";
  return `Chapter ${chapter.chapter}: the Heart of the ${biomeName(chapter.biome)} fell${place}${by}${clan}.`;
}

export function heartLedgerModel(ledger: HeartLedger): HeartLedgerModel {
  const rows = [...ledger.hearts]
    .sort((a, b) => b.week - a.week || b.id - a.id)
    .map(heartLedgerRow);
  const chapters = [...ledger.chapters]
    .sort((a, b) => a.chapter - b.chapter)
    .map(heartLedgerChapterLine);
  const n = ledger.chapters.length;
  const seasonLine =
    n === 0
      ? `Season story: no chapters yet (Blight week ${ledger.week}).`
      : `Season story: ${n} chapter${n === 1 ? "" : "s"} so far this season (Blight week ${ledger.week}).`;
  return {
    seasonLine,
    rows,
    chapters,
    empty: HEART_LEDGER_EMPTY,
    emptyChapters: HEART_LEDGER_NO_CHAPTERS,
  };
}
