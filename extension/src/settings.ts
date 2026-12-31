import type { KeyValueStore } from "./session";

// Player settings (ADR-0036), kept only in chrome.storage.local on this device.
// Read by the side panel and by the service worker (before any notification).

export const SETTINGS_KEY = "wildweb.settings";

export interface Settings {
  /** Den flipped / guard knocked out / creature recovered notifications. */
  notifications: boolean;
  /** Turns off the panel's pixel animations (the OS setting is honoured too). */
  reduceMotion: boolean;
  /** Opt-in "Sharper sorting": read page metadata on the device (ADR-0135). */
  sharperSorting: boolean;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  notifications: true,
  reduceMotion: false,
  sharperSorting: false,
};

/** Keeps only known boolean fields; anything else falls back to the default. */
export function normalizeSettings(value: unknown): Settings {
  const raw = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return {
    notifications:
      typeof raw.notifications === "boolean" ? raw.notifications : DEFAULT_SETTINGS.notifications,
    reduceMotion:
      typeof raw.reduceMotion === "boolean" ? raw.reduceMotion : DEFAULT_SETTINGS.reduceMotion,
    sharperSorting:
      typeof raw.sharperSorting === "boolean"
        ? raw.sharperSorting
        : DEFAULT_SETTINGS.sharperSorting,
  };
}

export async function loadSettings(store: KeyValueStore): Promise<Settings> {
  try {
    return normalizeSettings(await store.get(SETTINGS_KEY));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function updateSettings(
  store: KeyValueStore,
  patch: Partial<Settings>,
): Promise<Settings> {
  const next = normalizeSettings({ ...(await loadSettings(store)), ...patch });
  await store.set(SETTINGS_KEY, next);
  return next;
}
