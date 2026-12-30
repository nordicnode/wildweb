import { describe, expect, it } from "vitest";
import {
  closeOnboarding,
  markOnboardingSeen,
  nextStep,
  ONBOARDING_KEY,
  ONBOARDING_STEPS,
  ONBOARDING_VERSION,
  previousStep,
  resetOnboarding,
  shouldShowOnboarding,
  startOnboarding,
} from "../src/onboarding";
import { MemoryKeyValueStore } from "./fakes";

describe("first-run onboarding (ADR-0036)", () => {
  it("is a short 4-5 step intro in plain language with bundled art", () => {
    expect(ONBOARDING_STEPS.length).toBeGreaterThanOrEqual(4);
    expect(ONBOARDING_STEPS.length).toBeLessThanOrEqual(5);
    expect(ONBOARDING_STEPS.map((s) => s.id)).toEqual(["world", "tribe", "starter", "dens", "hub"]);
    for (const step of ONBOARDING_STEPS) {
      expect(step.body.length, step.id).toBeLessThanOrEqual(160);
      expect(step.art.length, step.id).toBeGreaterThan(0);
      for (const src of step.art) {
        expect(src).toMatch(/^art\/[a-z]+\/[a-z-]+\.png$/);
      }
    }
  });

  it("steps forward and back and closes after the last step", () => {
    let state = startOnboarding();
    expect(state).toEqual({ open: true, step: 0 });
    expect(previousStep(state)).toEqual({ open: true, step: 0 });
    for (let i = 1; i < ONBOARDING_STEPS.length; i++) {
      state = nextStep(state);
      expect(state).toEqual({ open: true, step: i });
    }
    expect(previousStep(state).step).toBe(ONBOARDING_STEPS.length - 2);
    expect(nextStep(state).open).toBe(false);
    expect(closeOnboarding(startOnboarding()).open).toBe(false);
    expect(nextStep({ open: false, step: 2 })).toEqual({ open: false, step: 2 });
  });

  it("shows once per device, re-opens after a reset, and survives a bad stored value", async () => {
    const store = new MemoryKeyValueStore();
    expect(await shouldShowOnboarding(store)).toBe(true);
    await markOnboardingSeen(store, 1234);
    expect(store.data.get(ONBOARDING_KEY)).toEqual({ version: ONBOARDING_VERSION, seenAt: 1234 });
    expect(await shouldShowOnboarding(store)).toBe(false);
    await resetOnboarding(store);
    expect(await shouldShowOnboarding(store)).toBe(true);
    store.data.set(ONBOARDING_KEY, "garbage");
    expect(await shouldShowOnboarding(store)).toBe(true);
    store.data.set(ONBOARDING_KEY, { version: ONBOARDING_VERSION - 1 });
    expect(await shouldShowOnboarding(store)).toBe(true);
  });

  it("does not block the panel if storage fails", async () => {
    const broken = {
      get: async () => {
        throw new Error("quota");
      },
      set: async () => undefined,
      remove: async () => undefined,
    };
    expect(await shouldShowOnboarding(broken)).toBe(false);
  });
});
