import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FIREFOX_DATA_COLLECTION,
  FIREFOX_EXTENSION_ID,
  FIREFOX_MIN_VERSION,
  firefoxRedirectHost,
  toFirefoxManifest,
} from "../build/firefox-manifest.ts";
import { buildAuthorizeUrl } from "../src/auth";
import { buildTurnstileUrl } from "../src/turnstile";

const extensionRoot = fileURLToPath(new URL("..", import.meta.url));
const base = JSON.parse(readFileSync(path.join(extensionRoot, "public/manifest.json"), "utf8"));

// The fixed permission set (rule 3) minus Chrome's sidePanel, which Firefox does not know.
const FIREFOX_PERMISSIONS = ["activeTab", "tabs", "identity", "storage", "alarms", "notifications"];

describe("Firefox manifest (ADR-0032)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: reads arbitrary manifest JSON
  const manifest = toFirefoxManifest(base) as Record<string, any>;

  it("keeps the permission set minus sidePanel, no required host permissions, and optional Sharper sorting", () => {
    expect(manifest.manifest_version).toBe(3);
    expect([...manifest.permissions].sort()).toEqual([...FIREFOX_PERMISSIONS].sort());
    expect(manifest.permissions.length).toBe(base.permissions.length - 1);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_permissions).toEqual(["scripting"]);
    expect(manifest.optional_host_permissions).toEqual(["<all_urls>"]);
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.incognito).toBe("not_allowed");
  });

  it("runs the same background file as an event page and the same panel as a sidebar", () => {
    expect(manifest.background).toEqual({
      scripts: [base.background.service_worker],
      type: base.background.type,
    });
    expect(manifest.background.service_worker).toBeUndefined();
    expect(manifest.sidebar_action.default_panel).toBe(base.side_panel.default_path);
    expect(manifest.sidebar_action.default_title).toBe("Wildweb");
    expect(manifest.side_panel).toBeUndefined();
    expect(manifest.minimum_chrome_version).toBeUndefined();
    expect(manifest.action).toEqual(base.action);
    expect(manifest.version).toBe(base.version);
  });

  it("declares a stable Gecko id, Firefox 140+ and its data collection for AMO", () => {
    expect(manifest.browser_specific_settings.gecko).toEqual({
      id: "wildweb@nordicnode",
      strict_min_version: "140.0",
      data_collection_permissions: {
        required: ["authenticationInfo", "personallyIdentifyingInfo", "browsingActivity"],
      },
    });
    expect(FIREFOX_EXTENSION_ID).toMatch(/^[a-zA-Z0-9-._]*@[a-zA-Z0-9-._]+$/);
    expect(FIREFOX_MIN_VERSION).toBe("140.0");
    expect(FIREFOX_DATA_COLLECTION.required).not.toContain("none");
  });

  it("refuses a base manifest it cannot translate", () => {
    expect(() => toFirefoxManifest({ ...base, manifest_version: 2 })).toThrow(/V3/);
    expect(() => toFirefoxManifest({ ...base, side_panel: undefined })).toThrow(/side_panel/);
    expect(() => toFirefoxManifest({ ...base, background: { scripts: ["a.js"] } })).toThrow(
      /service_worker/,
    );
  });

  it("does not modify the shared Chrome/Edge manifest", () => {
    const copy = structuredClone(base);
    toFirefoxManifest(copy);
    expect(copy).toEqual(base);
  });
});

describe("Firefox sign-in redirects", () => {
  // Firefox's identity.getRedirectURL(path) is https://<sha1(id)>.extensions.allizom.org/<path>.
  const host = firefoxRedirectHost();
  const redirectBase = `https://${host}/`;

  it("derives the redirect host from the Gecko id like Firefox does", () => {
    expect(host).toBe("73441118ccf85890cd13400f9d9d8e1fc715c8b3.extensions.allizom.org");
    expect(firefoxRedirectHost("other@example")).not.toBe(host);
  });

  it("passes Firefox's launchWebAuthFlow redirect_uri check for OAuth and Turnstile", () => {
    // Firefox rejects a flow whose url carries a redirect_uri that does not start with
    // getRedirectURL(). Supabase uses redirect_to, so no redirect_uri may appear there.
    const authorize = new URL(
      buildAuthorizeUrl(
        { supabaseUrl: "https://ref.supabase.test", supabaseAnonKey: "anon" },
        { provider: "github", redirectTo: `${redirectBase}oauth`, codeChallenge: "c" },
      ),
    );
    expect(authorize.searchParams.get("redirect_uri")).toBeNull();
    expect(authorize.searchParams.get("redirect_to")).toBe(`${redirectBase}oauth`);

    const turnstile = new URL(
      buildTurnstileUrl({
        apiUrl: "https://api.wildweb.test",
        redirectUri: `${redirectBase}turnstile`,
        siteKey: "k",
      }),
    );
    expect(turnstile.searchParams.get("redirect_uri")?.startsWith(redirectBase)).toBe(true);
  });
});

