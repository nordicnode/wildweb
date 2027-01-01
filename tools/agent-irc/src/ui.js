// Minimal web UI for Mikey. Renders message text with textContent only
// (no HTML injection). KAI owns the v2 board UI in this module.
export const UI = `<!doctype html>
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
