// Builds the extension for production and writes versioned zips (ADR-0026):
//   dist/wildweb-extension-v<version>.zip                 Edge Add-ons upload (no manifest "key")
//   dist/wildweb-extension-v<version>-chrome-testers.zip  Chrome "Load unpacked" (manifest "key" pins the id)
//   dist/wildweb-extension-v<version>-firefox.zip         Firefox Add-ons (AMO) upload (ADR-0032): the same
//                                                         files with the Firefox manifest
//
// Usage: pnpm package:extension [--allow-unconfigured] [--out-dir <dir>] [--build-dir <dir>] [--env-dir <dir>]
//
// Build-time configuration comes only from the environment, read like Vite does:
// <env-dir>/.env, .env.local, .env.production, .env.production.local, then process.env wins.
// The values are handed to the Vite build explicitly, so the bundle gets exactly what was checked.
//
// Runs with Node 24's built-in TypeScript type stripping (no build step, no dependencies).

import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import {
  FIREFOX_EXTENSION_ID,
  firefoxRedirectHost,
  toFirefoxManifest,
} from "../extension/build/firefox-manifest.ts";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const EXTENSION_ROOT = path.join(REPO_ROOT, "extension");

/** The values the extension reads at build time (extension/src/config.ts). */
export const BUILD_ENV_KEYS = [
  "VITE_SUPABASE_URL",
  "VITE_SUPABASE_ANON_KEY",
  "VITE_API_URL",
  "VITE_TURNSTILE_SITE_KEY",
  // Optional (task #87): which sign-in providers are live, e.g. "github".
  // Carried through even when empty so a stale process value cannot win
  // over .env.production in the Vite build.
  "VITE_AUTH_PROVIDERS",
] as const;

/** Build values a tester build must have; VITE_AUTH_PROVIDERS defaults to both. */
const REQUIRED_BUILD_ENV_KEYS = [
  "VITE_SUPABASE_URL",
  "VITE_SUPABASE_ANON_KEY",
  "VITE_API_URL",
  "VITE_TURNSTILE_SITE_KEY",
] as const;

/** Base64 SPKI public key that pins the Chrome tester build's extension id. Never bundled. */
export const CHROME_KEY_ENV = "WILDWEB_CHROME_EXTENSION_KEY";

export type BuildEnv = Record<(typeof BUILD_ENV_KEYS)[number], string>;

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