function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const full = path.join(dir, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      return statSync(full).isDirectory() ? listFiles(full, rel) : [rel];
    });
}

describe("Firefox build (pnpm build:firefox)", () => {
  let work: string;
  let chromeDir: string;
  let firefoxDir: string;

  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), "wildweb-firefox-"));
    chromeDir = path.join(work, "chrome");
    firefoxDir = path.join(work, "firefox");
    const require = createRequire(path.join(extensionRoot, "package.json"));
    const viteBin = path.join(path.dirname(require.resolve("vite/package.json")), "bin/vite.js");
    const build = (outDir: string, browser: string) =>
      // --bypass-lock: this build writes to a temp dir, and build-safety.test.ts
      // builds extension/dist in parallel; vite's project-wide lock made one of
      // the two fail whenever both started together (ADR-0252).
      execFileSync(
        process.execPath,
        [viteBin, "build", "--outDir", outDir, "--emptyOutDir", "--bypass-lock"],
        {
          cwd: extensionRoot,
          stdio: "pipe",
          env: { ...process.env, WILDWEB_BROWSER: browser },
        },
      );
    build(chromeDir, "chrome");
    build(firefoxDir, "firefox");
  }, 120_000);

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it("ships the same files, byte for byte, as Chrome except manifest.json", () => {
    const files = listFiles(firefoxDir);
    expect(files).toEqual(listFiles(chromeDir));
    for (const page of ["sidepanel.html", "hub.html", "background.js", "manifest.json"]) {
      expect(files).toContain(page);
    }
    for (const rel of files.filter((file) => file !== "manifest.json")) {
      expect(
        readFileSync(path.join(firefoxDir, rel)).equals(readFileSync(path.join(chromeDir, rel))),
        rel,
      ).toBe(true);
    }
    const built = JSON.parse(readFileSync(path.join(firefoxDir, "manifest.json"), "utf8"));
    expect(built).toEqual(toFirefoxManifest(base));
    // The Chrome build still copies the shared manifest verbatim.
    expect(JSON.parse(readFileSync(path.join(chromeDir, "manifest.json"), "utf8"))).toEqual(base);
  });

  it("passes web-ext lint (Mozilla's addons-linter) with no errors", () => {
    // web-ext's package exports hide package.json; its bin lives in node_modules.
    const webExt = path.join(extensionRoot, "node_modules", "web-ext", "bin", "web-ext.js");
    const out = execFileSync(
      process.execPath,
      [webExt, "lint", "--source-dir", firefoxDir, "--output", "json", "--no-config-discovery"],
      { cwd: extensionRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const report = JSON.parse(out) as {
      errors: Array<{ code: string; message: string }>;
      warnings: Array<{ code: string; message: string; file?: string }>;
    };
    expect(report.errors).toEqual([]);
    // Known, reviewed warnings (ADR-0032). Anything new fails the test so it gets looked at.
    const allowed = (warning: { code: string; message: string; file?: string }) =>
      // We target desktop only; data_collection_permissions needs Firefox for Android 142.
      warning.code === "KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION" ||
      // Feature-detected in src/platform.ts; never called in Firefox.
      (warning.code === "UNSUPPORTED_API" && /sidePanel/.test(warning.message)) ||
      // PixiJS (Hub map) writes innerHTML for its accessibility/debug overlay and SVG parsing.
      (warning.code === "UNSAFE_VAR_ASSIGNMENT" && /^chunks\//.test(warning.file ?? ""));
    expect(report.warnings.filter((warning) => !allowed(warning))).toEqual([]);
  }, 180_000);
});
