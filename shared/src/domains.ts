import domainsJson from "../../data/domains.json";
import { BIOMES } from "./constants";
import type { BiomeId } from "./types";

export const DOMAIN_BIOMES: Readonly<Record<string, BiomeId>> = domainsJson as Record<
  string,
  BiomeId
>;

export type DomainBiomeMap = Readonly<Record<string, BiomeId>> | ReadonlyMap<string, BiomeId>;

const BIOME_IDS = new Set<string>(Object.keys(BIOMES));

function isIpAddress(hostname: string): boolean {
  if (hostname.startsWith("[") || hostname.includes(":")) {
    return true;
  }
  const labels = hostname.split(".");
  return labels.every((label) => /^[0-9]+$/.test(label));
}

function normalizeHostname(input: string): string | null {
  if (typeof input !== "string") {
    return null;
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let candidate: string;
  const schemeUrl = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed);
  if (schemeUrl) {
    const scheme = schemeUrl[1]?.toLowerCase();
    if (scheme !== "http" && scheme !== "https") {
      return null;
    }
    candidate = trimmed;
  } else if (trimmed.startsWith("//")) {
    candidate = `https:${trimmed}`;
  } else {
    const opaqueScheme = /^([a-z][a-z0-9+.-]*):(?![0-9])/i.exec(trimmed);
    if (opaqueScheme) {
      return null;
    }
    candidate = `https://${trimmed}`;
  }

  let hostname: string;
  try {
    hostname = new URL(candidate).hostname;
  } catch {
    return null;
  }

  hostname = hostname.toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  if (hostname.length === 0 || isIpAddress(hostname)) {
    return null;
  }
  const labels = hostname.split(".");
  if (labels.length < 2 || labels.some((label) => label.length === 0)) {
    return null;
  }
  if (labels[labels.length - 1] === "localhost") {
    return null;
  }
  return hostname;
}

function biomeFor(domains: DomainBiomeMap, candidate: string): BiomeId | null {
  let biome: BiomeId | undefined;
  if (domains instanceof Map) {
    biome = domains.get(candidate);
  } else if (Object.hasOwn(domains, candidate)) {
    biome = (domains as Readonly<Record<string, BiomeId>>)[candidate];
  }
  return biome !== undefined && BIOME_IDS.has(biome) ? biome : null;
}

export function lookupBiome(
  urlOrHostname: string,
  domains: DomainBiomeMap = DOMAIN_BIOMES,
): BiomeId | null {
  const hostname = normalizeHostname(urlOrHostname);
  if (hostname === null) {
    return null;
  }
  const labels = hostname.split(".");
  for (let index = 0; index <= labels.length - 2; index += 1) {
    const biome = biomeFor(domains, labels.slice(index).join("."));
    if (biome !== null) {
      return biome;
    }
  }
  return null;
}