/** Minimal dotenv parser: KEY=VALUE, optional `export`, quotes, # comments. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const key = match[1] as string;
    let value = (match[2] ?? "").trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'" || quote === "`") && value.indexOf(quote, 1) > 0) {
      value = value.slice(1, value.indexOf(quote, 1));
    } else {
      const hash = value.search(/\s#/);
      if (hash >= 0) {
        value = value.slice(0, hash).trim();
      }
    }
    out[key] = value;
  }
  return out;
}

/** Same file order as Vite's loadEnv for mode "production"; process.env wins. */
export function loadProductionEnv(
  envDir: string,
  processEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const files = [".env", ".env.local", ".env.production", ".env.production.local"];
  const merged: Record<string, string> = {};
  for (const file of files) {
    const full = path.join(envDir, file);
    if (existsSync(full)) {
      Object.assign(merged, parseDotenv(readFileSync(full, "utf8")));
    }
  }
  for (const [key, value] of Object.entries(processEnv)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged;
}

function decodeJwtRole(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      role?: unknown;
    };
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

export interface EnvCheck {
  env: BuildEnv;
  configured: boolean;
  /** Problems that make this build unfit for testers. */
  problems: string[];
  /** Problems that are never allowed, even with --allow-unconfigured. */
  fatal: string[];
}

export function checkBuildEnv(source: Record<string, string | undefined>): EnvCheck {
  const env = Object.fromEntries(
    BUILD_ENV_KEYS.map((key) => [key, (source[key] ?? "").trim()]),
  ) as BuildEnv;
  const problems: string[] = [];
  const fatal: string[] = [];

  for (const key of REQUIRED_BUILD_ENV_KEYS) {
    if (!env[key]) {
      problems.push(`${key} is not set`);
    }
  }
  const providers = env.VITE_AUTH_PROVIDERS.toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  const unknownProviders = providers.filter(
    (provider) => provider !== "google" && provider !== "github",
  );
  if (unknownProviders.length) {
    problems.push(
      `VITE_AUTH_PROVIDERS names a provider Wildweb does not offer: ${unknownProviders.join(", ")} (use google, github, or both)`,
    );
  }
  for (const key of ["VITE_SUPABASE_URL", "VITE_API_URL"] as const) {
    const value = env[key];
    if (!value) {
      continue;
    }
    let url: URL | null = null;
    try {
      url = new URL(value);
    } catch {
      url = null;
    }
    if (!url) {
      problems.push(`${key} is not a valid URL: ${value}`);
    } else if (url.protocol !== "https:") {
      problems.push(`${key} must use https:// for a tester build (got ${url.protocol}//)`);
    }
  }

  const anon = env.VITE_SUPABASE_ANON_KEY;
  if (anon.startsWith("sb_secret_") || decodeJwtRole(anon) === "service_role") {
    fatal.push(
      "VITE_SUPABASE_ANON_KEY is a Supabase SECRET/service_role key. Use the anon (public) key; " +
        "the service_role key belongs only in the Worker secret SUPABASE_SERVICE_ROLE_KEY.",
    );
  }
  const serviceKey = (source.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (serviceKey && Object.values(env).includes(serviceKey)) {
    fatal.push("A VITE_* value equals SUPABASE_SERVICE_ROLE_KEY; it would ship inside the zip.");
  }

  return { env, configured: problems.length === 0 && fatal.length === 0, problems, fatal };
}

// ---------------------------------------------------------------------------
// Extension id from a public key (Chrome/Edge: sha256 of the SPKI DER, first 32 hex chars, 0-f -> a-p)
// ---------------------------------------------------------------------------

export function extensionIdFromPublicKey(base64SpkiDer: string): string {
  const der = Buffer.from(base64SpkiDer.replace(/\s+/g, ""), "base64");
  // Throws on anything that is not a valid public key.
  createPublicKey({ key: der, format: "der", type: "spki" });
  const hex = createHash("sha256").update(der).digest("hex").slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/** Files that must never ship: source maps, env files, OS junk. */
export function isExcludedFile(relativePath: string): boolean {
  const base = relativePath.split("/").pop() ?? relativePath;
  return (
    base.endsWith(".map") ||
    base === ".env" ||
    base.startsWith(".env.") ||
    base === ".dev.vars" ||
    base.endsWith(".pem") ||
    base === ".DS_Store" ||
    base === "Thumbs.db"
  );
}

function walk(dir: string, prefix = ""): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const full = path.join(dir, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      return statSync(full).isDirectory() ? walk(full, rel) : [rel];
    });
}

/** Every file to ship from a built dist dir, as posix paths relative to it, sorted. */
export function collectFiles(distDir: string): string[] {
  return walk(distDir).filter((rel) => !isExcludedFile(rel));
}

// ---------------------------------------------------------------------------
// Zip (deflate, UTF-8 names, fixed timestamps so the same input gives the same bytes)
// ---------------------------------------------------------------------------

export interface ZipInput {
  name: string;
  data: Buffer;
}

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = (2020 - 1980) * 512 + 1 * 32 + 1; // 2020-01-01

export function createZip(entries: ZipInput[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.data, { level: 9 });
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, compressed);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x0314, 4); // made by: unix, 2.0
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(entry.data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(0, 30); // extra
    header.writeUInt16LE(0, 32); // comment
    header.writeUInt16LE(0, 34); // disk
    header.writeUInt16LE(0, 36); // internal attrs
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
    header.writeUInt32LE(offset, 42);
    central.push(header, name);

    offset += local.length + name.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

/** Reads every entry of a zip written by createZip (or any plain deflate/stored zip). */
export function readZip(zip: Buffer): Map<string, Buffer> {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) {
    throw new Error("Not a zip file (no end-of-central-directory record)");
  }
  const count = zip.readUInt16LE(eocd + 10);
  let pos = zip.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("Corrupt zip central directory");
    }
    const method = zip.readUInt16LE(pos + 10);
    const crc = zip.readUInt32LE(pos + 16);
    const csize = zip.readUInt32LE(pos + 20);
    const nameLen = zip.readUInt16LE(pos + 28);
    const extraLen = zip.readUInt16LE(pos + 30);
    const commentLen = zip.readUInt16LE(pos + 32);
    const localOffset = zip.readUInt32LE(pos + 42);
    const name = zip.toString("utf8", pos + 46, pos + 46 + nameLen);
    const localNameLen = zip.readUInt16LE(localOffset + 26);
    const localExtraLen = zip.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLen + localExtraLen;
    const raw = zip.subarray(start, start + csize);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    if (crc32(data) !== crc) {
      throw new Error(`CRC mismatch for ${name}`);
    }
    out.set(name, data);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Packaging
// ---------------------------------------------------------------------------

