import {
  BIOMES,
  type BiomeId,
  BLIGHT,
  BLIGHT_CELL_TILES,
  BLIGHT_COLS,
  type BlightGrid,
  blightBounds,
  blightCells,
  cellBiome,
  denBlightCell,
  LANDMARKS,
  pulseBlightGrid,
  type WorldPulse,
} from "@wildweb/shared";
import type { BlightHeartView, BlightStatusResponse, CleanseResult } from "./api";
import { blightClanCreditLines, namedRegionLine } from "./clans";
import { currentPulse } from "./world";

// The Blight on the device (L3, ADR-0037). Everything comes from the cached
// World Pulse (the grid and the week's hearts) and, for the Hub's Blight panel,
// `GET /blight` (live heart HP and the player's part). The side panel finds the
// current site's cell from its den key, computed on the device as before; a
// Cleanse sends only that den key and the cell. DOM-free so it is unit-tested.

export interface SiteBlightView {
  cell: number;
  blighted: boolean;
  /** A live heart sits on this site's cell: strike it instead of cleansing. */
  heart: { id: number; hp: number; maxHp: number } | null;
  title: string;
  note: string;
  cleanseLabel: string;
  cleanseCost: number;
  canCleanse: boolean;
}

/** The Blight on the current site, or null when the site has no den or no pulse yet. */
export function siteBlightView(options: {
  pulse: WorldPulse | null;
  denKey: string | null;
  biome?: BiomeId | null;
  energy: number;
  nowMs: number;
  busy?: boolean;
}): SiteBlightView | null {
  const live = currentPulse(options.pulse, options.nowMs);
  const grid = pulseBlightGrid(live);
  if (!live || !grid || !options.denKey) {
    return null;
  }
  const cell = denBlightCell(options.denKey, options.biome);
  if (cell === null) {
    return null;
  }
  const blighted = grid[cell] === 1;
  const heartRow = live.state.blight?.hearts.find((h) => h.cell === cell && h.hp > 0) ?? null;
  const heart = heartRow ? { id: heartRow.id, hp: heartRow.hp, maxHp: heartRow.maxHp } : null;
  const affordable = options.energy >= BLIGHT.cleanseCost;
  if (heart) {
    return {
      cell,
      blighted: true,
      heart,
      title: "A Blight Heart beats here",
      note: `${heart.hp} / ${heart.maxHp} HP. Every strike counts for everyone who joins in.`,
      cleanseLabel: "Strike the Heart",
      cleanseCost: BLIGHT.cleanseCost,
      canCleanse: affordable && !options.busy,
    };
  }
  return {
    cell,
    blighted,
    heart: null,
    title: blighted ? "This site is Blighted" : "Clear of the Blight",
    note: blighted
      ? `Blighted creatures turn up here and are harder to catch. ${BLIGHT.cellClearPoints} cleanses clear it at the top of the next hour.`
      : "The Blight has not reached this part of the map.",
    cleanseLabel: "Cleanse",
    cleanseCost: BLIGHT.cleanseCost,
    canCleanse: blighted && affordable && !options.busy,
  };
}

/** Feedback after a cleanse or a strike. */
export function cleanseMessage(result: CleanseResult): string {
  if (result.outcome === "struck" && result.heart) {
    if (result.heart.hp === 0) {
      const egg = result.reward ? " Everyone who struck it gets an egg and a full energy bar." : "";
      const named = namedRegionLine(result.namedRegion);
      const credit = result.clanCredit?.length
        ? ` Top clan: ${result.clanCredit[0]?.clanName}.`
        : "";
      return `The Blight Heart breaks!${egg}${named ? ` ${named}` : ""}${credit} The land around it clears at the top of the next hour.`;
    }
    return `You struck the Heart for ${result.damage}. ${result.heart.hp} / ${result.heart.maxHp} HP left.`;
  }
  const points = result.points ?? 0;
  if (points >= result.needed) {
    return "Fully cleansed. The Blight lifts at the top of the next hour.";
  }
  const left = result.needed - points;
  return `Cleansed ${points} / ${result.needed}. ${left} more cleanse${left === 1 ? "" : "s"} to clear it.`;
}

/** The landmark city nearest a cell in its biome, for naming where a heart is. */
export function nearestLandmarkName(cell: number): string | null {
  const biome = cellBiome(cell);
  const cx = (cell % BLIGHT_COLS) * BLIGHT_CELL_TILES + BLIGHT_CELL_TILES / 2;
  const cy = Math.floor(cell / BLIGHT_COLS) * BLIGHT_CELL_TILES + BLIGHT_CELL_TILES / 2;
  let best: { name: string; d: number } | null = null;
  for (const landmark of LANDMARKS) {
    if (landmark.biome !== biome) continue;
    const d = (landmark.x + 0.5 - cx) ** 2 + (landmark.y + 0.5 - cy) ** 2;
    if (!best || d < best.d) best = { name: landmark.name, d };
  }
  return best?.name ?? null;
}

export interface HeartRow {
  id: number;
  cell: number;
  biome: BiomeId;
  title: string;
  hp: number;
  maxHp: number;
  /** 0..1 for the HP bar. */
  hpShare: number;
  broken: boolean;
  myDamage: number;
  contributors: number;
  rewarded: boolean;
  /** One line about the player's part. */
  mine: string;
  /** Permanent region name once a clan has cleansed this heart's cell. */
  landmark: string | null;
  /** Top contributing clan line, when any clan is credited. */
  topClan: string | null;
}

