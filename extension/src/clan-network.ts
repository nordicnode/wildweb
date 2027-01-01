import {
  type BiomeId,
  CLAN_PING_DEN_LABELS,
  type ClanDenNetwork,
  clanPingLabel,
} from "@wildweb/shared";

// Plain-words lines for the clan den network (ADR-0181) and preset pings
// (ADR-0182). DOM-free so they are unit tested; the den card, the site card
// and the clan card render them with the existing text classes.

/** "The Amber Wardens fly their banner here (2 of 3 guards)." or null. */
export function clanBannerLine(network: ClanDenNetwork | null | undefined): string | null {
  if (!network || !network.banner || !network.clanName) {
    return null;
  }
  return `The ${network.clanName} fly their banner here (${network.guards} of ${network.totalGuards} guard${network.totalGuards === 1 ? "" : "s"}).`;
}

/** Stronghold line: a clan with 3+ banner dens nearby defends +10% harder. */
export function clanStrongholdLine(network: ClanDenNetwork | null | undefined): string | null {
  if (!network || !network.stronghold || !network.clanName) {
    return null;
  }
  return `Stronghold: the ${network.clanName} hold ${network.nearbyDens} dens nearby, so their guards defend 10% harder here.`;
}

export function clanNetworkLines(network: ClanDenNetwork | null | undefined): string[] {
  return [clanBannerLine(network), clanStrongholdLine(network)].filter(
    (line): line is string => line !== null,
  );
}

export interface PingTargetOption {
  kind: "den" | "landmark";
  label: string;
  text: string;
}

/** Preset ping targets: the player's own guarded dens first, then named landmarks. */
export function pingTargetOptions(
  dens: readonly { biome: BiomeId }[] | null | undefined,
  landmarks: readonly { name: string }[] | null | undefined,
): PingTargetOption[] {
  const out: PingTargetOption[] = [];
  const seenBiomes = new Set<string>();
  for (const den of dens ?? []) {
    const label = CLAN_PING_DEN_LABELS[den.biome];
    if (label && !seenBiomes.has(label)) {
      seenBiomes.add(label);
      out.push({ kind: "den", label, text: `My ${label.toLowerCase()}` });
    }
  }
  const seenNames = new Set<string>();
  for (const landmark of landmarks ?? []) {
    if (!seenNames.has(landmark.name)) {
      seenNames.add(landmark.name);
      out.push({ kind: "landmark", label: landmark.name, text: landmark.name });
    }
  }
  return out;
}

export function pingSentNotice(kind: string, target: string): string {
  return `Call sent: ${clanPingLabel(kind)} at ${target}.`;
}
