import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BIOME_VOTE_VISITS,
  BIOME_VOTES_KEY,
  biomeVoteState,
  isHomepage,
  recordBiomeVote,
} from "../src/biome-votes";
import { MemoryKeyValueStore } from "./fakes";

const NOW = Date.parse("2027-01-05T12:00:00Z");
const sub = { homepage: false };
const home = { homepage: true };

describe("biome votes (ADR-0131)", () => {
  it("a homepage verdict counts double and locks at once", async () => {
    const store = new MemoryKeyValueStore();
    const s = await recordBiomeVote(store, "example.com", "bazaar", home, NOW);
    expect(s.locked).toBe("bazaar");
    expect(s.votes.bazaar).toBe(2);
  });

  it("two agreeing inner pages lock; one does not", async () => {
    const store = new MemoryKeyValueStore();
    expect((await recordBiomeVote(store, "a.org", "swamp", sub, NOW)).locked).toBeNull();
    expect((await recordBiomeVote(store, "a.org", "reef", sub, NOW)).locked).toBeNull();
    const s = await recordBiomeVote(store, "a.org", "swamp", sub, NOW);
    expect(s).toMatchObject({ locked: "swamp", visits: 3 });
  });

  it("a lock never changes, whatever later pages say", async () => {
    const store = new MemoryKeyValueStore();
    await recordBiomeVote(store, "b.org", "caverns", home, NOW);
    for (let i = 0; i < 5; i++) await recordBiomeVote(store, "b.org", "jungle", home, NOW);
    const s = await biomeVoteState(store, "b.org");
    expect(s.locked).toBe("caverns");
    expect(s.votes.jungle).toBe(0);
  });

  it("only the first three counted visits vote; abstains use a visit but cast nothing", async () => {
    const store = new MemoryKeyValueStore();
    await recordBiomeVote(store, "c.org", null, sub, NOW);
    await recordBiomeVote(store, "c.org", "reef", sub, NOW);
    await recordBiomeVote(store, "c.org", null, sub, NOW);
    const after = await recordBiomeVote(store, "c.org", "reef", home, NOW);
    expect(after.visits).toBe(BIOME_VOTE_VISITS);
    expect(after.locked).toBeNull();
    expect(after.votes.reef).toBe(1);
  });

  it("a sensitive verdict locks like any other class", async () => {
    const store = new MemoryKeyValueStore();
    expect((await recordBiomeVote(store, "d.org", "sensitive", home, NOW)).locked).toBe(
      "sensitive",
    );
  });

  it("keeps domains apart and stores none of them in clear", async () => {
    const store = new MemoryKeyValueStore();
    await recordBiomeVote(store, "secret-site.example", "jungle", home, NOW);
    expect((await biomeVoteState(store, "other.example")).locked).toBeNull();
    const raw = JSON.stringify(store.data.get(BIOME_VOTES_KEY));
    expect(raw).not.toContain("secret-site");
    expect([...store.data.keys()]).toEqual([BIOME_VOTES_KEY]);
  });

  it("never syncs and never talks to the network", () => {
    const code = readFileSync(new URL("../src/biome-votes.ts", import.meta.url), "utf8").replace(
      /\/\/.*$/gm,
      "",
    );
    expect(code).not.toMatch(/storage\.sync|\bfetch\b|XMLHttpRequest|sendBeacon|chrome\./);
  });

  it("knows a homepage from an inner page", () => {
    expect(isHomepage("https://example.com/")).toBe(true);
    expect(isHomepage("https://example.com")).toBe(true);
    expect(isHomepage("https://example.com/?q=1")).toBe(false);
    expect(isHomepage("https://example.com/about")).toBe(false);
    expect(isHomepage("not a url")).toBe(false);
  });
});