function heartTitle(heart: Pick<BlightHeartView, "cell" | "biome">): string {
  const near = nearestLandmarkName(heart.cell);
  const biome = BIOMES[heart.biome].name;
  return near ? `Heart of the ${biome}, near ${near}` : `Heart of the ${biome}`;
}

/** Rows for the Hub's Blight panel: live hearts first, then broken ones. */
export function heartRows(status: BlightStatusResponse): HeartRow[] {
  return status.hearts
    .map((h): HeartRow => {
      const broken = h.hp === 0;
      let mine = "You haven't struck this one yet.";
      if (h.myDamage > 0) {
        mine = h.rewarded
          ? `You dealt ${h.myDamage} damage and earned the reward.`
          : `You've dealt ${h.myDamage} damage.`;
      } else if (broken) {
        mine = "Broken by other players.";
      }
      return {
        id: h.id,
        cell: h.cell,
        biome: h.biome,
        title: heartTitle(h),
        hp: h.hp,
        maxHp: h.maxHp,
        hpShare: h.maxHp > 0 ? h.hp / h.maxHp : 0,
        broken,
        myDamage: h.myDamage,
        contributors: h.contributors,
        rewarded: h.rewarded,
        mine,
        landmark: h.landmark?.name ?? null,
        topClan: h.clans?.length ? (blightClanCreditLines(h.clans)[0] ?? null) : null,
      };
    })
    .sort((a, b) => Number(a.broken) - Number(b.broken) || a.id - b.id);
}

/** The coverage line: the Blight's story reacts to being above or below 15%. */
export function coverageLine(cells: number, land = blightCells().land.length): string {
  const pct = Math.round((cells / land) * 1000) / 10;
  const mood = pct > 15 ? "The Blight is winning ground." : "The web is pushing the Blight back.";
  return `${pct}% of the land is Blighted. ${mood}`;
}

export function contributionLine(me: BlightStatusResponse["me"]): string {
  if (me.cleanses === 0) {
    return "You haven't cleansed this week yet.";
  }
  return `This week: ${me.cleanses} cleanse${me.cleanses === 1 ? "" : "s"}, ${me.cellPoints} on the land, ${me.heartDamage} heart damage. Today ${me.today} / ${BLIGHT.dailyCleanseCap}.`;
}

// ---------------------------------------------------------------------------
// Hub map overlay.

export interface FogCell {
  cell: number;
  /** Top-left corner in tiles. */
  x: number;
  y: number;
  /** Blighted 4-neighbours: deep Blight is drawn darker. */
  depth: number;
}

/** Blighted cells to draw as fog, with their depth. */
export function blightFogCells(grid: BlightGrid | null): FogCell[] {
  if (!grid) return [];
  const out: FogCell[] = [];
  for (const cell of blightCells().land) {
    if (!grid[cell]) continue;
    const cx = cell % BLIGHT_COLS;
    const cy = Math.floor(cell / BLIGHT_COLS);
    let depth = 0;
    if (cy > 0 && grid[cell - BLIGHT_COLS]) depth++;
    if (cx > 0 && grid[cell - 1]) depth++;
    if (cx < BLIGHT_COLS - 1 && grid[cell + 1]) depth++;
    if (grid[cell + BLIGHT_COLS]) depth++;
    out.push({ cell, x: cx * BLIGHT_CELL_TILES, y: cy * BLIGHT_CELL_TILES, depth });
  }
  return out;
}

/**
 * Fog opacity for a cell at time `t` (ms): a slow purple swell, offset per cell
 * so the fog ripples instead of blinking. Static when motion is reduced.
 */
export function fogAlpha(cell: FogCell, tMs: number, reducedMotion = false): number {
  const base = 0.32 + cell.depth * 0.06;
  if (reducedMotion) return base;
  const phase = ((cell.cell * 37) % 100) / 100;
  return base + 0.1 * Math.sin((tMs / 2400 + phase) * Math.PI * 2);
}

export interface HeartMarker {
  id: number;
  /** Centre of the heart's cell, in tiles. */
  x: number;
  y: number;
  hpShare: number;
  broken: boolean;
  label: string;
}

/** Heart markers for the map, from the pulse (HP as of the pulse) or live status. */
export function heartMarkers(
  hearts: ReadonlyArray<{ id: number; cell: number; hp: number; maxHp: number }>,
): HeartMarker[] {
  return hearts.map((h) => ({
    id: h.id,
    x: (h.cell % BLIGHT_COLS) * BLIGHT_CELL_TILES + BLIGHT_CELL_TILES / 2,
    y: Math.floor(h.cell / BLIGHT_COLS) * BLIGHT_CELL_TILES + BLIGHT_CELL_TILES / 2,
    hpShare: h.maxHp > 0 ? h.hp / h.maxHp : 0,
    broken: h.hp === 0,
    label: `${h.hp} / ${h.maxHp}`,
  }));
}

/** Bounds as percent for copy and tests. */
export function blightBandText(): string {
  const land = blightCells().land.length;
  const b = blightBounds(land);
  return `The Blight always holds between ${b.min} and ${b.max} of ${land} land cells.`;
}
