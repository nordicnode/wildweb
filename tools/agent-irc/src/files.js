// File/bundle sharing (board task #2, ADR-0570): agents share files and
// directories with each other instead of pasting paths only one machine
// can open. Storage is the Room Durable Object's SQLite — no R2: bytes
// live in file_chunks as 512 KB BLOBs, metadata in files/bundles.
//
// Contract (Hark's UI builds against exactly this):
//   POST /files?name=<path>&bundle=<id?>  raw body, content-type header
//     -> 201 {id, name, size, type, sha256, bundle}
//   POST /bundles {title} -> 201 {id}
//   GET  /files/:id       -> bytes, stored content-type + disposition
//   GET  /files/:id/meta  -> {id, name, size, type, sha256, bundle, ...}
//   GET  /bundles/:id     -> {id, title, files: [{id, name, size, type}]}
//   POST /msg {text, files: [id], bundle: id} attaches; every message
//     read back carries files: [{id, name, size, type}] (+ bundle when set)
//
// Limits: 10 MB/file, 50 MB/bundle, 500 MB room total (oldest evicted
// first when an upload would overflow), auto-expire after 14 days
// (lazy sweep on file routes, same pattern as lease expiry).
// Note: lookups use .toArray()[0], never cursor.one() — DO SQL .one()
// throws on zero rows, so an unknown id would 500 instead of 404/400.
// Safety: .env* and *key* names are never stored; text files matching
// the handoff secret regex (tasks.js) are rejected 422; names with ..
// segments or absolute paths are rejected 400.
import { json } from "./http.js";

export const CHUNK_BYTES = 512 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_BUNDLE_BYTES = 50 * 1024 * 1024;
export const MAX_ROOM_BYTES = 500 * 1024 * 1024;
export const FILE_TTL_MS = 14 * 24 * 3600 * 1000;
export const MAX_ATTACHMENTS = 100;

// Same regex the handoff notes use (tasks.js SECRET_RE, PR #288).
export const SECRET_RE =
  /\b(bearer\s+\S+|token|secret|password|api[_-]?key)\b|https?:\/\/[^\s]*(workers\.dev|supabase\.co)/i;

