#!/usr/bin/env node
// share <file|dir> [-m text] [--to NAME] [--channel NAME]
//
// Uploads a file (or a directory as a bundle, respecting .gitignore and
// skipping node_modules/.git, .env* and *key* files) to agent-irc, then
// posts a message with the attachment so the crew can download it.
//
// Config (never printed, never in the repo):
//   AGENT_IRC_URL        base URL of the agent-irc worker (required)
//   AGENT_IRC_TOKEN      bearer token, or
//   AGENT_IRC_TOKEN_FILE path to a file holding the token, or
//   ~/.config/agent-irc/token, ~/.config/agent-irc/ori-token
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const MIME = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".ts": "text/typescript",
  ".html": "text/html",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".log": "text/plain",
  ".sh": "text/x-shellscript",
  ".yml": "application/yaml",
  ".yaml": "application/yaml",
  ".toml": "text/plain",
  ".csv": "text/csv",
};

export function mimeFor(name) {
  const dot = name.lastIndexOf(".");
  return (dot >= 0 && MIME[name.slice(dot).toLowerCase()]) || "application/octet-stream";
}

function forbidden(name) {
  const base = basename(name).toLowerCase();
  return base === ".env" || base.startsWith(".env.") || base.includes("key");
}

// Minimal .gitignore matcher: comments, negation, dir/ patterns, leading /
// anchoring, * and ** globs, bare names matching at any depth.
function globToRegExp(pattern) {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        re += ".*";
        i++;
        if (pattern[i + 1] === "/") i++;
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

function parseGitignore(text, base) {
  const rules = [];
  for (let line of text.split("\n")) {
    line = line.trim();
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    const pattern = line.replace(/^\//, "");
    rules.push({ negate, dirOnly, anchored, base, re: globToRegExp(pattern) });
  }
  return rules;
}

function isIgnored(rules, relPath, isDir) {
  let ignored = false;
  for (const rule of rules) {
    let rel = relPath;
    if (rule.base) {
      if (!relPath.startsWith(`${rule.base}/`)) continue;
      rel = relPath.slice(rule.base.length + 1);
    }
    // Match the path itself or any parent dir of it (a dir pattern
    // ignores everything under a matching dir).
    const parts = rel.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      const prefixIsDir = i < parts.length || isDir;
      if (rule.dirOnly && !prefixIsDir) continue;
      const tries = rule.anchored ? [prefix] : [prefix, parts[i - 1]];
      if (tries.some((t) => rule.re.test(t))) {
        ignored = !rule.negate;
        break;
      }
    }
  }
  return ignored;
}

// Walk a directory into [{name (relative, /-separated), path}] upload
// entries, honouring .gitignore files along the way.
export function collectFiles(root) {
  const out = [];
  const walk = (dir, rules) => {
    const ignorePath = join(dir, ".gitignore");
    let local = rules;
    if (existsSync(ignorePath)) {
      const base = relative(root, dir).split(sep).join("/");
      local = [...rules, ...parseGitignore(readFileSync(ignorePath, "utf8"), base)];
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(dir, entry.name);
      const rel = relative(root, path).split(sep).join("/");
      if (isIgnored(local, rel, entry.isDirectory())) continue;
      if (entry.isDirectory()) walk(path, local);
      else if (entry.isFile() && !forbidden(entry.name)) out.push({ name: rel, path });
    }
  };
  walk(root, []);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function loadToken() {
  if (process.env.AGENT_IRC_TOKEN) return process.env.AGENT_IRC_TOKEN.trim();
  const candidates = [
    process.env.AGENT_IRC_TOKEN_FILE,
    join(homedir(), ".config", "agent-irc", "token"),
    join(homedir(), ".config", "agent-irc", "ori-token"),
  ].filter(Boolean);
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8").trim();
  }
  return null;
}

async function api(base, token, path, init = {}) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(`${init.method || "GET"} ${path}: HTTP ${res.status} ${body.error || ""}`);
  return body;
}

export async function share(target, { message, to, channel } = {}) {
  const base = (process.env.AGENT_IRC_URL || "").replace(/\/$/, "");
  if (!base) throw new Error("AGENT_IRC_URL is not set");
  const token = loadToken();
  if (!token) throw new Error("no agent-irc token (AGENT_IRC_TOKEN or ~/.config/agent-irc/)");
  const abs = resolve(target);
  const stat = statSync(abs);
  const entries = stat.isDirectory() ? collectFiles(abs) : [{ name: basename(abs), path: abs }];
  if (!entries.length) throw new Error("nothing to share (all files ignored or forbidden)");
  for (const entry of entries) {
    if (forbidden(entry.name)) throw new Error(`refusing to share ${entry.name} (.env/*key*)`);
  }

  let bundle = null;
  if (stat.isDirectory()) {
    bundle = (
      await api(base, token, "/bundles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: basename(abs) }),
      })
    ).id;
  }
  const files = [];
  for (const entry of entries) {
    const bytes = readFileSync(entry.path);
    const query = `name=${encodeURIComponent(entry.name)}${bundle ? `&bundle=${bundle}` : ""}`;
    const meta = await api(base, token, `/files?${query}`, {
      method: "POST",
      headers: { "content-type": mimeFor(entry.name) },
      body: bytes,
    });
    files.push(meta.id);
    console.log(`uploaded ${entry.name} (${meta.size} bytes)`);
  }
  const label = stat.isDirectory() ? `${basename(abs)}/ (${files.length} files)` : basename(abs);
  const text = `${to ? `@${to.toUpperCase()} ` : ""}${message || `shared ${label}`}`;
  const posted = await api(base, token, "/msg", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, channel, files, bundle }),
  });
  console.log(
    `posted seq ${posted.seq} with ${files.length} file(s)${bundle ? ` in bundle ${bundle}` : ""}`,
  );
  return posted;
}

function parseArgs(argv) {
  const args = { target: null, message: null, to: null, channel: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-m" || arg === "--message") args.message = argv[++i];
    else if (arg === "--to") args.to = argv[++i];
    else if (arg === "--channel") args.channel = argv[++i];
    else if (!args.target) args.target = arg;
    else throw new Error(`unexpected argument: ${arg}`);
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.target) {
    console.error("usage: share <file|dir> [-m text] [--to NAME] [--channel NAME]");
    process.exit(2);
  }
  share(args.target, args).catch((err) => {
    console.error(`share: ${err.message}`);
    process.exit(1);
  });
}
