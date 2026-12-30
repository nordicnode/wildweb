export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export function createChromeKeyValueStore(area: chrome.storage.StorageArea): KeyValueStore {
  return {
    get: async (key) => {
      const stored = await area.get(key);
      return stored[key];
    },
    set: async (key, value) => {
      await area.set({ [key]: value });
    },
    remove: async (key) => {
      await area.remove(key);
    },
  };
}

export const AUTH_KEYS = {
  accessToken: "wildweb.auth.accessToken",
  expiresAt: "wildweb.auth.expiresAt",
  refreshToken: "wildweb.auth.refreshToken",
  codeVerifier: "wildweb.auth.codeVerifier",
} as const;

export interface AuthSession {
  accessToken: string;
  expiresAt: number;
  refreshToken: string;
}

export interface StoredAccess {
  accessToken: string;
  expiresAt: number;
}

export interface AuthStore {
  saveVerifier(verifier: string): Promise<void>;
  takeVerifier(): Promise<string | null>;
  saveSession(session: AuthSession): Promise<void>;
  readAccess(): Promise<StoredAccess | null>;
  readRefreshToken(): Promise<string | null>;
  hasSession(): Promise<boolean>;
  clear(): Promise<void>;
}

export function createAuthStore(session: KeyValueStore, local: KeyValueStore): AuthStore {
  return {
    async saveVerifier(verifier) {
      await session.set(AUTH_KEYS.codeVerifier, verifier);
    },
    async takeVerifier() {
      const value = await session.get(AUTH_KEYS.codeVerifier);
      await session.remove(AUTH_KEYS.codeVerifier);
      return typeof value === "string" && value.length > 0 ? value : null;
    },
    async saveSession(next) {
      await session.set(AUTH_KEYS.accessToken, next.accessToken);
      await session.set(AUTH_KEYS.expiresAt, next.expiresAt);
      await local.set(AUTH_KEYS.refreshToken, next.refreshToken);
    },
    async readAccess() {
      const [accessToken, expiresAt] = await Promise.all([
        session.get(AUTH_KEYS.accessToken),
        session.get(AUTH_KEYS.expiresAt),
      ]);
      if (
        typeof accessToken !== "string" ||
        accessToken.length === 0 ||
        typeof expiresAt !== "number" ||
        !Number.isFinite(expiresAt)
      ) {
        return null;
      }
      return { accessToken, expiresAt };
    },
    async readRefreshToken() {
      const value = await local.get(AUTH_KEYS.refreshToken);
      return typeof value === "string" && value.length > 0 ? value : null;
    },
    async hasSession() {
      const [access, refreshToken] = await Promise.all([
        session.get(AUTH_KEYS.accessToken),
        local.get(AUTH_KEYS.refreshToken),
      ]);
      return (
        (typeof access === "string" && access.length > 0) ||
        (typeof refreshToken === "string" && refreshToken.length > 0)
      );
    },
    async clear() {
      await Promise.all([
        session.remove(AUTH_KEYS.accessToken),
        session.remove(AUTH_KEYS.expiresAt),
        session.remove(AUTH_KEYS.codeVerifier),
        local.remove(AUTH_KEYS.refreshToken),
      ]);
    },
  };
}
