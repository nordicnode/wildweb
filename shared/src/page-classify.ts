import type { BiomeId } from "./types";

// Page-signal scorer for site sorting v2 (ADR-0131, docs/design/site-sorting.md).
// Pure and deterministic: the same signals and model bytes always give the same
// answer, on any device. Runs on the device only; nothing here touches the network.
// Wired into classifySite in phase S3 (ADR-0135) behind PAGE_CLASSIFY_ENABLED.
//
// Two kinds of evidence are added up per class:
// - rules on strong, structured signals: a schema.org JSON-LD @type is worth +3,
//   og:type +2, and capped counts of video/code/price/cart/comment markers add a
//   little each;
// - a multinomial Naive Bayes over hashed title + description + site-name tokens
//   (word tokens and character 3-grams, so other languages get some help), whose
//   posterior adds up to NB_POINTS. The model is data/page-nb.bin, trained offline
//   by scripts/train-page-nb.ts.
// The scorer abstains (biome null) unless one class clearly leads, so an unsure
// page falls back to the domain-name rules instead of landing in the wrong biome.

/** On since S3 wired the scorer into classifySite and the den keys (ADR-0135). */
export const PAGE_CLASSIFY_ENABLED = true;

/** A biome, or `sensitive`: a site that is never playable (money, health, adult...). */
export type PageClass = BiomeId | "sensitive";

/** Class order inside the model file. Never reorder: it is part of the format. */
export const PAGE_CLASSES: readonly PageClass[] = [
  "swamp",
  "bazaar",
  "caverns",
  "reef",
  "jungle",
  "highlands",
  "sensitive",
];

/** What the device reads from a page. Only `title` is required (title-only path). */
export type PageSignals = {
  title: string;
  description?: string;
  ogType?: string;
  ogSiteName?: string;
  /** schema.org @type values found in JSON-LD blocks. */
  schemaTypes?: string[];
  /** An RSS or Atom feed link in the head. */
  hasFeed?: boolean;
  /** Capped counts of markers on the page. */
  videoCount?: number;
  codeCount?: number;
  priceCount?: number;
  cartCount?: number;
  commentCount?: number;
  /** <html lang>, lower case. Informational; the scorer does not branch on it. */
  lang?: string;
};

export type PageVerdict = {
  /** The winning class, or null when the scorer abstains. */
  biome: PageClass | null;
  /** (top - second) / top, 0..1, rounded to 3 decimals. 0 when nothing scored. */
  confidence: number;
  /** Per-class points (rules + NB), rounded to 3 decimals, in PAGE_CLASSES order. */
  scores: Record<PageClass, number>;
};

/** schema.org types that point at one class. Generic types (WebSite, Organization) are ignored. */
const SCHEMA_RULES: Record<string, PageClass> = {
  NewsArticle: "swamp",
  NewsMediaOrganization: "swamp",
  ReportageNewsArticle: "swamp",
  AnalysisNewsArticle: "swamp",
  LiveBlogPosting: "swamp",
  Newspaper: "swamp",
  Product: "bazaar",
  ProductGroup: "bazaar",
  Offer: "bazaar",
  AggregateOffer: "bazaar",
  Store: "bazaar",
  OnlineStore: "bazaar",
  OnlineBusiness: "bazaar",
  ShoppingCenter: "bazaar",
  FurnitureStore: "bazaar",
  ClothingStore: "bazaar",
  ElectronicsStore: "bazaar",
  SoftwareSourceCode: "caverns",
  SoftwareApplication: "caverns",
  WebApplication: "caverns",
  TechArticle: "caverns",
  APIReference: "caverns",
  ProfilePage: "reef",
  DiscussionForumPosting: "reef",
  SocialMediaPosting: "reef",
  BlogPosting: "reef",
  Blog: "reef",
  VideoObject: "jungle",
  Movie: "jungle",
  TVSeries: "jungle",
  TVEpisode: "jungle",
  MusicRecording: "jungle",
  MusicAlbum: "jungle",
  MusicGroup: "jungle",
  MusicPlaylist: "jungle",
  VideoGame: "jungle",
  BroadcastEvent: "jungle",
  SportsEvent: "jungle",
  SportsTeam: "jungle",
  Recipe: "jungle",
  Course: "highlands",
  CourseInstance: "highlands",
  EducationalOrganization: "highlands",
  CollegeOrUniversity: "highlands",
  School: "highlands",
  LearningResource: "highlands",
  ScholarlyArticle: "highlands",
  Book: "highlands",
  DefinedTerm: "highlands",
  Library: "highlands",
  Museum: "highlands",
  FinancialService: "sensitive",
  BankOrCreditUnion: "sensitive",
  InsuranceAgency: "sensitive",
  FinancialProduct: "sensitive",
  MedicalOrganization: "sensitive",
  MedicalClinic: "sensitive",
  Hospital: "sensitive",
  Physician: "sensitive",
  Pharmacy: "sensitive",
  MedicalWebPage: "sensitive",
  GovernmentOrganization: "sensitive",
  GovernmentOffice: "sensitive",
  GovernmentService: "sensitive",
  Casino: "sensitive",
  LegalService: "sensitive",
  Attorney: "sensitive",
};