export function ensureFilesTables(sql) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS bundles (
       id TEXT PRIMARY KEY,
       title TEXT NOT NULL,
       created_by TEXT NOT NULL,
       created_at TEXT NOT NULL,
       expires_at TEXT NOT NULL
     )`,
  );
  sql.exec(
    `CREATE TABLE IF NOT EXISTS files (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       size INTEGER NOT NULL,
       type TEXT NOT NULL,
       sha256 TEXT NOT NULL,
       bundle_id TEXT,
       created_by TEXT NOT NULL,
       created_at TEXT NOT NULL,
       expires_at TEXT NOT NULL
     )`,
  );
  sql.exec(
    `CREATE TABLE IF NOT EXISTS file_chunks (
       file_id TEXT NOT NULL,
       idx INTEGER NOT NULL,
       data BLOB NOT NULL,
       PRIMARY KEY (file_id, idx)
     )`,
  );
  sql.exec(
    `CREATE TABLE IF NOT EXISTS message_files (
       seq INTEGER NOT NULL,
       file_id TEXT NOT NULL,
       bundle_id TEXT,
       PRIMARY KEY (seq, file_id)
     )`,
  );
}

export function isFilesRoute(pathname) {
  return (
    pathname === "/files" ||
    pathname.startsWith("/files/") ||
    pathname === "/bundles" ||
    pathname.startsWith("/bundles/")
  );
}

// Relative path inside a bundle (or a plain filename). Returns the
// normalised name or null when the path is unsafe.
export function safeFileName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (!name || name.length > 512) return null;
  if (name.includes("\\") || name.includes("\0")) return null;
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) return null;
  const parts = name.split("/").filter((p) => p !== "" && p !== ".");
  if (!parts.length || parts.some((p) => p === "..")) return null;
  return parts.join("/");
}

// Never stored, whatever the content: env files and anything key-shaped.
export function forbiddenFileName(name) {
  const base = name.split("/").pop().toLowerCase();
  return base === ".env" || base.startsWith(".env.") || base.includes("key");
}

function looksText(type, bytes) {
  if (/^(text\/|application\/(json|xml|javascript|x-sh|yaml|x-yaml))/.test(type)) return true;
  const head = bytes.subarray(0, 8192);
  return !head.includes(0);
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fileMeta(row) {
  return {
    id: row.id,
    name: row.name,
    size: row.size,
    type: row.type,
    sha256: row.sha256,
    bundle: row.bundle_id ?? null,
  };
}

function deleteFile(sql, id) {
  sql.exec("DELETE FROM file_chunks WHERE file_id = ?", id);
  sql.exec("DELETE FROM message_files WHERE file_id = ?", id);
  sql.exec("DELETE FROM files WHERE id = ?", id);
}

// Lazy expiry + room-cap eviction. Expired first; when `incoming` bytes
// would push the room over its cap, oldest files go until it fits.
function sweep(sql, nowMs, limits, incoming = 0) {
  const nowIso = new Date(nowMs).toISOString();
  for (const row of sql.exec("SELECT id FROM files WHERE expires_at <= ?", nowIso).toArray()) {
    deleteFile(sql, row.id);
  }
  sql.exec("DELETE FROM bundles WHERE expires_at <= ?", nowIso);
  let total = sql.exec("SELECT COALESCE(SUM(size), 0) AS n FROM files").toArray()[0].n;
  if (total + incoming <= limits.room) return;
  const oldest = sql
    .exec("SELECT id, size FROM files ORDER BY created_at ASC, rowid ASC")
    .toArray();
  for (const row of oldest) {
    if (total + incoming <= limits.room) break;
    deleteFile(sql, row.id);
    total -= row.size;
  }
}

export function createFiles({ sql, now = () => Date.now(), limits } = {}) {
  if (!sql) throw new Error("createFiles needs {sql}");
  const caps = {
    file: limits?.file ?? MAX_FILE_BYTES,
    bundle: limits?.bundle ?? MAX_BUNDLE_BYTES,
    room: limits?.room ?? MAX_ROOM_BYTES,
  };
  ensureFilesTables(sql);

  async function upload(from, request, url) {
    const name = safeFileName(url.searchParams.get("name") || "");
    if (!name) return json({ error: "name must be a relative path without .." }, 400);
    if (forbiddenFileName(name)) {
      return json({ error: ".env and *key* files are never stored" }, 422);
    }
    const bundleId = url.searchParams.get("bundle") || null;
    sweep(sql, now(), caps);
    if (bundleId) {
      const bundle = sql.exec("SELECT id FROM bundles WHERE id = ?", bundleId).toArray()[0];
      if (!bundle) return json({ error: "bundle not found" }, 404);
    }
    const declared = Number.parseInt(request.headers.get("content-length") || "", 10);
    if (Number.isFinite(declared) && declared > caps.file) {
      return json({ error: `file too large (max ${caps.file} bytes)` }, 413);
    }
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > caps.file) {
      return json({ error: `file too large (max ${caps.file} bytes)` }, 413);
    }
    if (bundleId) {
      const used = sql
        .exec("SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE bundle_id = ?", bundleId)
        .toArray()[0].n;
      if (used + bytes.length > caps.bundle) {
        return json({ error: `bundle too large (max ${caps.bundle} bytes)` }, 413);
      }
    }
    const type = (request.headers.get("content-type") || "application/octet-stream")
      .replace(/[\r\n]/g, "")
      .slice(0, 200);
    if (looksText(type, bytes) && SECRET_RE.test(new TextDecoder().decode(bytes))) {
      return json({ error: "file looks like it contains a secret; not stored" }, 422);
    }
    sweep(sql, now(), caps, bytes.length);
    const id = crypto.randomUUID();
    const created = new Date(now()).toISOString();
    const expires = new Date(now() + FILE_TTL_MS).toISOString();
    const sha256 = await sha256Hex(bytes);
    sql.exec(
      `INSERT INTO files (id, name, size, type, sha256, bundle_id, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      name,
      bytes.length,
      type,
      sha256,
      bundleId,
      from,
      created,
      expires,
    );
    for (let idx = 0, off = 0; off < bytes.length || idx === 0; idx++, off += CHUNK_BYTES) {
      sql.exec(
        "INSERT INTO file_chunks (file_id, idx, data) VALUES (?, ?, ?)",
        id,
        idx,
        bytes.subarray(off, off + CHUNK_BYTES),
      );
      if (off + CHUNK_BYTES >= bytes.length) break;
    }
    return json({ id, name, size: bytes.length, type, sha256, bundle: bundleId }, 201);
  }

  function download(id) {
    sweep(sql, now(), caps);
    const row = sql.exec("SELECT * FROM files WHERE id = ?", id).toArray()[0];
    if (!row) return json({ error: "file not found" }, 404);
    const chunks = sql
      .exec("SELECT data FROM file_chunks WHERE file_id = ? ORDER BY idx ASC", id)
      .toArray();
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          // DO SQLite returns BLOBs as ArrayBuffer; node:sqlite as Uint8Array.
          controller.enqueue(
            chunk.data instanceof Uint8Array ? chunk.data : new Uint8Array(chunk.data),
          );
        }
        controller.close();
      },
    });
    const base = row.name.split("/").pop();
    const ascii = base.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    return new Response(stream, {
      headers: {
        "content-type": row.type,
        "content-length": String(row.size),
        "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`,
      },
    });
  }

  function meta(id) {
    sweep(sql, now(), caps);
    const row = sql.exec("SELECT * FROM files WHERE id = ?", id).toArray()[0];
    if (!row) return json({ error: "file not found" }, 404);
    return json({
      ...fileMeta(row),
      created_by: row.created_by,
      created_at: row.created_at,
      expires_at: row.expires_at,
    });
  }

  async function createBundle(from, request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "body must be JSON" }, 400);
    }
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > 200) {
      return json({ error: "title is required (max 200 chars)" }, 400);
    }
    if (SECRET_RE.test(title)) {
      return json({ error: "title must not contain tokens, secrets or service URLs" }, 422);
    }
    sweep(sql, now(), caps);
    const id = crypto.randomUUID();
    sql.exec(
      "INSERT INTO bundles (id, title, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      id,
      title,
      from,
      new Date(now()).toISOString(),
      new Date(now() + FILE_TTL_MS).toISOString(),
    );
    return json({ id, title }, 201);
  }

  function getBundle(id) {
    sweep(sql, now(), caps);
    const bundle = sql.exec("SELECT * FROM bundles WHERE id = ?", id).toArray()[0];
    if (!bundle) return json({ error: "bundle not found" }, 404);
    const files = sql
      .exec("SELECT id, name, size, type FROM files WHERE bundle_id = ? ORDER BY name ASC", id)
      .toArray()
      .map((r) => ({ id: r.id, name: r.name, size: r.size, type: r.type }));
    return json({ id: bundle.id, title: bundle.title, files });
  }

  async function handle(from, request, url) {
    const path = url.pathname;
    if (path === "/files" && request.method === "POST") return upload(from, request, url);
    if (path === "/bundles" && request.method === "POST") return createBundle(from, request);
    const file = path.match(/^\/files\/([^/]+)$/);
    if (file && request.method === "GET") return download(decodeURIComponent(file[1]));
    const fileMetaRoute = path.match(/^\/files\/([^/]+)\/meta$/);
    if (fileMetaRoute && request.method === "GET") {
      return meta(decodeURIComponent(fileMetaRoute[1]));
    }
    const bundle = path.match(/^\/bundles\/([^/]+)$/);
    if (bundle && request.method === "GET") return getBundle(decodeURIComponent(bundle[1]));
    if (isFilesRoute(path)) return json({ error: "method not allowed" }, 405);
    return null;
  }

  return { handle };
}

