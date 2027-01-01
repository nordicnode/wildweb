import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { utcDay, villageId } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  clearVillageMemory,
  creditVillageVisit,
  noteVillageAction,
  noteVillageRequest,
  readVillageMemory,
  VILLAGE_FRIEND_MAX,
  VILLAGE_MEMORY_KEY,
  VILLAGE_MEMORY_MAX,
  VILLAGE_VISIT_DWELL_MS,
  villageTier,
} from "../src/village-memory";
import { MemoryKeyValueStore } from "./fakes";

// Village memory (living villages C9, reasons.md slice 3, ADR-0536): on-device
// familiarity credited by the 20 s real-visit rule, counted by distinct UTC
// days, capped and cleared on sign-out, and never sent anywhere.

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 4, 12);
const KEY_A = `wilds:${"a".repeat(64)}`;
const KEY_B = `wilds:${"b".repeat(64)}`;

describe("village memory (ADR-0536)", () => {
  it("credits nothing for a stay shorter than the 20 s real-visit rule", async () => {
    const store = new MemoryKeyValueStore();
    const short = await creditVillageVisit(store, KEY_A, START, VILLAGE_VISIT_DWELL_MS - 1);
    expect(short.credited).toBe(false);
    expect(short.reason).toBe("too_short");
    expect(short.memory).toBeNull();
    expect(await readVillageMemory(store, KEY_A)).toBeNull();

    const exact = await creditVillageVisit(store, KEY_A, START, VILLAGE_VISIT_DWELL_MS);
    expect(exact.credited).toBe(true);
    expect(exact.memory?.d).toBe(1);
    expect(exact.tier).toBe("met");
  });

  it("counts distinct UTC days, so fifty visits in one day credit one day", async () => {
    const store = new MemoryKeyValueStore();
    for (let i = 0; i < 50; i++) {
      await creditVillageVisit(store, KEY_A, START + i * 60_000, VILLAGE_VISIT_DWELL_MS);
    }
    const afterOneDay = await readVillageMemory(store, KEY_A);
    expect(afterOneDay?.d).toBe(1);
    expect(afterOneDay?.f).toBe(utcDay(START));
    expect(afterOneDay?.l).toBe(utcDay(START));

    const day2 = await creditVillageVisit(store, KEY_A, START + DAY_MS, VILLAGE_VISIT_DWELL_MS);
    expect(day2.credited).toBe(true);
    expect(day2.memory?.d).toBe(2);
    expect(day2.tier).toBe("visitor");
    // Another stay the same day changes nothing.
    const repeat = await creditVillageVisit(
      store,
      KEY_A,
      START + DAY_MS + 3_600_000,
      VILLAGE_VISIT_DWELL_MS,
    );
    expect(repeat.credited).toBe(false);
    expect(repeat.reason).toBe("already_today");
    expect(repeat.memory?.d).toBe(2);
  });

  it("an action earlier today does not block today's 20 s visit credit", async () => {
    const store = new MemoryKeyValueStore();
    await noteVillageAction(store, KEY_A, START);
    const visit = await creditVillageVisit(store, KEY_A, START + 60_000, VILLAGE_VISIT_DWELL_MS);
    expect(visit.credited).toBe(true);
    expect(visit.memory?.d).toBe(1);
    expect(visit.memory?.a).toBe(1);
    expect(visit.memory?.l).toBe(utcDay(START));
  });

  it("a clock set backwards cannot re-credit an earlier distinct day", async () => {
    const store = new MemoryKeyValueStore();
    await creditVillageVisit(store, KEY_A, START + 2 * DAY_MS, VILLAGE_VISIT_DWELL_MS);
    const replay = await creditVillageVisit(store, KEY_A, START, VILLAGE_VISIT_DWELL_MS);
    expect(replay.credited).toBe(false);
    expect(replay.reason).toBe("already_today");
    expect(replay.memory?.d).toBe(1);
    const next = await creditVillageVisit(store, KEY_A, START + 3 * DAY_MS, VILLAGE_VISIT_DWELL_MS);
    expect(next.credited).toBe(true);
    expect(next.memory?.d).toBe(2);
  });

  it("earns tiers from days plus requests and never falls back", async () => {
    const store = new MemoryKeyValueStore();
    const creditDays = async (days: number): Promise<void> => {
      for (let day = 0; day < days; day++) {
        await creditVillageVisit(store, KEY_A, START + day * DAY_MS, VILLAGE_VISIT_DWELL_MS);
      }
    };
    await creditDays(5);
    expect(villageTier(await readVillageMemory(store, KEY_A))).toBe("regular");
    await creditDays(12);
    expect(villageTier(await readVillageMemory(store, KEY_A))).toBe("regular");
    for (let i = 0; i < 3; i++) {
      await noteVillageRequest(store, KEY_A, START + 12 * DAY_MS);
    }
    expect(villageTier(await readVillageMemory(store, KEY_A))).toBe("friend");
    await creditDays(30);
    for (let i = 3; i < 10; i++) {
      await noteVillageRequest(store, KEY_A, START + 30 * DAY_MS);
    }
    expect(villageTier(await readVillageMemory(store, KEY_A))).toBe("kin");
  });

  it("counts actions and keeps each village apart by its hashed token", async () => {
    const store = new MemoryKeyValueStore();
    await noteVillageAction(store, KEY_A, START);
    const memory = await readVillageMemory(store, KEY_A);
    expect(memory?.a).toBe(1);
    expect(villageTier(memory)).toBe("met");
    expect(await readVillageMemory(store, KEY_B)).toBeNull();
    const stored = store.data.get(VILLAGE_MEMORY_KEY) as {
      villages: Record<string, unknown>;
    };
    expect(Object.keys(stored.villages)).toEqual([villageId(KEY_A)]);
    expect(JSON.stringify(stored)).not.toContain("wilds:");
    expect(JSON.stringify(stored)).not.toContain("http");
  });

  it("caps remembered villages, evicting the least recently visited first", async () => {
    const store = new MemoryKeyValueStore();
    for (let i = 0; i < VILLAGE_MEMORY_MAX + 5; i++) {
      const key = `wilds:${i.toString(16).padStart(64, "0")}`;
      await noteVillageAction(store, key, START + i * DAY_MS);
    }
    const stored = store.data.get(VILLAGE_MEMORY_KEY) as {
      villages: Record<string, unknown>;
    };
    expect(Object.keys(stored.villages).length).toBe(VILLAGE_MEMORY_MAX);
    const oldest = `wilds:${"0".padStart(64, "0")}`;
    expect(await readVillageMemory(store, oldest)).toBeNull();
    const newest = `wilds:${(VILLAGE_MEMORY_MAX + 4).toString(16).padStart(64, "0")}`;
    expect(await readVillageMemory(store, newest)).not.toBeNull();
  });

  it("pins Friend+ villages over newer loose ones up to the pin cap", async () => {
    const store = new MemoryKeyValueStore();
    const friendKey = `wilds:${"f".repeat(64)}`;
    for (let day = 0; day < 12; day++) {
      await creditVillageVisit(store, friendKey, START + day * DAY_MS, VILLAGE_VISIT_DWELL_MS);
    }
    for (let i = 0; i < 3; i++) {
      await noteVillageRequest(store, friendKey, START + 12 * DAY_MS);
    }
    expect(villageTier(await readVillageMemory(store, friendKey))).toBe("friend");
    for (let i = 0; i < VILLAGE_MEMORY_MAX + 20; i++) {
      const key = `wilds:${(i + 1).toString(16).padStart(64, "0")}`;
      await noteVillageAction(store, key, START + (20 + i) * DAY_MS);
    }
    expect(await readVillageMemory(store, friendKey)).not.toBeNull();
    expect(VILLAGE_FRIEND_MAX).toBeLessThan(VILLAGE_MEMORY_MAX);
  });

  it("clears the whole memory on sign-out", async () => {
    const store = new MemoryKeyValueStore();
    await creditVillageVisit(store, KEY_A, START, VILLAGE_VISIT_DWELL_MS);
    await clearVillageMemory(store);
    expect(store.data.has(VILLAGE_MEMORY_KEY)).toBe(false);
  });

  it("never sends the memory anywhere", async () => {
    const path = fileURLToPath(new URL("../src/village-memory.ts", import.meta.url));
    const source = await readFile(path, "utf8");
    expect(source).not.toMatch(/\bfetch\(/);
    expect(source).not.toMatch(/sendMessage/);
    expect(source).not.toMatch(/XMLHttpRequest/);
    expect(source).not.toMatch(/api\./);
  });
});
