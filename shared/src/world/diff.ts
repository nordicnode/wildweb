import { BIOMES, TRIBES } from "../constants";
import { speciesName } from "../creature-species";
import type { BiomeId, TribeId } from "../types";
import { abundanceLevel, abundanceOf } from "./abundance";
import { eventCopy } from "./events";
import type { PulseMigration } from "./herds";
import type { WorldPulse } from "./pulse";
import { weatherAt } from "./weather";

// "What changed since" (Backlog B-11, ADR-0188): a pure diff between two
// pulses, the input the Log and the site card use to say what moved while you
// were away. No ids, JSON or site domains in the text; everything is derived
// from the stored pulse, so SQL and TypeScript cannot drift.

export type PulseChangeKind = "weather" | "abundance" | "herd" | "blight" | "event" | "control";

export interface PulseChange {
  kind: PulseChangeKind;
  biome?: BiomeId;
  species?: string;
  text: string;
}

const BIOME_ORDER = Object.keys(BIOMES) as BiomeId[];

function levelWord(level: string): string {
  if (level === "scarce") {
    return "is scarce";
  }
  if (level === "abundant") {
    return "is thriving";
  }
  return "is back to normal";
}

function herdKey(m: PulseMigration): string {
  return `${m.species}|${m.from}|${m.to}`;
}

/** Weather, abundance, herds, the Blight and world events that changed from `prev` to `next`. */
export function diffPulses(prev: WorldPulse, next: WorldPulse): PulseChange[] {
  const out: PulseChange[] = [];

  for (const biome of BIOME_ORDER) {
    const before = weatherAt(prev, biome);
    const after = weatherAt(next, biome);
    if (before.id !== after.id) {
      out.push({
        kind: "weather",
        biome,
        text: `The weather in the ${BIOMES[biome].name} turned to ${after.name}.`,
      });
    }
  }

  for (const biome of BIOME_ORDER) {
    const species = new Set<string>([
      ...Object.keys(prev.state.abundance?.[biome] ?? {}),
      ...Object.keys(next.state.abundance?.[biome] ?? {}),
    ]);
    for (const id of [...species].sort()) {
      const before = abundanceLevel(abundanceOf(prev, biome, id));
      const after = abundanceLevel(abundanceOf(next, biome, id));
      if (before !== after) {
        out.push({
          kind: "abundance",
          biome,
          species: id,
          text: `${speciesName(id)} ${levelWord(after)} in the ${BIOMES[biome].name}.`,
        });
      }
    }
  }

  const was = new Map((prev.state.migrations ?? []).map((m) => [herdKey(m), m]));
  const now = new Map((next.state.migrations ?? []).map((m) => [herdKey(m), m]));
  for (const [key, m] of now) {
    if (!was.has(key)) {
      out.push({
        kind: "herd",
        biome: m.to,
        species: m.species,
        text: `A herd of ${speciesName(m.species)} is passing into the ${BIOMES[m.to].name}.`,
      });
    }
  }
  for (const [key, m] of was) {
    if (!now.has(key)) {
      out.push({
        kind: "herd",
        biome: m.from,
        species: m.species,
        text: `${speciesName(m.species)} has moved on from the ${BIOMES[m.from].name}.`,
      });
    }
  }

  const blightBefore = prev.state.blight;
  const blightAfter = next.state.blight;
  if (blightBefore && blightAfter && blightBefore.cells !== blightAfter.cells) {
    const delta = Math.abs(blightAfter.cells - blightBefore.cells);
    out.push({
      kind: "blight",
      text:
        blightAfter.cells > blightBefore.cells
          ? `The Blight spread by ${delta} ${delta === 1 ? "cell" : "cells"}.`
          : `The Blight receded by ${delta} ${delta === 1 ? "cell" : "cells"}.`,
    });
  }
  if (blightBefore && blightAfter) {
    const brokenBefore = new Set(blightBefore.hearts.filter((h) => h.hp <= 0).map((h) => h.id));
    for (const heart of blightAfter.hearts) {
      if (heart.hp <= 0 && !brokenBefore.has(heart.id)) {
        out.push({ kind: "blight", text: "A Blight Heart broke." });
      }
    }
  }

  const eventsBefore = new Set((prev.state.events ?? []).map((e) => e.id));
  const eventsAfter = new Set((next.state.events ?? []).map((e) => e.id));
  for (const event of next.state.events ?? []) {
    if (!eventsBefore.has(event.id)) {
      const title = eventCopy(event.copyKey)?.title ?? "A world event";
      out.push({ kind: "event", text: `${title} has begun.` });
    }
  }
  for (const event of prev.state.events ?? []) {
    if (!eventsAfter.has(event.id)) {
      const title = eventCopy(event.copyKey)?.title ?? "A world event";
      out.push({ kind: "event", text: `${title} has ended.` });
    }
  }

  return out;
}

/** Weekly biome control that changed between two snapshots (biome -> tribe or null). */
export function diffControl(
  prev: Partial<Record<BiomeId, TribeId | null>>,
  next: Partial<Record<BiomeId, TribeId | null>>,
): PulseChange[] {
  const out: PulseChange[] = [];
  for (const biome of BIOME_ORDER) {
    const before = prev[biome] ?? null;
    const after = next[biome] ?? null;
    if (before === after) {
      continue;
    }
    out.push({
      kind: "control",
      biome,
      text:
        after === null
          ? `Nobody holds the ${BIOMES[biome].name} any more.`
          : `${TRIBES[after].name} now holds the ${BIOMES[biome].name}.`,
    });
  }
  return out;
}