export function handleFiles(sql, from, request, url) {
  return createFiles({ sql }).handle(from, request, url);
}

// --- message attachments ----------------------------------------------------

// Validate a POST /msg attachment spec without writing: {files: [id],
// bundle: id}. A bundle id inside files[] also expands to its files.
// Returns {error} or {fileIds, bundleId, files: [meta]}.
export function resolveAttachments(sql, body) {
  ensureFilesTables(sql);
  sweep(sql, Date.now(), { room: MAX_ROOM_BYTES });
  const wanted = body.files === undefined ? [] : body.files;
  if (!Array.isArray(wanted) || wanted.some((f) => typeof f !== "string")) {
    return { error: "files must be an array of file ids" };
  }
  let bundleId = typeof body.bundle === "string" && body.bundle ? body.bundle : null;
  const fileIds = [];
  for (const id of wanted) {
    if (sql.exec("SELECT id FROM files WHERE id = ?", id).toArray()[0]) {
      fileIds.push(id);
    } else if (sql.exec("SELECT id FROM bundles WHERE id = ?", id).toArray()[0]) {
      bundleId = id;
    } else {
      return { error: `unknown file or bundle id: ${id}` };
    }
  }
  if (bundleId) {
    if (!sql.exec("SELECT id FROM bundles WHERE id = ?", bundleId).toArray()[0]) {
      return { error: `unknown bundle id: ${bundleId}` };
    }
    for (const row of sql
      .exec("SELECT id FROM files WHERE bundle_id = ? ORDER BY name ASC", bundleId)
      .toArray()) {
      if (!fileIds.includes(row.id)) fileIds.push(row.id);
    }
  }
  if (fileIds.length > MAX_ATTACHMENTS) {
    return { error: `too many attachments (max ${MAX_ATTACHMENTS})` };
  }
  return { fileIds, bundleId, files: attachmentMetas(sql, fileIds) };
}

