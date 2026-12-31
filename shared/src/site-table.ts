import { normalizeHostname } from "./domains";
import { registrableDomainOf } from "./public-suffix";
import { hashSeedString } from "./rng";
import type { BiomeId } from "./types";

// Compact site category table (site sorting v2, ADR-0130). Built weekly by
// scripts/site-table/ from Tranco + UT1 + Wikidata (+ Cloudflare Radar when a
// token is set) and looked up on the device and in the Worker with the same code.
//
// Each entry is a 32-bit hash of a registrable domain plus 4 bits: the low 3 bits
// are the class (1-6 = a biome in SITE_TABLE_CLASSES order, 7 = sensitive) and
// bit 3 is "high confidence" (two sources agreed). Hashing is only for size: the
// table is public and built from public lists.
//
// Layout (little-endian):
//   0  "WWST"            magic
//   4  u8  format        SITE_TABLE_FORMAT
//   5  u8  riceK         Rice parameter for the gaps
//   6  u8  blockShift    entries per block = 1 << blockShift
//   7  u8  reserved (0)
//   8  u32 count         entries
//  12  u32 buildDate     YYYYMMDD (UTC)
//  16  u32 sources       SITE_TABLE_SOURCE bit flags
//  20  u32 blocks        index entries
//  24  blocks x (u32 firstHash, u32 bitOffset)
//  ..  bit stream, MSB first: per block, the first entry's 4 value bits, then for
//      each further entry Rice(gap - 1) followed by its 4 value bits.
// A lookup binary-searches the block index and decodes at most one block, so it
// never needs the whole table decoded (cheap enough for the Worker's CPU limit).

export const SITE_TABLE_MAGIC = "WWST";
export const SITE_TABLE_FORMAT = 1;
export const SITE_TABLE_HEADER_BYTES = 24;
export const SITE_TABLE_BLOCK_SHIFT = 7;
/** Salt for the domain hash; a change here is a new table format. */
export const SITE_TABLE_HASH_PREFIX = "wildweb-site-table:v1:";

/** Source flags stored in the header (for the About credits and debugging). */
export const SITE_TABLE_SOURCE = {
  tranco: 1,
  ut1: 2,
  wikidata: 4,
  radar: 8,
} as const;

export const SITE_TABLE_CLASSES = [
  "swamp",
  "bazaar",
  "caverns",
  "reef",
  "jungle",
  "highlands",
] as const satisfies readonly BiomeId[];

export type SiteCategory = BiomeId | "sensitive";
export type SiteConfidence = "high" | "low";

export type SiteLookup = {
  /** The biome, `sensitive` (never playable) or null when the table has no entry. */
  biome: SiteCategory | null;
  confidence: SiteConfidence | null;
};

export type SiteTableEntry = { hash: number; value: number };

export type SiteTableHeader = {
  format: number;
  riceK: number;
  blockShift: number;
  count: number;
  buildDate: number;
  sources: number;
  blocks: number;
};

export type SiteTable = SiteTableHeader & {
  bytes: Uint8Array;
  view: DataView;
  /** Byte offset of the bit stream. */
  dataStart: number;
};

const SENSITIVE_CLASS = 7;
const HIGH_BIT = 8;

/** The 32-bit table hash of a registrable domain (same on client and Worker). */
export function siteTableHash(registrableDomain: string): number {
  return hashSeedString(SITE_TABLE_HASH_PREFIX + registrableDomain);
}

/** Packs a category and confidence into the 4-bit entry value. */
export function encodeSiteValue(category: SiteCategory, confidence: SiteConfidence): number {
  const cls =
    category === "sensitive"
      ? SENSITIVE_CLASS
      : (SITE_TABLE_CLASSES as readonly string[]).indexOf(category) + 1;
  if (cls <= 0) {
    throw new RangeError(`unknown site category: ${category}`);
  }
  return cls | (confidence === "high" ? HIGH_BIT : 0);
}

/** Unpacks a 4-bit entry value; class 0 (reserved) reads as no entry. */
export function decodeSiteValue(value: number): SiteLookup {
  const cls = value & 7;
  if (cls === 0) {
    return { biome: null, confidence: null };
  }
  const biome: SiteCategory =
    cls === SENSITIVE_CLASS ? "sensitive" : (SITE_TABLE_CLASSES[cls - 1] as BiomeId);
  return { biome, confidence: value & HIGH_BIT ? "high" : "low" };
}

class BitWriter {
  private bytes: number[] = [];
  private cur = 0;
  private used = 0;
  bitLength = 0;

