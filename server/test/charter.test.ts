import { charterIndex, parseCharter, villageOf } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { CHARTER_CACHE_CONTROL, CHARTER_PATH } from "../src/charter";
import { CHARTER_TEXT } from "../src/charter-data";

/** SHA-256 of data/charter.json (2027-01-01). */
const CHARTER_SHA256 = "590e5f9315bd0dbecfdb7af0dd2902c606fe21fb402afddbe8291e698e15a80a";

// Living villages C1, second half (ADR-0521): the fixed /charter route serves
// the season-sealed Charter, and the embedded copy is the same file the repo
// checks in — so the Worker and the bundled extension copy cannot disagree.

describe("GET /charter (ADR-0521)", () => {
  it("serves the Charter at one fixed public URL with no auth", async () => {
    const app = createApp();
    const res = await app.request(CHARTER_PATH);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe(CHARTER_CACHE_CONTROL);
    const charter = parseCharter(await res.text());
    expect(charter.entries.length).toBeGreaterThan(5_000);
  });

  it("answers the same body whoever asks, so nothing per-player is in it", async () => {
    const app = createApp();
    const first = await (await app.request(CHARTER_PATH)).text();
    const second = await (
      await app.request(CHARTER_PATH, { headers: { Authorization: "Bearer whatever" } })
    ).text();
    expect(second).toBe(first);
  });

  it("embeds exactly the data/charter.json the repo checks in", async () => {
    // A server test has no node:fs (ADR-0135), so pin the file by hash: the same
    // digest the extension test checks against the bundled copy.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(CHARTER_TEXT));
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    expect(hex).toBe(CHARTER_SHA256);
  });

  it("hands a wild key a hamlet and a chartered site its tier", async () => {
    const app = createApp();
    const index = charterIndex(parseCharter(await (await app.request(CHARTER_PATH)).text()));
    expect(villageOf("wilds:" + "a".repeat(64), index).tier).toBe(0);
    expect(villageOf("github.com", index).tier).toBeGreaterThanOrEqual(1);
  });
});