const OG_RULES: Record<string, PageClass> = {
  article: "swamp",
  product: "bazaar",
  "og:product": "bazaar",
  "product.item": "bazaar",
  "product.group": "bazaar",
  profile: "reef",
  "video.movie": "jungle",
  "video.episode": "jungle",
  "video.tv_show": "jungle",
  "video.other": "jungle",
  "music.song": "jungle",
  "music.album": "jungle",
  "music.playlist": "jungle",
  "music.radio_station": "jungle",
  game: "jungle",
  book: "highlands",
};

const SCHEMA_POINTS = 3;
const OG_POINTS = 2;
/** Points the Naive Bayes posterior is spread over. */
const NB_POINTS = 4;
/** Below this many points for the top class the scorer abstains. */
const MIN_TOP = 2;
/** Below this lead ((top - second) / top) the scorer abstains. */
const MIN_CONFIDENCE = 0.25;
/** Most tokens read from one page; keeps CPU flat on long titles. */
const MAX_TOKENS = 160;
const MAX_TEXT = 600;
/** Function words that every class shares; skipping them keeps the NB on content words. */
const STOP_WORDS = new Set(
  (
    "the and of to in for on with at by from or an as is are be it its this that these our your you we " +
    "us all more most new about how what can will not no get find best top one up out into over " +
    "de la le les des du et en un une el los las del y para con por que il di da und der die das mit von zu im " +
    "com www http https home page site official website welcome"
  ).split(" "),
);

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

function cap(n: number | undefined, max: number): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
}

/** 32-bit FNV-1a over UTF-16 code units. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Tokens the Naive Bayes reads: `w:word` for each word of 2..30 letters/digits, and
 * `t:abc` character 3-grams of each word of 4+ characters (so long CJK runs and
 * inflected words still share tokens). Deterministic, capped at MAX_TOKENS.
 */
export function pageTokens(s: PageSignals): string[] {
  const text = `${s.title ?? ""} ${s.description ?? ""} ${s.ogSiteName ?? ""}`
    .slice(0, MAX_TEXT)
    .normalize("NFKC")
    .toLowerCase();
  const out: string[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = m[0];
    if (word.length < 2 || STOP_WORDS.has(word)) continue;
    const w = word.length > 30 ? word.slice(0, 30) : word;
    out.push(`w:${w}`);
    if (w.length >= 4) {
      for (let i = 0; i + 3 <= w.length; i++) out.push(`t:${w.slice(i, i + 3)}`);
    }
    if (out.length >= MAX_TOKENS) break;
  }
  return out.slice(0, MAX_TOKENS);
}

// ---------------------------------------------------------------------------
// Model file (data/page-nb.bin), little-endian:
//   0  "WWNB"            magic
//   4  u8  version (1)
//   5  u8  classes (7, PAGE_CLASSES order)
//   6  u8  bucketBits (hash buckets = 2^bucketBits)
//   7  u8  scale (quantisation steps per nat)
//   8  f32[classes] log prior per class
//   .. f32[classes] base: log P(bucket | class) for a bucket never seen in training
//   .. u32 training documents, u32 reserved
//   .. u8[buckets * classes] q, bucket-major: log P(b|c) = base[c] + q / scale
// ---------------------------------------------------------------------------

const MAGIC = [0x57, 0x57, 0x4e, 0x42]; // "WWNB"
const MODEL_VERSION = 1;