  write(value: number, bits: number): void {
    for (let i = bits - 1; i >= 0; i--) {
      this.cur = (this.cur << 1) | (Math.floor(value / 2 ** i) & 1);
      this.used++;
      this.bitLength++;
      if (this.used === 8) {
        this.bytes.push(this.cur);
        this.cur = 0;
        this.used = 0;
      }
    }
  }

  unary(q: number): void {
    for (let i = 0; i < q; i++) {
      this.write(1, 1);
    }
    this.write(0, 1);
  }

  finish(): Uint8Array {
    const out = [...this.bytes];
    if (this.used > 0) {
      out.push(this.cur << (8 - this.used));
    }
    return Uint8Array.from(out);
  }
}

class BitReader {
  private readonly bytes: Uint8Array;
  private readonly start: number;
  pos: number;

  constructor(bytes: Uint8Array, start: number, pos: number) {
    this.bytes = bytes;
    this.start = start;
    this.pos = pos;
  }

  bit(): number {
    const byte = this.bytes[this.start + (this.pos >>> 3)];
    if (byte === undefined) {
      throw new RangeError("site table: read past end");
    }
    const b = (byte >>> (7 - (this.pos & 7))) & 1;
    this.pos++;
    return b;
  }

  read(bits: number): number {
    let v = 0;
    for (let i = 0; i < bits; i++) {
      v = v * 2 + this.bit();
    }
    return v;
  }

  unary(): number {
    let q = 0;
    while (this.bit() === 1) {
      q++;
    }
    return q;
  }
}

function riceBits(gaps: readonly number[], k: number): number {
  let total = 0;
  const div = 2 ** k;
  for (const g of gaps) {
    total += Math.floor(g / div) + 1 + k;
  }
  return total;
}

/** Best Rice parameter for these gaps (smallest k on ties, so it is deterministic). */
export function bestRiceK(gaps: readonly number[]): number {
  let best = 0;
  let bestBits = Number.POSITIVE_INFINITY;
  for (let k = 0; k <= 31; k++) {
    const bits = riceBits(gaps, k);
    if (bits < bestBits) {
      best = k;
      bestBits = bits;
    }
  }
  return best;
}

export type EncodeSiteTableOptions = {
  buildDate: number;
  sources: number;
  blockShift?: number;
};

/**
 * Encodes entries into the table format. Entries must have distinct hashes (the
 * builder resolves collisions); they are sorted here.
 */
export function encodeSiteTable(
  entries: readonly SiteTableEntry[],
  options: EncodeSiteTableOptions,
): Uint8Array {
  const blockShift = options.blockShift ?? SITE_TABLE_BLOCK_SHIFT;
  const blockSize = 1 << blockShift;
  const sorted = [...entries].sort((a, b) => a.hash - b.hash);
  for (const e of sorted) {
    if (!Number.isInteger(e.hash) || e.hash < 0 || e.hash > 0xffffffff) {
      throw new RangeError(`bad hash ${e.hash}`);
    }
    if ((e.value & 7) === 0 || e.value > 15) {
      throw new RangeError(`bad value ${e.value}`);
    }
  }
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const gap = (sorted[i] as SiteTableEntry).hash - (sorted[i - 1] as SiteTableEntry).hash;
    if (gap === 0) {
      throw new RangeError("duplicate hash in site table entries");
    }
    if (i % blockSize !== 0) {
      gaps.push(gap - 1);
    }
  }
  const riceK = bestRiceK(gaps);
  const div = 2 ** riceK;
  const blocks = Math.ceil(sorted.length / blockSize);
  const index: Array<[number, number]> = [];
  const writer = new BitWriter();
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i] as SiteTableEntry;
    if (i % blockSize === 0) {
      index.push([e.hash, writer.bitLength]);
    } else {
      const g = e.hash - (sorted[i - 1] as SiteTableEntry).hash - 1;
      writer.unary(Math.floor(g / div));
      writer.write(g % div, riceK);
    }
    writer.write(e.value, 4);
  }
  const data = writer.finish();
  const headerBytes = SITE_TABLE_HEADER_BYTES + blocks * 8;
  const out = new Uint8Array(headerBytes + data.length);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) {
    out[i] = SITE_TABLE_MAGIC.charCodeAt(i);
  }
  out[4] = SITE_TABLE_FORMAT;
  out[5] = riceK;
  out[6] = blockShift;
  out[7] = 0;
  view.setUint32(8, sorted.length, true);
  view.setUint32(12, options.buildDate >>> 0, true);
  view.setUint32(16, options.sources >>> 0, true);
  view.setUint32(20, blocks, true);
  index.forEach(([hash, bit], b) => {
    view.setUint32(SITE_TABLE_HEADER_BYTES + b * 8, hash, true);
    view.setUint32(SITE_TABLE_HEADER_BYTES + b * 8 + 4, bit, true);
  });
  out.set(data, headerBytes);
  return out;
}

