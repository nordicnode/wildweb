import { BIOMES, TRIBES } from "./constants";
import type { BiomeId, TribeId } from "./types";

// The Chronicle (ADR-0185, living-world L6): the append-only record of great
// moments. Rows are plain words only - never a den key or a domain (ADR-0043).

export const CHRONICLE_KINDS = [
  "heart_broken",
  "region_named",
  "den_flip",
  "herd",
  "first",
  "record",
] as const;

export type ChronicleKind = (typeof CHRONICLE_KINDS)[number];

/** Plain-words empty state for the Chronicle card (the UI shows this verbatim). */
export const CHRONICLE_EMPTY =
  "Nothing recorded yet. Great moments — a broken Heart, a den taken, a herd arriving — will show up here.";

export interface ChronicleEntry {
  id: number;
  kind: ChronicleKind;
  text: string;
  biome: BiomeId | null;
  tribe: TribeId | null;
  createdAt: number;
}

function isKind(value: unknown): value is ChronicleKind {
  return typeof value === "string" && (CHRONICLE_KINDS as readonly string[]).includes(value);
}

/** Validates rows from GET /chronicle (or the database); malformed rows are dropped. */
export function parseChronicleEntries(raw: unknown): ChronicleEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: ChronicleEntry[] = [];
  for (const row of raw) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const r = row as Record<string, unknown>;
    const id = Number(r.id);
    const createdAt = Number(r.createdAt);
    if (!Number.isFinite(id) || !Number.isFinite(createdAt) || !isKind(r.kind)) {
      continue;
    }
    if (typeof r.text !== "string" || r.text.length === 0 || r.text.length > 240) {
      continue;
    }
    const biome =
      typeof r.biome === "string" && Object.hasOwn(BIOMES, r.biome) ? (r.biome as BiomeId) : null;
    const tribe =
      typeof r.tribe === "string" && Object.hasOwn(TRIBES, r.tribe) ? (r.tribe as TribeId) : null;
    out.push({ id, kind: r.kind, text: r.text, biome, tribe, createdAt });
  }
  return out;
}