export interface PackageOptions {
  outDir: string;
  buildDir: string;
  envDir: string;
  allowUnconfigured: boolean;
  /** Skip the Vite build and package what is already in buildDir (tests). */
  skipBuild?: boolean;
  processEnv?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

export interface PackageResult {
  version: string;
  configured: boolean;
  storeZip: string;
  chromeZip: string | null;
  chromeExtensionId: string | null;
  /** AMO upload: the same files as storeZip with the Firefox manifest (ADR-0032). */
  firefoxZip: string;
  /** Host of Firefox's identity redirect URL for FIREFOX_EXTENSION_ID. */
  firefoxRedirectHost: string;
  files: string[];
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
}

function runViteBuild(buildDir: string, env: BuildEnv, processEnv: Record<string, unknown>): void {
  const require = createRequire(path.join(EXTENSION_ROOT, "package.json"));
  const vitePkgPath = require.resolve("vite/package.json");
  const vitePkg = readJson(vitePkgPath) as { bin?: string | Record<string, string> };
  const binRel = typeof vitePkg.bin === "string" ? vitePkg.bin : vitePkg.bin?.vite;
  if (!binRel) {
    throw new Error("Could not find the vite CLI; run pnpm install first.");
  }
  const viteBin = path.join(path.dirname(vitePkgPath), binRel);
  execFileSync(
    process.execPath,
    [viteBin, "build", "--mode", "production", "--outDir", buildDir, "--emptyOutDir"],
    {
      cwd: EXTENSION_ROOT,
      stdio: "pipe",
      // process.env beats .env files inside Vite, so the bundle gets exactly the checked values.
      env: { ...(processEnv as NodeJS.ProcessEnv), ...env, NODE_ENV: "production" },
    },
  );
}

export function packageExtension(options: PackageOptions): PackageResult {
  const log = options.log ?? (() => {});
  const processEnv = options.processEnv ?? process.env;
  const loaded = loadProductionEnv(options.envDir, processEnv);
  const check = checkBuildEnv(loaded);

  if (check.fatal.length > 0) {
    throw new Error(`Refusing to package:\n  - ${check.fatal.join("\n  - ")}`);
  }
  if (!check.configured && !options.allowUnconfigured) {
    throw new Error(
      "The extension build is not configured for testers:\n  - " +
        check.problems.join("\n  - ") +
        "\nSet these in .env.production at the repo root (see docs/DEPLOY.md, step 5), " +
        "or pass --allow-unconfigured for a build with sign-in switched off.",
    );
  }

  const sourceManifest = readJson(path.join(EXTENSION_ROOT, "public", "manifest.json"));
  const pkg = readJson(path.join(EXTENSION_ROOT, "package.json"));
  const version = String(sourceManifest.version ?? "");
  if (!/^\d+(\.\d+){0,3}$/.test(version)) {
    throw new Error(`extension/public/manifest.json has an invalid version: "${version}"`);
  }
  if (pkg.version !== version) {
    throw new Error(
      `Version mismatch: manifest.json is ${version} but extension/package.json is ${String(pkg.version)}. ` +
        "Bump both together.",
    );
  }

  if (!options.skipBuild) {
    log(`Building extension v${version} (mode production)...`);
    runViteBuild(options.buildDir, check.env, processEnv);
  }

  const files = collectFiles(options.buildDir);
  if (!files.includes("manifest.json")) {
    throw new Error(`${options.buildDir} has no manifest.json; did the build run?`);
  }

  const contents = new Map<string, Buffer>();
  for (const rel of files) {
    const data = readFileSync(path.join(options.buildDir, ...rel.split("/")));
    if (rel.endsWith(".js") && /\/\/[#@]\s*sourceMappingURL=/.test(data.toString("utf8"))) {
      throw new Error(`${rel} references a source map; source maps must not ship.`);
    }
    contents.set(rel, data);
  }

  const serviceKey = (loaded.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (serviceKey) {
    for (const [rel, data] of contents) {
      if (data.includes(serviceKey)) {
        throw new Error(`${rel} contains SUPABASE_SERVICE_ROLE_KEY. Do not ship it.`);
      }
    }
  }
  if (check.configured && !options.skipBuild) {
    const bundle = [...contents.entries()]
      .filter(([rel]) => rel.endsWith(".js"))
      .map(([, data]) => data.toString("utf8"))
      .join("\n");
    if (!bundle.includes(check.env.VITE_API_URL.replace(/\/+$/, ""))) {
      throw new Error(
        "The built bundle does not contain VITE_API_URL; the build env was not applied.",
      );
    }
  }

  const manifest = JSON.parse((contents.get("manifest.json") as Buffer).toString("utf8")) as Record<
    string,
    unknown
  >;
  if (manifest.version !== version) {
    throw new Error("Built manifest.json version differs from the source manifest.");
  }
  if ("key" in manifest || "update_url" in manifest) {
    throw new Error('manifest.json must not contain "key" or "update_url" (Edge rejects them).');
  }

  mkdirSync(options.outDir, { recursive: true });
  const suffix = check.configured ? "" : "-unconfigured";
  const toEntries = (map: Map<string, Buffer>): ZipInput[] =>
    [...map.entries()].map(([name, data]) => ({ name, data }));

  const storeZip = path.join(options.outDir, `wildweb-extension-v${version}${suffix}.zip`);
  writeFileSync(storeZip, createZip(toEntries(contents)));
  log(`Wrote ${path.relative(REPO_ROOT, storeZip) || storeZip} (Edge Add-ons upload)`);

  let chromeZip: string | null = null;
  let chromeExtensionId: string | null = null;
  const chromeKey = (loaded[CHROME_KEY_ENV] ?? "").replace(/\s+/g, "");
  if (chromeKey) {
    try {
      chromeExtensionId = extensionIdFromPublicKey(chromeKey);
    } catch {
      throw new Error(
        `${CHROME_KEY_ENV} is not a valid base64 public key. Run pnpm extension:key to print it.`,
      );
    }
    const chromeContents = new Map(contents);
    chromeContents.set(
      "manifest.json",
      Buffer.from(`${JSON.stringify({ ...manifest, key: chromeKey }, null, 2)}\n`, "utf8"),
    );
    chromeZip = path.join(
      options.outDir,
      `wildweb-extension-v${version}${suffix}-chrome-testers.zip`,
    );
    writeFileSync(chromeZip, createZip(toEntries(chromeContents)));
    log(
      `Wrote ${path.relative(REPO_ROOT, chromeZip) || chromeZip} (Chrome load-unpacked, extension id ${chromeExtensionId})`,
    );
  } else {
    log(
      `Skipped the Chrome tester zip: ${CHROME_KEY_ENV} is not set. Without it every tester gets a ` +
        "different extension id and sign-in fails. Run pnpm extension:key (docs/DEPLOY.md, step 5).",
    );
  }

  // Firefox: identical files, manifest translated from the one just checked (ADR-0032).
  const firefoxManifest = toFirefoxManifest(manifest);
  const firefoxContents = new Map(contents);
  firefoxContents.set(
    "manifest.json",
    Buffer.from(`${JSON.stringify(firefoxManifest, null, 2)}\n`, "utf8"),
  );
  const firefoxZip = path.join(
    options.outDir,
    `wildweb-extension-v${version}${suffix}-firefox.zip`,
  );
  writeFileSync(firefoxZip, createZip(toEntries(firefoxContents)));
  const redirectHost = firefoxRedirectHost(FIREFOX_EXTENSION_ID);
  log(
    `Wrote ${path.relative(REPO_ROOT, firefoxZip) || firefoxZip} (Firefox Add-ons upload, add-on id ` +
      `${FIREFOX_EXTENSION_ID}, sign-in redirect https://${redirectHost}/)`,
  );

  // Self-check: what we wrote reads back with manifest.json at the root.
  for (const zipPath of [storeZip, chromeZip, firefoxZip]) {
    if (zipPath && !readZip(readFileSync(zipPath)).has("manifest.json")) {
      throw new Error(`${zipPath} has no manifest.json at its root`);
    }
  }
  if (!check.configured) {
    log(
      "WARNING: unconfigured build. Sign-in is switched off in this zip; do not give it to testers.",
    );
  }

  return {
    version,
    configured: check.configured,
    storeZip,
    chromeZip,
    chromeExtensionId,
    firefoxZip,
    firefoxRedirectHost: redirectHost,
    files,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function parseArgs(argv: string[]): PackageOptions {
  const options: PackageOptions = {
    outDir: path.join(REPO_ROOT, "dist"),
    buildDir: path.join(EXTENSION_ROOT, "dist"),
    envDir: REPO_ROOT,
    allowUnconfigured: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[++i];
      if (!value) {
        throw new Error(`${arg} needs a value`);
      }
      return path.resolve(value);
    };
    if (arg === "--allow-unconfigured") {
      options.allowUnconfigured = true;
    } else if (arg === "--out-dir") {
      options.outDir = next();
    } else if (arg === "--build-dir") {
      options.buildDir = next();
    } else if (arg === "--env-dir") {
      options.envDir = next();
    } else if (arg === "--") {
      // pnpm passes a separator through; ignore it.
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  try {
    const result = packageExtension({ ...parseArgs(process.argv.slice(2)), log: console.log });
    console.log(`Done: ${result.files.length} files, version ${result.version}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