/** Parses and validates a table's header; throws on a malformed or unknown table. */
export function decodeSiteTable(bytes: Uint8Array): SiteTable {
  if (bytes.length < SITE_TABLE_HEADER_BYTES) {
    throw new RangeError("site table: too short");
  }
  const magic = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
  if (magic !== SITE_TABLE_MAGIC) {
    throw new RangeError("site table: bad magic");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = bytes[4] ?? 0;
  if (format !== SITE_TABLE_FORMAT) {
    throw new RangeError(`site table: unsupported format ${format}`);
  }
  const riceK = bytes[5] ?? 0;
  const blockShift = bytes[6] ?? 0;
  const count = view.getUint32(8, true);
  const blocks = view.getUint32(20, true);
  if (riceK > 31 || blockShift > 16 || blocks !== Math.ceil(count / (1 << blockShift))) {
    throw new RangeError("site table: inconsistent header");
  }
  const dataStart = SITE_TABLE_HEADER_BYTES + blocks * 8;
  if (bytes.length < dataStart) {
    throw new RangeError("site table: truncated index");
  }
  return {
    format,
    riceK,
    blockShift,
    count,
    buildDate: view.getUint32(12, true),
    sources: view.getUint32(16, true),
    blocks,
    bytes,
    view,
    dataStart,
  };
}

/** Every entry in hash order (tests and tooling; lookups do not need this). */
export function siteTableEntries(table: SiteTable): SiteTableEntry[] {
  const out: SiteTableEntry[] = [];
  for (let b = 0; b < table.blocks; b++) {
    decodeBlock(table, b, (hash, value) => {
      out.push({ hash, value });
      return false;
    });
  }
  return out;
}

/** Decodes block `b`, calling `visit` per entry until it returns true. */
function decodeBlock(
  table: SiteTable,
  b: number,
  visit: (hash: number, value: number) => boolean,
): void {
  const base = SITE_TABLE_HEADER_BYTES + b * 8;
  let hash = table.view.getUint32(base, true);
  const reader = new BitReader(table.bytes, table.dataStart, table.view.getUint32(base + 4, true));
  const size = Math.min(1 << table.blockShift, table.count - (b << table.blockShift));
  const div = 2 ** table.riceK;
  for (let i = 0; i < size; i++) {
    if (i > 0) {
      const q = reader.unary();
      hash += q * div + reader.read(table.riceK) + 1;
    }
    if (visit(hash, reader.read(4))) {
      return;
    }
  }
}

/** The 4-bit value stored for a hash, or 0 when absent. */
export function siteTableValue(table: SiteTable, hash: number): number {
  let lo = 0;
  let hi = table.blocks - 1;
  let block = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const first = table.view.getUint32(SITE_TABLE_HEADER_BYTES + mid * 8, true);
    if (first <= hash) {
      block = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (block < 0) {
    return 0;
  }
  let found = 0;
  decodeBlock(table, block, (h, value) => {
    if (h === hash) {
      found = value;
      return true;
    }
    return h > hash;
  });
  return found;
}

let current: SiteTable | null = null;

/** Installs the table `lookupSite` uses by default (the bundled snapshot or a weekly update). */
export function loadSiteTable(bytes: Uint8Array): SiteTable {
  current = decodeSiteTable(bytes);
  return current;
}

/** The installed table, or null before `loadSiteTable`. */
export function currentSiteTable(): SiteTable | null {
  return current;
}

/**
 * Looks up a URL, hostname or registrable domain in the category table. Pure and
 * local (no network). Returns `{biome: null, confidence: null}` when there is no
 * table, the input is not a web hostname, or the site is not in the table.
 * Not wired into classifySite yet (site sorting S3).
 */
export function lookupSite(domain: string, table: SiteTable | null = current): SiteLookup {
  const none: SiteLookup = { biome: null, confidence: null };
  if (!table) {
    return none;
  }
  const hostname = normalizeHostname(domain);
  if (hostname === null) {
    return none;
  }
  const registrable = registrableDomainOf(hostname);
  if (registrable === null) {
    return none;
  }
  return decodeSiteValue(siteTableValue(table, siteTableHash(registrable)));
}
