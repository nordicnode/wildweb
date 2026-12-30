import { type StatBlock, TRIBE_IDS, TRIBES, type TribeId } from "@wildweb/shared";
import type { RateLimitStore } from "../src/rate-limit";
import type {
  CreatureRecord,
  GameRepository,
  HatchResult,
  PickTribeResult,
  ProfileRecord,
  TribeCounts,
} from "../src/repository";

export const TEST_EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

export class MemoryKv implements RateLimitStore {
  readonly entries = new Map<string, string>();

  async get(key: string, _type: "text"): Promise<string | null> {
    return this.entries.get(key) ?? null;
  }

  async put(key: string, value: string, _options?: { expirationTtl: number }): Promise<void> {
    this.entries.set(key, value);
  }
}

export class MemoryGameRepository implements GameRepository {
  readonly profiles = new Map<string, ProfileRecord>();
  readonly creatures: CreatureRecord[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private timestamp(): string {
    return new Date(this.now()).toISOString();
  }

  private counts(): TribeCounts {
    const counts = Object.fromEntries(TRIBE_IDS.map((id) => [id, 0])) as TribeCounts;
    for (const profile of this.profiles.values()) {
      if (profile.tribeId) {
        counts[profile.tribeId] += 1;
      }
    }
    return counts;
  }

  async getProfile(userId: string): Promise<ProfileRecord | null> {
    return this.profiles.get(userId) ?? null;
  }

  async listCreatures(userId: string): Promise<CreatureRecord[]> {
    return this.creatures.filter((creature) => creature.ownerId === userId);
  }

  async createProfileIfMissing(userId: string, displayName: string): Promise<ProfileRecord> {
    const existing = this.profiles.get(userId);
    if (existing) {
      return existing;
    }
    const created = this.timestamp();
    const profile: ProfileRecord = {
      id: userId,
      displayName: displayName.trim() || "Trainer",
      tribeId: null,
      tribePickedAt: null,
      energy: 12,
      energyUpdatedAt: created,
      hatchedAt: null,
      createdAt: created,
      smallestTribeBonus: false,
    };
    this.profiles.set(userId, profile);
    return profile;
  }

  async pickTribe(userId: string, tribeId: TribeId): Promise<PickTribeResult> {
    if (!Object.hasOwn(TRIBES, tribeId)) {
      return { outcome: "invalid_tribe" };
    }
    const profile = this.profiles.get(userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (profile.tribeId !== null) {
      return { outcome: "already_picked" };
    }
    const counts = this.counts();
    let smallest: TribeId = "mossborn";
    for (const id of TRIBE_IDS) {
      if (counts[id] < counts[smallest]) {
        smallest = id;
      }
    }
    profile.tribeId = tribeId;
    profile.tribePickedAt = this.timestamp();
    profile.smallestTribeBonus = smallest === tribeId;
    return { outcome: "picked", profile };
  }

  async getTribeCounts(): Promise<TribeCounts> {
    return this.counts();
  }

  async hatchStarter(
    userId: string,
    speciesId: CreatureRecord["speciesId"],
    stats: StatBlock,
    care: number,
  ): Promise<HatchResult> {
    const profile = this.profiles.get(userId);
    if (!profile) {
      return { outcome: "profile_missing" };
    }
    if (profile.hatchedAt !== null) {
      return { outcome: "already_hatched" };
    }
    const created = this.timestamp();
    profile.hatchedAt = created;
    const creature: CreatureRecord = {
      id: crypto.randomUUID(),
      ownerId: userId,
      speciesId,
      stats,
      care,
      careDay: null,
      status: "home",
      koUntil: null,
      createdAt: created,
    };
    this.creatures.push(creature);
    return { outcome: "hatched", creature };
  }
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlEncodeText(text: string): string {
  return base64UrlEncode(new TextEncoder().encode(text));
}