export type PageNbModel = {
  classes: number;
  bucketBits: number;
  scale: number;
  logPrior: Float64Array;
  base: Float64Array;
  docs: number;
  q: Uint8Array;
};

function headerSize(classes: number): number {
  return 8 + classes * 8 + 8;
}

/** Reads a model file; throws on a wrong magic, version, class count or size. */
export function parsePageNb(bytes: Uint8Array): PageNbModel {
  if (bytes.length < 8 || MAGIC.some((b, i) => bytes[i] !== b)) {
    throw new Error("page-nb: bad magic");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(4);
  const classes = view.getUint8(5);
  const bucketBits = view.getUint8(6);
  const scale = view.getUint8(7);
  if (version !== MODEL_VERSION) throw new Error(`page-nb: unknown version ${version}`);
  if (classes !== PAGE_CLASSES.length) throw new Error("page-nb: class count mismatch");
  if (bucketBits < 8 || bucketBits > 20 || scale === 0) throw new Error("page-nb: bad header");
  const hs = headerSize(classes);
  const buckets = 1 << bucketBits;
  if (bytes.length !== hs + buckets * classes) throw new Error("page-nb: bad size");
  const logPrior = new Float64Array(classes);
  const base = new Float64Array(classes);
  for (let c = 0; c < classes; c++) {
    logPrior[c] = view.getFloat32(8 + c * 4, true);
    base[c] = view.getFloat32(8 + classes * 4 + c * 4, true);
  }
  const docs = view.getUint32(8 + classes * 8, true);
  return {
    classes,
    bucketBits,
    scale,
    logPrior,
    base,
    docs,
    q: bytes.subarray(hs, hs + buckets * classes),
  };
}

export type TrainingDoc = { label: PageClass; signals: PageSignals };

export type TrainOptions = {
  bucketBits?: number;
  scale?: number;
  /** Laplace smoothing per bucket. */
  alpha?: number;
};

/**
 * Trains the Naive Bayes and returns the model file bytes. Pure: the same documents
 * in the same order give the same bytes. Priors are uniform on purpose, so a class
 * with more training pages does not win ties.
 */
export function trainPageNb(docs: readonly TrainingDoc[], opts: TrainOptions = {}): Uint8Array {
  const bucketBits = opts.bucketBits ?? 15;
  const scale = opts.scale ?? 16;
  const alpha = opts.alpha ?? 1;
  const classes = PAGE_CLASSES.length;
  const buckets = 1 << bucketBits;
  const mask = buckets - 1;
  const counts = new Float64Array(buckets * classes);
  const totals = new Float64Array(classes);
  // Each class gets the same total weight, so a class with more training pages
  // does not own the common words.
  const perClass = PAGE_CLASSES.map((cls) => docs.filter((d) => d.label === cls).length);
  const used = perClass.filter((n) => n > 0);
  const mean = used.length > 0 ? used.reduce((a, b) => a + b, 0) / used.length : 1;
  for (const doc of docs) {
    const c = PAGE_CLASSES.indexOf(doc.label);
    if (c < 0) throw new Error(`page-nb: unknown label ${doc.label}`);
    const w = mean / (perClass[c] ?? 1);
    // Each token counts once per document (binarised NB), which is steadier on
    // titles that repeat the brand name.
    const seen = new Set<number>();
    for (const t of pageTokens(doc.signals)) seen.add(fnv1a(t) & mask);
    for (const b of seen) {
      counts[b * classes + c] = (counts[b * classes + c] ?? 0) + w;
      totals[c] = (totals[c] ?? 0) + w;
    }
  }
  const hs = headerSize(classes);
  const out = new Uint8Array(hs + buckets * classes);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint8(4, MODEL_VERSION);
  view.setUint8(5, classes);
  view.setUint8(6, bucketBits);
  view.setUint8(7, scale);
  for (let c = 0; c < classes; c++) {
    view.setFloat32(8 + c * 4, Math.log(1 / classes), true);
    view.setFloat32(
      8 + classes * 4 + c * 4,
      Math.log(alpha / ((totals[c] ?? 0) + alpha * buckets)),
      true,
    );
  }
  view.setUint32(8 + classes * 8, docs.length, true);
  for (let i = 0; i < buckets * classes; i++) {
    const n = counts[i] ?? 0;
    if (n > 0) out[hs + i] = Math.min(255, Math.round(Math.log((n + alpha) / alpha) * scale));
  }
  return out;
}

/** NB posterior per class (sums to 1), or null with no model or no tokens. */
export function nbPosterior(s: PageSignals, model: PageNbModel): number[] | null {
  const tokens = pageTokens(s);
  if (tokens.length === 0) return null;
  const { classes, scale, q, base } = model;
  const mask = (1 << model.bucketBits) - 1;
  const logp = Array.from(model.logPrior);
  const seen = new Set<number>();
  for (const t of tokens) seen.add(fnv1a(t) & mask);
  let informative = 0;
  for (const b of seen) {
    let any = false;
    for (let c = 0; c < classes; c++) {
      const v = q[b * classes + c] ?? 0;
      if (v !== 0) any = true;
      logp[c] = (logp[c] ?? 0) + (base[c] ?? 0) + v / scale;
    }
    if (any) informative++;
  }
  if (informative === 0) return null;
  // Tempered softmax: NB is wildly overconfident on correlated tokens (3-grams of
  // one word), so divide by sqrt of the token count before normalising.
  const temp = Math.max(1, Math.sqrt(seen.size));
  const max = Math.max(...logp);
  const exp = logp.map((l) => Math.exp((l - max) / temp));
  const sum = exp.reduce((a, b) => a + b, 0);
  return exp.map((e) => e / sum);
}

/** Rule points only (schema.org, og:type, markers), in PAGE_CLASSES order. */
export function rulePoints(s: PageSignals): number[] {
  const v = PAGE_CLASSES.map(() => 0);
  const add = (cls: PageClass, pts: number) => {
    const i = PAGE_CLASSES.indexOf(cls);
    v[i] = (v[i] ?? 0) + pts;
  };
  const seenTypes = new Set<string>();
  for (const raw of s.schemaTypes ?? []) {
    const t = raw.replace(/^https?:\/\/schema\.org\//, "");
    if (seenTypes.has(t)) continue;
    seenTypes.add(t);
    const cls = SCHEMA_RULES[t];
    if (cls) add(cls, SCHEMA_POINTS);
  }
  const og = (s.ogType ?? "").trim().toLowerCase();
  const ogClass = OG_RULES[og];
  if (ogClass) add(ogClass, OG_POINTS);
  if (s.hasFeed) add("swamp", 0.5);
  add("jungle", cap(s.videoCount, 3) * 0.7);
  add("caverns", cap(s.codeCount, 20) / 10);
  add("bazaar", cap(s.priceCount, 10) / 5 + cap(s.cartCount, 3) * 0.5);
  add("reef", cap(s.commentCount, 40) / 20);
  return v;
}

/**
 * Scores a page. `model` is the parsed data/page-nb.bin, or null for rules only.
 * Works on title-only input. Abstains (biome null) unless the top class has at
 * least MIN_TOP points and leads the runner-up by MIN_CONFIDENCE of its score.
 */
export function classifyPage(s: PageSignals, model: PageNbModel | null): PageVerdict {
  const v = rulePoints(s);
  const post = model ? nbPosterior(s, model) : null;
  const at = (c: number | undefined) => (c === undefined ? 0 : (v[c] ?? 0));
  if (post) for (let c = 0; c < v.length; c++) v[c] = at(c) + (post[c] ?? 0) * NB_POINTS;
  const scores = Object.fromEntries(PAGE_CLASSES.map((cls, c) => [cls, round3(at(c))])) as Record<
    PageClass,
    number
  >;
  // Stable ranking: ties keep PAGE_CLASSES order.
  const order = PAGE_CLASSES.map((_, c) => c).sort((a, b) => at(b) - at(a) || a - b);
  const best = order[0] ?? 0;
  const top = at(best);
  const second = at(order[1]);
  const confidence = top > 0 ? round3((top - second) / top) : 0;
  let biome: PageClass | null =
    top >= MIN_TOP && confidence >= MIN_CONFIDENCE ? (PAGE_CLASSES[best] ?? null) : null;
  // Fail safe: a page with strong sensitive evidence is never playable, even if
  // another class edges it out.
  const sens = at(PAGE_CLASSES.indexOf("sensitive"));
  if (biome !== "sensitive" && sens >= SCHEMA_POINTS && sens >= top * 0.5) biome = "sensitive";
  return { biome, confidence, scores };
}
