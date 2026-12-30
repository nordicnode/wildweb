import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeSettings,
  SETTINGS_KEY,
  updateSettings,
} from "../src/settings";
import { MemoryKeyValueStore } from "./fakes";

describe("settings persistence (ADR-0036)", () => {
  it("defaults to notifications on and motion on", async () => {
    expect(await loadSettings(new MemoryKeyValueStore())).toEqual({
      notifications: true,
      reduceMotion: false,
    });
    expect(DEFAULT_SETTINGS.notifications).toBe(true);
  });

  it("persists a change and keeps the other fields", async () => {
    const store = new MemoryKeyValueStore();
    await updateSettings(store, { notifications: false });
    expect(store.data.get(SETTINGS_KEY)).toEqual({ notifications: false, reduceMotion: false });
    const next = await updateSettings(store, { reduceMotion: true });
    expect(next).toEqual({ notifications: false, reduceMotion: true });
    expect(await loadSettings(store)).toEqual({ notifications: false, reduceMotion: true });
  });

  it("ignores junk and unknown keys", () => {
    expect(normalizeSettings({ notifications: "no", reduceMotion: 1, extra: true })).toEqual(
      DEFAULT_SETTINGS,
    );
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ reduceMotion: true })).toEqual({
      notifications: true,
      reduceMotion: true,
    });
  });
});
