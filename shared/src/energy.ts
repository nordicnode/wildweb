import { ENERGY } from "./constants";

export type EnergyState = {
  energy: number;
  updatedAt: number;
};

export type EnergySpendResult =
  | (EnergyState & { ok: true; spent: number })
  | (EnergyState & { ok: false; reason: "insufficient_energy" });

function advance(energy: number, updatedAt: number, now: number, cap: number): EnergyState {
  const elapsed = Math.max(0, now - updatedAt);
  const gained = Math.floor(elapsed / ENERGY.regenMs);
  const raw = energy + gained;
  if (raw >= cap) {
    return { energy: cap, updatedAt: now };
  }
  const remainder = elapsed % ENERGY.regenMs;
  return { energy: raw, updatedAt: now - remainder };
}

export function energyAt(
  energy: number,
  updatedAt: number,
  now: number,
  cap: number = ENERGY.cap,
): number {
  return advance(energy, updatedAt, now, cap).energy;
}

export function spendEnergy(
  energy: number,
  updatedAt: number,
  now: number,
  cost: number,
  cap: number = ENERGY.cap,
): EnergySpendResult {
  if (!Number.isFinite(cost) || cost < 0) {
    throw new RangeError(`Energy cost must be a non-negative finite number, got ${cost}`);
  }
  const current = advance(energy, updatedAt, now, cap);
  if (current.energy < cost) {
    return {
      ok: false,
      reason: "insufficient_energy",
      energy: current.energy,
      updatedAt: current.updatedAt,
    };
  }
  return {
    ok: true,
    spent: cost,
    energy: current.energy - cost,
    updatedAt: current.updatedAt,
  };
}
