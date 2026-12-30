import { describe, expect, it } from "vitest";
import { AUTH_KEYS, type AuthSession, createAuthStore } from "../src/session";
import { MemoryKeyValueStore } from "./fakes";

function setup() {
  const session = new MemoryKeyValueStore();
  const local = new MemoryKeyValueStore();
  return { session, local, store: createAuthStore(session, local) };
}

const SESSION: AuthSession = {
  accessToken: "access-1",
  expiresAt: 1_900_000_000_000,
  refreshToken: "refresh-1",
};

describe("auth store", () => {
  it("keeps the code verifier in session storage and removes it on read", async () => {
    const { store, session, local } = setup();
    await store.saveVerifier("verifier-1");
    expect(session.data.get(AUTH_KEYS.codeVerifier)).toBe("verifier-1");
    expect(local.data.size).toBe(0);

    await expect(store.takeVerifier()).resolves.toBe("verifier-1");
    expect(session.data.has(AUTH_KEYS.codeVerifier)).toBe(false);
    await expect(store.takeVerifier()).resolves.toBeNull();
  });

  it("stores the access token in session storage and the refresh token in local storage", async () => {
    const { store, session, local } = setup();
    await store.saveSession(SESSION);

    expect(session.data.get(AUTH_KEYS.accessToken)).toBe("access-1");
    expect(session.data.get(AUTH_KEYS.expiresAt)).toBe(SESSION.expiresAt);
    expect(local.data.get(AUTH_KEYS.refreshToken)).toBe("refresh-1");
    expect(session.data.has(AUTH_KEYS.refreshToken)).toBe(false);
    expect(local.data.has(AUTH_KEYS.accessToken)).toBe(false);

    await expect(store.readAccess()).resolves.toEqual({
      accessToken: "access-1",
      expiresAt: SESSION.expiresAt,
    });
    await expect(store.readRefreshToken()).resolves.toBe("refresh-1");
    await expect(store.hasSession()).resolves.toBe(true);
  });

  it("ignores malformed stored values", async () => {
    const { store, session, local } = setup();
    session.data.set(AUTH_KEYS.accessToken, 42);
    session.data.set(AUTH_KEYS.expiresAt, "soon");
    local.data.set(AUTH_KEYS.refreshToken, "");
    await expect(store.readAccess()).resolves.toBeNull();
    await expect(store.readRefreshToken()).resolves.toBeNull();
    await expect(store.hasSession()).resolves.toBe(false);
  });

  it("clears both storage areas on sign out", async () => {
    const { store, session, local } = setup();
    await store.saveVerifier("verifier-1");
    await store.saveSession(SESSION);
    await store.clear();

    expect(session.data.size).toBe(0);
    expect(local.data.size).toBe(0);
    await expect(store.hasSession()).resolves.toBe(false);
  });
});