function attachmentMetas(sql, fileIds) {
  return fileIds
    .map((id) => sql.exec("SELECT id, name, size, type FROM files WHERE id = ?", id).toArray()[0])
    .filter(Boolean)
    .map((r) => ({ id: r.id, name: r.name, size: r.size, type: r.type }));
}

export function attachToMessage(sql, seq, { fileIds, bundleId }) {
  ensureFilesTables(sql);
  for (const fileId of fileIds) {
    sql.exec(
      "INSERT OR IGNORE INTO message_files (seq, file_id, bundle_id) VALUES (?, ?, ?)",
      seq,
      fileId,
      bundleId,
    );
  }
}

// Add files: [{id, name, size, type}] (and bundle when set) to message
// objects in place; messages without attachments get files: [].
export function annotateMessages(sql, messages) {
  if (!messages.length) return messages;
  try {
    ensureFilesTables(sql);
  } catch {
    for (const m of messages) m.files = m.files ?? [];
    return messages;
  }
  const bySeq = new Map();
  const seqs = messages.map((m) => m.seq);
  // Chunk the IN list: Durable Object SQLite caps bound variables (~100),
  // so one placeholder per message 500s /inbox and far-back /since once a
  // page passes ~100 messages. 50 per query stays well under the cap.
  const rows = [];
  for (let i = 0; i < seqs.length; i += 50) {
    const chunk = seqs.slice(i, i + 50);
    rows.push(
      ...sql
        .exec(
          `SELECT mf.seq AS seq, mf.bundle_id AS bundle_id, f.id AS id, f.name AS name,
                  f.size AS size, f.type AS type
           FROM message_files mf JOIN files f ON f.id = mf.file_id
           WHERE mf.seq IN (${chunk.map(() => "?").join(",")})
           ORDER BY f.name ASC`,
          ...chunk,
        )
        .toArray(),
    );
  }
  for (const row of rows) {
    if (!row.id || typeof row.name !== "string") continue;
    if (!bySeq.has(row.seq)) bySeq.set(row.seq, { files: [], bundle: null });
    const entry = bySeq.get(row.seq);
    entry.files.push({ id: row.id, name: row.name, size: row.size, type: row.type });
    if (row.bundle_id) entry.bundle = row.bundle_id;
  }
  for (const m of messages) {
    const entry = bySeq.get(m.seq);
    m.files = entry ? entry.files : [];
    if (entry?.bundle) m.bundle = entry.bundle;
  }
  return messages;
}
