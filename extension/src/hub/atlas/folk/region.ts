// Region aggregate particles for living villages C6 (ADR-0528, people.md 4):
// chimney smoke, lit windows, a dust haze and caravan dots, all derived from
// the folk model's public counts and capped at 400 particles in total. Nothing
// here is a person: each particle is a seeded placeholder dot whose count says
// how big the settlement is. Pure and allocation-free in its arithmetic, so
// the allocator can run on camera rest or a count change.
import type { PhaseId } from "@wildweb/shared";
import { hash01, scaleToBudget, walkerHash } from "./agents";

export const REGION_SMOKE_MAX = 8;
export const REGION_LIGHTS_MAX = 16;
export const REGION_CARAVAN_MAX = 4;

export interface RegionDemand {
  /** N_home pool of the settlement (C3 folk model). */
  home: number;
  /** Population P of the settlement. */
  population: number;
  /** Region bustle 0..1. */
  bustle: number;
  /** Share of windows lit by the web-day phase (see windowLit). */
  lit: number;
  /** Caravan dots on routes through the settlement's region. */
  caravans: number;
}

export interface RegionAlloc {
  smoke: number;
  lights: number;
  haze: number;
  caravans: number;
}

/** Share of home windows lit by phase. */
export function windowLit(phase: PhaseId): number {
  if (phase === "night") return 1;
  if (phase === "dusk") return 0.6;
  if (phase === "dawn") return 0.3;
  return 0.05;
}

/** Raw particles one settlement asks for before the cap. */
export function regionRequest(d: RegionDemand): RegionAlloc {
  const home = Math.max(0, d.home);
  const smoke =
    home > 0 ? Math.min(REGION_SMOKE_MAX, Math.floor(1 + Math.log10(1 + home) * 1.2)) : 0;
  const lights =
    home > 0
      ? Math.min(
          REGION_LIGHTS_MAX,
          Math.round(Math.log10(1 + home) * 2 * clamp01(d.lit) * (0.4 + clamp01(d.bustle))),
        )
      : 0;
  const haze = d.population > 0 ? 1 : 0;
  const caravans = Math.max(0, Math.min(REGION_CARAVAN_MAX, Math.floor(d.caravans)));
  return { smoke, lights, haze, caravans };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Turns each settlement's demand into particles within the 400-particle cap.
 * When the visible settlements together ask for more, every particle budget is
 * scaled by weight with largest remainders. Writes `out.length` entries and
 * returns the total particle count (never above `cap`).
 */
export function allocateRegion(
  demands: readonly RegionDemand[],
  cap: number,
  weights: readonly number[] | null,
  out: RegionAlloc[],
): number {
  const n = demands.length;
  const kinds = 4;
  const requests = new Int32Array(n * kinds);
  const useWeights = new Float64Array(n * kinds);
  for (let i = 0; i < n; i++) {
    const req = regionRequest(demands[i]!);
    requests[i * kinds] = req.smoke;
    requests[i * kinds + 1] = req.lights;
    requests[i * kinds + 2] = req.haze;
    requests[i * kinds + 3] = req.caravans;
    const w = Math.max(0, weights?.[i] ?? 1);
    for (let k = 0; k < kinds; k++) useWeights[i * kinds + k] = w;
  }
  const granted = new Int32Array(n * kinds);
  const total = scaleToBudget(requests, useWeights, Math.max(0, Math.floor(cap)), granted);
  for (let i = 0; i < n; i++) {
    out[i] = {
      smoke: granted[i * kinds]!,
      lights: granted[i * kinds + 1]!,
      haze: granted[i * kinds + 2]!,
      caravans: granted[i * kinds + 3]!,
    };
  }
  return total;
}

/** A seeded placeholder particle position (tiles) around a settlement centre. */
export function regionPoint(
  seed: number,
  index: number,
  cx: number,
  cy: number,
  radius: number,
): { x: number; y: number } {
  const h = walkerHash(seed, 0, index, 0, 61);
  const ang = hash01(h) * Math.PI * 2;
  const r = Math.sqrt(hash01(walkerHash(seed, 0, index, 0, 62))) * radius;
  return { x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r };
}

/** Region particle budget for a settlement: how many dots the haze covers. */
export function regionHazeRadius(population: number): number {
  if (!(population > 0)) return 0;
  return Math.min(4, 0.8 + Math.log10(1 + population) * 0.5);
}
