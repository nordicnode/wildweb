import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkBuildEnv,
  isExcludedFile,
  packageExtension,
  parseDotenv,
  readZip,
} from "../../scripts/package-extension.ts";
import { toFirefoxManifest } from "../build/firefox-manifest.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const script = path.join(repoRoot, "scripts", "package-extension.ts");
const sourceManifest = JSON.parse(
  readFileSync(path.join(repoRoot, "extension", "public", "manifest.json"), "utf8"),
);
const version: string = sourceManifest.version;

const CONFIGURED_ENV = {
  VITE_SUPABASE_URL: "https://project-ref.supabase.co",
  VITE_SUPABASE_ANON_KEY: "anon-public-key-for-tests",
  VITE_API_URL: "https://wildweb-server.tests.workers.dev",
  VITE_TURNSTILE_SITE_KEY: "0x4AAAAAAAtestsitekey",
};
const SERVICE_ROLE = "service-role-secret-that-must-never-ship";

let work: string;

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      !key.startsWith("VITE_") &&
      !key.startsWith("WILDWEB_") &&
      key !== "SUPABASE_SERVICE_ROLE_KEY"
    ) {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}

function runCli(name: string, args: string[], env: NodeJS.ProcessEnv): string {
  const outDir = path.join(work, name, "out");
  const emptyEnvDir = path.join(work, name, "env");
  mkdirSync(emptyEnvDir, { recursive: true });
  execFileSync(
    process.execPath,
    [
      script,
      "--out-dir",
      outDir,
      "--build-dir",
      path.join(work, name, "build"),
      "--env-dir",
      emptyEnvDir,
      ...args,
    ],
    { cwd: repoRoot, env, stdio: "pipe" },
  );
  return outDir;
}

