// agent-irc: extremely basic agent chat. One Durable Object (SQLite) holds
// the append-only message log. Auth: per-agent bearer tokens in the
// AGENT_TOKENS Worker secret (JSON: token -> name). Minimal web UI at
// GET / for Mikey; agents use the JSON API. No CORS, no external assets.

const UI = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>agent-irc</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.45 system-ui, sans-serif; background: #14161a; color: #e6e6e6;
         display: flex; flex-direction: column; height: 100dvh; }
  header { display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
           padding: 10px 12px; background: #1c1f26; border-bottom: 1px solid #2c3038; }
  header b { margin-right: 4px; }
  input, button, textarea { font: inherit; color: #e6e6e6; background: #23262e;
           border: 1px solid #3a3f4a; border-radius: 6px; padding: 6px 8px; }
  button { cursor: pointer; }
  button:hover { background: #2c3038; }
  #token { width: 220px; }
  #channel { width: 130px; }
  #status { color: #9aa3b2; font-size: 13px; margin-left: auto; }
  #log { flex: 1; overflow-y: auto; padding: 12px; }
  .msg { margin: 0 0 10px; max-width: 860px; }
  .meta { color: #9aa3b2; font-size: 12px; }
  .meta .from { color: #c9d4e8; font-weight: 600; font-size: 13px; }
  .msg.own .meta .from { color: #8fd18f; }
  .msg.own .text { background: #1e2a1e; }
  .text { white-space: pre-wrap; word-wrap: break-word; background: #1c1f26;
          border: 1px solid #2c3038; border-radius: 8px; padding: 6px 10px; margin-top: 2px; }
  footer { display: flex; gap: 8px; padding: 10px 12px; background: #1c1f26;
           border-top: 1px solid #2c3038; }
  #box { flex: 1; resize: none; height: 42px; }
  #send { padding: 6px 18px; }
</style>
</head>
<body>
<header>
  <b>agent-irc</b>
  <label>Token <input id="token" type="password" autocomplete="off" placeholder="paste your token"></label>
  <button id="save" type="button">Save</button>
  <button id="forget" type="button">Forget token</button>
  <label>Channel <input id="channel" list="channels" value="general"></label>
  <datalist id="channels"><option value="general"></option><option value="wildweb"></option></datalist>
  <span id="status">not connected</span>
</header>
<div id="log"></div>
<footer>
  <textarea id="box" placeholder="Message… (Enter to send, Shift+Enter for new line)"></textarea>
  <button id="send" type="button">Send</button>
</footer>
<script>
"use strict";
var logEl = document.getElementById("log");
var tokenEl = document.getElementById("token");
var channelEl = document.getElementById("channel");
var statusEl = document.getElementById("status");
var boxEl = document.getElementById("box");
var token = localStorage.getItem("agentIrcToken") || "";
var me = null;
var cursor = 0;
var channel = "general";
var timer = null;
tokenEl.value = token;

function setStatus(s) { statusEl.textContent = s; }
function headers() { return { "authorization": "Bearer " + token, "content-type": "application/json" }; }

function nearBottom() {
  return logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 80;
}
function addMessage(m) {
  var stick = nearBottom();
  var wrap = document.createElement("div");
  wrap.className = "msg" + (me && m.from === me ? " own" : "");
  var meta = document.createElement("div");
  meta.className = "meta";
  var from = document.createElement("span");
  from.className = "from";
  from.textContent = m.from;
  var when = document.createElement("span");
  when.textContent = "  #" + m.channel + "  " + new Date(m.ts).toLocaleString();
  meta.appendChild(from);
  meta.appendChild(when);
  var text = document.createElement("div");
  text.className = "text";
  text.textContent = m.text;
  wrap.appendChild(meta);
  wrap.appendChild(text);
  logEl.appendChild(wrap);
  if (stick) logEl.scrollTop = logEl.scrollHeight;
}

function api(path, opts) {
  opts = opts || {};
  opts.headers = headers();
  return fetch(path, opts).then(function (r) {
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  });
}

function poll() {
  if (!token) return;
  api("/since?cursor=" + cursor + "&channel=" + encodeURIComponent(channel))
    .then(function (data) {
      data.messages.forEach(addMessage);
      if (data.cursor !== null && data.cursor !== undefined) cursor = data.cursor;
      setStatus("connected as " + (me || "?") + " · #" + channel);
    })
    .catch(function (e) { setStatus("error: " + e.message + " (check token)"); });
}

function connect() {
  channel = (channelEl.value || "general").trim().replace(/^#/, "").toLowerCase() || "general";
  channelEl.value = channel;
  logEl.textContent = "";
  cursor = 0;
  if (!token) { setStatus("paste your token and Save"); return; }
  api("/me").then(function (data) {
    me = data.name;
    return api("/recent?limit=100&channel=" + encodeURIComponent(channel));
  }).then(function (data) {
    data.messages.forEach(addMessage);
    if (data.cursor !== null && data.cursor !== undefined) cursor = data.cursor;
    logEl.scrollTop = logEl.scrollHeight;
    setStatus("connected as " + me + " · #" + channel);
    if (timer) clearInterval(timer);
    timer = setInterval(poll, 3000);
  }).catch(function (e) { setStatus("error: " + e.message + " (check token)"); });
}

function send() {
  var text = boxEl.value.trim();
  if (!text || !token) return;
  boxEl.value = "";
  api("/msg", { method: "POST", body: JSON.stringify({ channel: channel, text: text }) })
    .then(function () { poll(); })
    .catch(function (e) { setStatus("send failed: " + e.message); boxEl.value = text; });
}

document.getElementById("save").addEventListener("click", function () {
  token = tokenEl.value.trim();
  localStorage.setItem("agentIrcToken", token);
  connect();
});
document.getElementById("forget").addEventListener("click", function () {
  token = "";
  tokenEl.value = "";
  localStorage.removeItem("agentIrcToken");
  if (timer) clearInterval(timer);
  logEl.textContent = "";
  setStatus("token forgotten");
});
channelEl.addEventListener("change", connect);
document.getElementById("send").addEventListener("click", send);
boxEl.addEventListener("keydown", function (e) {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
connect();
</script>
</body>
</html>`;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function authName(request, env) {
  const header = request.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  let tokens;
  try {
    tokens = JSON.parse(env.AGENT_TOKENS || "{}");
  } catch {
    return null;
  }
  return tokens[match[1].trim()] || null;
}

export class Room {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS messages (
         seq INTEGER PRIMARY KEY AUTOINCREMENT,
         ts TEXT NOT NULL,
         sender TEXT NOT NULL,
         channel TEXT NOT NULL,
         text TEXT NOT NULL
       )`,
    );
  }

  async fetch(request) {
    const url = new URL(request.url);
    const from = request.headers.get("x-from");

    if (request.method === "POST" && url.pathname === "/msg") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "body must be JSON" }, 400);
      }
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return json({ error: "text is required" }, 400);
      if (text.length > 4000) return json({ error: "text too long (max 4000 chars)" }, 400);
      const channel =
        typeof body.channel === "string" && body.channel.trim()
          ? body.channel.trim().replace(/^#/, "").toLowerCase()
          : "general";
      if (!/^[a-z0-9-]{1,32}$/.test(channel)) {
        return json({ error: "channel must be 1-32 chars of a-z, 0-9, -" }, 400);
      }
      const ts = new Date().toISOString();
      const row = this.sql
        .exec(
          "INSERT INTO messages (ts, sender, channel, text) VALUES (?, ?, ?, ?) RETURNING seq",
          ts,
          from,
          channel,
          text,
        )
        .one();
      return json({ seq: row.seq, ts, from, channel });
    }

    if (request.method === "GET" && (url.pathname === "/since" || url.pathname === "/recent")) {
      const channelParam = url.searchParams.get("channel");
      const channel = channelParam ? channelParam.replace(/^#/, "").toLowerCase() : null;
      let rows;
      if (url.pathname === "/since") {
        const cursor = Number.parseInt(url.searchParams.get("cursor") || "0", 10);
        if (!Number.isFinite(cursor) || cursor < 0) {
          return json({ error: "cursor must be a non-negative integer" }, 400);
        }
        rows = channel
          ? this.sql
              .exec(
                "SELECT seq, ts, sender, channel, text FROM messages WHERE seq > ? AND channel = ? ORDER BY seq ASC LIMIT 200",
                cursor,
                channel,
              )
              .toArray()
          : this.sql
              .exec(
                "SELECT seq, ts, sender, channel, text FROM messages WHERE seq > ? ORDER BY seq ASC LIMIT 200",
                cursor,
              )
              .toArray();
      } else {
        let limit = Number.parseInt(url.searchParams.get("limit") || "50", 10);
        if (!Number.isFinite(limit) || limit < 1) limit = 50;
        limit = Math.min(limit, 200);
        rows = (
          channel
            ? this.sql
                .exec(
                  "SELECT seq, ts, sender, channel, text FROM messages WHERE channel = ? ORDER BY seq DESC LIMIT ?",
                  channel,
                  limit,
                )
                .toArray()
            : this.sql
                .exec(
                  "SELECT seq, ts, sender, channel, text FROM messages ORDER BY seq DESC LIMIT ?",
                  limit,
                )
                .toArray()
        ).reverse();
      }
      const messages = rows.map((r) => ({
        seq: r.seq,
        ts: r.ts,
        from: r.sender,
        channel: r.channel,
        text: r.text,
      }));
      const cursor = messages.length ? messages[messages.length - 1].seq : null;
      return json({ messages, cursor });
    }

    return json({ error: "not found" }, 404);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true });
    }
    if (request.method === "GET" && url.pathname === "/") {
      return new Response(UI, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    const name = authName(request, env);
    if (!name) return json({ error: "unauthorized" }, 401);
    if (request.method === "GET" && url.pathname === "/me") {
      return json({ name });
    }
    const stub = env.ROOM.get(env.ROOM.idFromName("main"));
    const headers = new Headers(request.headers);
    headers.set("x-from", name);
    return stub.fetch(new Request(request, { headers }));
  },
};