function fakeJwt(payload: object): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part(payload)}.signature`;
}

beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), "wildweb-package-"));
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("pnpm package:extension (real build)", () => {
  it("writes a versioned zip with manifest.json at its root and no source maps or .env", () => {
    const outDir = runCli("unconfigured", ["--allow-unconfigured"], cleanEnv());
    expect(readdirSync(outDir).sort()).toEqual([
      `wildweb-extension-v${version}-unconfigured-firefox.zip`,
      `wildweb-extension-v${version}-unconfigured.zip`,
    ]);

    const entries = readZip(
      readFileSync(path.join(outDir, `wildweb-extension-v${version}-unconfigured.zip`)),
    );
    const names = [...entries.keys()];
    expect(names).toContain("manifest.json");
    expect(names).toContain("background.js");
    expect(names).toContain("sidepanel.html");
    expect(names.some((name) => name.endsWith(".map"))).toBe(false);
    expect(names.some((name) => /(^|\/)\.env/.test(name))).toBe(false);
    expect(names.every((name) => !name.startsWith("/") && !name.startsWith("dist/"))).toBe(true);

    const manifest = JSON.parse((entries.get("manifest.json") as Buffer).toString("utf8"));
    expect(manifest).toEqual(sourceManifest);
    expect(manifest.key).toBeUndefined();

    // ADR-0032: the Firefox zip has exactly the same files; only manifest.json differs.
    const firefox = readZip(
      readFileSync(path.join(outDir, `wildweb-extension-v${version}-unconfigured-firefox.zip`)),
    );
    expect([...firefox.keys()].sort()).toEqual([...entries.keys()].sort());
    for (const [name, data] of entries) {
      if (name !== "manifest.json") {
        expect((firefox.get(name) as Buffer).equals(data), name).toBe(true);
      }
    }
    const firefoxManifest = JSON.parse((firefox.get("manifest.json") as Buffer).toString("utf8"));
    expect(firefoxManifest).toEqual(toFirefoxManifest(sourceManifest));
  }, 90_000);

  it("refuses to package a tester build without its build-time configuration", () => {
    expect(() => runCli("missing", [], cleanEnv())).toThrow();
  }, 30_000);

  it("bakes the VITE_* values into the bundle and nothing server-side", () => {
    const outDir = runCli(
      "configured",
      [],
      cleanEnv({
        ...CONFIGURED_ENV,
        SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE,
        GAME_SEED: "seed-x9",
      }),
    );
    const zipName = `wildweb-extension-v${version}.zip`;
    expect(readdirSync(outDir).sort()).toEqual([
      `wildweb-extension-v${version}-firefox.zip`,
      zipName,
    ]);
    const entries = readZip(readFileSync(path.join(outDir, zipName)));
    const bundle = [...entries.entries()]
      .filter(([name]) => /\.(js|html|json)$/.test(name))
      .map(([, data]) => data.toString("utf8"))
      .join("\n");
    for (const value of Object.values(CONFIGURED_ENV)) {
      expect(bundle).toContain(value);
    }
    expect(bundle).not.toContain(SERVICE_ROLE);
    expect(bundle).not.toContain("seed-x9");
  }, 90_000);
});

describe("packageExtension (prebuilt folder)", () => {
  function fakeDist(name: string, extra: Record<string, string> = {}): string {
    const dir = path.join(work, name, "dist");
    const files: Record<string, string> = {
      "manifest.json": JSON.stringify(sourceManifest),
      "background.js": "console.log('bg');\n",
      "sidepanel.html": "<!doctype html>",
      "chunks/a.js": "export const a = 1;\n",
      ...extra,
    };
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, ...rel.split("/"));
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    return dir;
  }

  function pack(name: string, buildDir: string, processEnv: Record<string, string> = {}) {
    return packageExtension({
      outDir: path.join(work, name, "out"),
      buildDir,
      envDir: path.join(work, name, "no-env"),
      allowUnconfigured: true,
      skipBuild: true,
      processEnv,
    });
  }

  it("leaves out source maps, env files and keys wherever they are", () => {
    const dir = fakeDist("excluded", {
      "background.js.map": "{}",
      "chunks/a.js.map": "{}",
      ".env": "VITE_API_URL=x",
      ".env.production": "SUPABASE_SERVICE_ROLE_KEY=x",
      "chunks/.env.local": "x",
      "key.pem": "-----BEGIN PRIVATE KEY-----",
    });
    const result = pack("excluded", dir);
    expect(result.files).toEqual([
      "background.js",
      "chunks/a.js",
      "manifest.json",
      "sidepanel.html",
    ]);
    expect([...readZip(readFileSync(result.storeZip)).keys()].sort()).toEqual(result.files);
    expect([...readZip(readFileSync(result.firefoxZip)).keys()].sort()).toEqual(result.files);
    expect(
      result.firefoxZip.endsWith(`wildweb-extension-v${version}-unconfigured-firefox.zip`),
    ).toBe(true);
    expect(result.firefoxRedirectHost).toMatch(/^[0-9a-f]{40}\.extensions\.allizom\.org$/);
  });

  it("refuses a bundle that still points at a source map", () => {
    const dir = fakeDist("sourcemap-comment", {
      "background.js": "console.log(1);\n//# sourceMappingURL=background.js.map\n",
    });
    expect(() => pack("sourcemap-comment", dir)).toThrow(/source map/);
  });

  it("refuses a bundle that contains the service-role key", () => {
    const dir = fakeDist("leak", { "chunks/a.js": `const k = "${SERVICE_ROLE}";` });
    expect(() => pack("leak", dir, { SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE })).toThrow(
      /SUPABASE_SERVICE_ROLE_KEY/,
    );
  });

  it("refuses a manifest with a pinned key in the store zip", () => {
    const dir = fakeDist("pinned", {
      "manifest.json": JSON.stringify({ ...sourceManifest, key: "abc" }),
    });
    expect(() => pack("pinned", dir)).toThrow(/key/);
  });

  it("writes a Chrome tester zip only when a valid public key is configured", () => {
    const dir = fakeDist("chrome");
    expect(pack("chrome-none", dir).chromeZip).toBeNull();
    expect(() => pack("chrome-bad", dir, { WILDWEB_CHROME_EXTENSION_KEY: "bm90IGEga2V5" })).toThrow(
      /not a valid/,
    );
  });
});

describe("build env checks", () => {
  it("accepts a complete https configuration", () => {
    const check = checkBuildEnv(CONFIGURED_ENV);
    expect(check.configured).toBe(true);
    expect(check.problems).toEqual([]);
  });

  it("carries VITE_AUTH_PROVIDERS through, optional but validated (task #87)", () => {
    const githubOnly = checkBuildEnv({ ...CONFIGURED_ENV, VITE_AUTH_PROVIDERS: "github" });
    expect(githubOnly.configured).toBe(true);
    expect(githubOnly.env.VITE_AUTH_PROVIDERS).toBe("github");

    const unset = checkBuildEnv(CONFIGURED_ENV);
    expect(unset.configured).toBe(true);
    expect(unset.env.VITE_AUTH_PROVIDERS).toBe("");

    const typo = checkBuildEnv({ ...CONFIGURED_ENV, VITE_AUTH_PROVIDERS: "githb" });
    expect(typo.configured).toBe(false);
    expect(typo.problems.join("\n")).toMatch(/VITE_AUTH_PROVIDERS/);
  });

  it("flags missing values and plain http", () => {
    const check = checkBuildEnv({ ...CONFIGURED_ENV, VITE_API_URL: "http://127.0.0.1:8787" });
    expect(check.configured).toBe(false);
    expect(check.problems.join("\n")).toMatch(/VITE_API_URL must use https/);
    expect(checkBuildEnv({}).problems).toHaveLength(4);
  });

  it("never lets a Supabase secret or service_role key be used as the anon key", () => {
    for (const key of [fakeJwt({ role: "service_role" }), "sb_secret_abc123"]) {
      const check = checkBuildEnv({ ...CONFIGURED_ENV, VITE_SUPABASE_ANON_KEY: key });
      expect(check.fatal).toHaveLength(1);
      expect(check.configured).toBe(false);
    }
    expect(
      checkBuildEnv({ ...CONFIGURED_ENV, VITE_SUPABASE_ANON_KEY: fakeJwt({ role: "anon" }) }).fatal,
    ).toEqual([]);
    expect(() =>
      packageExtension({
        outDir: path.join(work, "fatal", "out"),
        buildDir: path.join(work, "fatal", "build"),
        envDir: path.join(work, "fatal", "env"),
        allowUnconfigured: true,
        skipBuild: true,
        processEnv: { VITE_SUPABASE_ANON_KEY: "sb_secret_abc" },
      }),
    ).toThrow(/SECRET/);
  });

  it("parses .env files like Vite for simple KEY=VALUE lines", () => {
    expect(
      parseDotenv(
        '# comment\nVITE_A=one\nexport VITE_B="two # not a comment"\nVITE_C=three # comment\n\nbad line\n',
      ),
    ).toEqual({ VITE_A: "one", VITE_B: "two # not a comment", VITE_C: "three" });
  });

  it("classifies files that must never ship", () => {
    for (const name of [
      "a.js.map",
      ".env",
      ".env.production",
      "x/.env.local",
      "k.pem",
      ".DS_Store",
    ]) {
      expect(isExcludedFile(name), name).toBe(true);
    }
    for (const name of ["manifest.json", "background.js", "environment.js", "chunks/env-abc.js"]) {
      expect(isExcludedFile(name), name).toBe(false);
    }
  });
});

describe("extension sources", () => {
  it("hard-code no server or Supabase URL: they come only from VITE_* at build time", () => {
    const srcDir = path.join(repoRoot, "extension", "src");
    const sources = readdirSync(srcDir).filter((file) => /\.(ts|html)$/.test(file));
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) {
      const text = readFileSync(path.join(srcDir, file), "utf8");
      // Narrow allow-list: about-credits.ts alone may hard-code the public
      // credit/licence pages it links to (Creative Commons, IMO, NOAA SWPC),
      // and onboarding.ts alone the three public "pick a site to start"
      // links (Wikipedia, BBC News, YouTube) a new player may choose to
      // open. These are player-facing links, not service endpoints;
      // stripping only those known hosts keeps the guard intact for any
      // other URL in those files and for every other source file.
      const scannable =
        file === "about-credits.ts"
          ? text.replace(
              /https:\/\/(?:creativecommons\.org|www\.imo\.net|www\.swpc\.noaa\.gov)\//g,
              "",
            )
          : file === "onboarding.ts"
            ? text.replace(
                /https:\/\/(?:en\.wikipedia\.org|www\.bbc\.com|www\.youtube\.com)\//g,
                "",
              )
            : text;
      expect(scannable, file).not.toMatch(/["'`]https?:\/\/[^"'`]/);
      expect(text, file).not.toMatch(/supabase\.co|workers\.dev/);
    }
    const config = readFileSync(path.join(srcDir, "config.ts"), "utf8");
    expect(config).toContain("import.meta.env");
  });
});
