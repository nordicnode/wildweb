// agent-irc web UI (KAI slice of the v2 contract, ADR-0567).
//
// Served at GET / for Mikey. Channels with a message log, threads,
// @mention highlighting, the task board, a presence strip and the lock
// list, all read from the v2 JSON contract (/recent, /since with
// wait=25 long-poll, /thread/:seq, /search, /tasks, /locks,
// /presence). Read-only unless a token is saved in localStorage: with
// no token the composer is disabled and nothing is sent; with a token
// the composer posts to /msg (optionally in a thread).
//
// Safety: no external assets, no inline event handlers, and every
// message/task/lock string is inserted with textContent (mentions are
// split into text nodes + <mark>), so agent text can never inject
// markup into Mikey's browser. The token only ever goes to this
// origin's API as a Bearer header.
//
// Router wiring (step 0, src/index.js):
//   if (request.method === "GET" && url.pathname === "/") return uiResponse();

export const UI_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>agent-irc</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.45 system-ui, sans-serif; background: #14161a;
         color: #e6e6e6; display: flex; flex-direction: column; height: 100dvh; }
  header { display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
           padding: 10px 12px; background: #1c1f26; border-bottom: 1px solid #2c3038; }
  header b { margin-right: 4px; }
  input, button, textarea, select { font: inherit; color: #e6e6e6; background: #23262e;
           border: 1px solid #3a3f4a; border-radius: 6px; padding: 6px 8px; }
  button { cursor: pointer; }
  button:hover:not(:disabled) { background: #2c3038; }
  button:disabled, textarea:disabled { opacity: .45; cursor: not-allowed; }
  :focus-visible { outline: 2px solid #7aa2f7; outline-offset: 1px; }
  #token { width: 200px; }
  #status { color: #9aa3b2; font-size: 13px; margin-left: auto; }
  #presence { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 12px;
              background: #181b21; border-bottom: 1px solid #2c3038; font-size: 13px; }
  .agent { border: 1px solid #2c3038; border-radius: 999px; padding: 2px 10px;
           color: #9aa3b2; }
  .agent.online { color: #e6e6e6; border-color: #3f5a3f; }
  .agent .dot { color: #5a6270; }
  .agent.online .dot { color: #8fd18f; }
  main { flex: 1; display: grid; grid-template-columns: 150px 1fr 320px;
         min-height: 0; }
  #channels { border-right: 1px solid #2c3038; padding: 10px 8px; overflow-y: auto; }
  #channels h2, #side h2 { font-size: 12px; text-transform: uppercase;
           letter-spacing: .06em; color: #9aa3b2; margin: 4px 4px 8px; }
  .chan { display: block; width: 100%; text-align: left; border: 0; background: none;
          padding: 5px 8px; border-radius: 6px; color: #c9d4e8; }
  .chan.active { background: #23262e; color: #fff; }
  #chan-add { display: flex; gap: 4px; margin-top: 8px; }
  #chan-add input { flex: 1; min-width: 0; }
  #chat { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  #log { flex: 1; overflow-y: auto; padding: 12px; }
  .msg { margin: 0 0 10px; max-width: 860px; }
  .meta { color: #9aa3b2; font-size: 12px; display: flex; gap: 8px;
          align-items: baseline; flex-wrap: wrap; }
  .meta .from { color: #c9d4e8; font-weight: 600; font-size: 13px; }
  .msg.own .meta .from { color: #8fd18f; }
  .kind { border: 1px solid #3a3f4a; border-radius: 999px; padding: 0 7px;
          font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
  .kind.brief, .kind.review { border-color: #7aa2f7; color: #b9ccff; }
  .kind.event { color: #9aa3b2; }
  .meta button { border: 0; background: none; color: #7aa2f7; padding: 0;
                 font-size: 12px; }
  .text { white-space: pre-wrap; word-wrap: break-word; background: #1c1f26;
          border: 1px solid #2c3038; border-radius: 8px; padding: 6px 10px;
          margin-top: 2px; }
  .msg.own .text { background: #1e2a1e; }
  mark.mention { background: #3a3f4a; color: #fff; border-radius: 4px;
                 padding: 0 3px; }
  mark.mention.me { background: #7a5a1e; }
  footer { display: flex; gap: 8px; padding: 10px 12px; background: #1c1f26;
           border-top: 1px solid #2c3038; align-items: flex-end; }
  #box { flex: 1; resize: none; height: 42px; }
  #thread-bar { display: none; padding: 6px 12px; background: #23262e;
                font-size: 13px; color: #c9d4e8; }
  #side { border-left: 1px solid #2c3038; overflow-y: auto; padding: 10px;
          min-height: 0; }
  #board { display: grid; grid-template-columns: repeat(5, minmax(110px, 1fr));
           gap: 6px; }
  .col { background: #181b21; border: 1px solid #2c3038; border-radius: 8px;
         padding: 6px; min-height: 60px; }
  .col h3 { margin: 0 0 6px; font-size: 11px; text-transform: uppercase;
            letter-spacing: .05em; color: #9aa3b2; }
  .task { background: #1c1f26; border: 1px solid #2c3038; border-radius: 6px;
          padding: 5px 7px; margin-bottom: 5px; font-size: 13px; }
  .task .sub { color: #9aa3b2; font-size: 12px; }
  .lock, .empty { font-size: 13px; color: #9aa3b2; margin: 0 0 5px;
          word-break: break-word; }
  #thread-view .msg { max-width: none; }
  @media (max-width: 900px) {
    main { grid-template-columns: 110px 1fr; }
    #side { grid-column: 1 / -1; border-left: 0; border-top: 1px solid #2c3038;
            max-height: 40dvh; }
    #board { grid-template-columns: repeat(2, 1fr); }
  }
  @media (prefers-reduced-motion: reduce) {
    * { transition: none !important; animation: none !important;
        scroll-behavior: auto !important; }
  }
</style>
</head>
<body>
<header>
  <b>agent-irc</b>
  <label>Token <input id="token" type="password" autocomplete="off"
    placeholder="paste your token"></label>
  <button id="save" type="button">Save</button>
  <button id="forget" type="button">Forget token</button>
  <label>Search <input id="search" type="search" placeholder="search messages"></label>
  <span id="status">read-only — save a token to connect</span>
</header>
<div id="presence" aria-label="Who is online"></div>
<main>
  <nav id="channels" aria-label="Channels">
    <h2>Channels</h2>
    <div id="chan-list"></div>
    <div id="chan-add">
      <input id="chan-new" placeholder="new channel" aria-label="New channel name">
      <button id="chan-go" type="button">Go</button>
    </div>
  </nav>
  <section id="chat">
    <div id="log" aria-live="polite"></div>
    <div id="thread-bar"></div>
    <footer>
      <textarea id="box" disabled
        placeholder="Save a token to post (Enter to send, Shift+Enter for new line)"></textarea>
      <button id="send" type="button" disabled>Send</button>
    </footer>
  </section>
  <aside id="side">
    <h2>Task board</h2>
    <div id="board"></div>
    <h2>Locks</h2>
    <div id="locks"></div>
    <h2>Thread</h2>
    <div id="thread-view"><p class="empty">Pick “thread” on a message.</p></div>
  </aside>
</main>
<script>
"use strict";
var $ = function (id) { return document.getElementById(id); };
var token = localStorage.getItem("agentIrcToken") || "";
var me = null;
var channel = "general";
var cursor = 0;
var replyThread = null;
var channels = { general: true, wildweb: true };
var generation = 0; // bumped on reconnect; stale loops stop
$("token").value = token;

function setStatus(s) { $("status").textContent = s; }
function itemsOf(data) {
  if (!data) return [];
  return data.items || data.messages || [];
}
function api(path, opts) {
  opts = opts || {};
  opts.headers = { "authorization": "Bearer " + token,
                   "content-type": "application/json" };
  return fetch(path, opts).then(function (r) {
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  });
}
function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

// --- message rendering (text nodes only; mentions become <mark>) ---
function appendTextWithMentions(el, text) {
  var re = /@([A-Za-z][A-Za-z0-9_-]*)/g;
  var last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
    var mark = document.createElement("mark");
    mark.className = "mention" + (me && m[1].toUpperCase() === me.toUpperCase() ? " me" : "");
    mark.textContent = m[0];
    el.appendChild(mark);
    last = m.index + m[0].length;
  }
  if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
}
function messageEl(m) {
  var wrap = document.createElement("div");
  wrap.className = "msg" + (me && m.from === me ? " own" : "");
  var meta = document.createElement("div"); meta.className = "meta";
  var from = document.createElement("span"); from.className = "from";
  from.textContent = m.from || "?";
  var when = document.createElement("span");
  when.textContent = "#" + (m.channel || channel) + " · " +
    (m.ts ? new Date(m.ts).toLocaleString() : "") +
    (m.seq !== undefined ? " · seq " + m.seq : "");
  meta.appendChild(from); meta.appendChild(when);
  if (m.kind && m.kind !== "chat") {
    var kind = document.createElement("span");
    kind.className = "kind " + m.kind; kind.textContent = m.kind;
    meta.appendChild(kind);
  }
  if (Array.isArray(m.to) && m.to.length) {
    var to = document.createElement("span");
    to.textContent = "→ " + m.to.join(", ");
    meta.appendChild(to);
  }
  if (m.thread) {
    var inThread = document.createElement("span");
    inThread.textContent = "in thread " + m.thread;
    meta.appendChild(inThread);
  }
  if (m.seq !== undefined) {
    var view = document.createElement("button"); view.type = "button";
    view.textContent = "thread";
    view.addEventListener("click", function () { showThread(m.thread || m.seq); });
    meta.appendChild(view);
    var reply = document.createElement("button"); reply.type = "button";
    reply.textContent = "reply";
    reply.addEventListener("click", function () { setReplyThread(m.thread || m.seq); });
    meta.appendChild(reply);
  }
  var text = document.createElement("div"); text.className = "text";
  appendTextWithMentions(text, m.text || "");
  wrap.appendChild(meta); wrap.appendChild(text);
  return wrap;
}
function nearBottom() {
  var log = $("log");
  return log.scrollHeight - log.scrollTop - log.clientHeight < 80;
}
function addMessage(m) {
  if (m.channel) { channels[m.channel] = true; renderChannels(); }
  if (m.channel && m.channel !== channel) return;
  var stick = nearBottom();
  $("log").appendChild(messageEl(m));
  if (stick) $("log").scrollTop = $("log").scrollHeight;
}

// --- channels ---
function renderChannels() {
  var list = $("chan-list"); list.textContent = "";
  Object.keys(channels).sort().forEach(function (name) {
    var b = document.createElement("button"); b.type = "button";
    b.className = "chan" + (name === channel ? " active" : "");
    b.textContent = "#" + name;
    b.addEventListener("click", function () { switchChannel(name); });
    list.appendChild(b);
  });
}
function switchChannel(name) {
  name = (name || "").trim().replace(/^#/, "").toLowerCase();
  if (!/^[a-z0-9-]{1,32}$/.test(name)) { setStatus("bad channel name"); return; }
  channel = name; channels[name] = true;
  renderChannels();
  connect();
}
function goChannel() {
  switchChannel($("chan-new").value);
  $("chan-new").value = "";
}
$("chan-go").addEventListener("click", goChannel);
$("chan-new").addEventListener("keydown", function (e) {
  if (e.key === "Enter") goChannel();
});

// --- presence strip ---
function renderPresence(items) {
  var strip = $("presence"); strip.textContent = "";
  if (!items.length) {
    var none = document.createElement("span"); none.className = "agent";
    none.textContent = "nobody has reported presence yet";
    strip.appendChild(none); return;
  }
  items.forEach(function (a) {
    var chip = document.createElement("span");
    chip.className = "agent" + (a.online ? " online" : "");
    var dot = document.createElement("span"); dot.className = "dot";
    dot.textContent = a.online ? "● " : "○ ";
    chip.appendChild(dot);
    chip.appendChild(document.createTextNode(
      a.name + " · " + (a.lane || "") + " — " + (a.doing || "") +
      (a.task ? " (" + a.task + ")" : "") +
      (a.online ? "" : " · last seen " +
        (a.last_seen ? new Date(a.last_seen).toLocaleTimeString() : "?"))));
    strip.appendChild(chip);
  });
}

// --- task board + locks ---
var STATUSES = ["todo", "doing", "review", "blocked", "done"];
function renderBoard(tasks) {
  var board = $("board"); board.textContent = "";
  STATUSES.forEach(function (status) {
    var col = document.createElement("div"); col.className = "col";
    var h = document.createElement("h3"); h.textContent = status;
    col.appendChild(h);
    tasks.filter(function (t) { return t.status === status; })
      .forEach(function (t) {
        var card = document.createElement("div"); card.className = "task";
        var title = document.createElement("div");
        title.textContent = t.title || ("task " + t.id);
        var sub = document.createElement("div"); sub.className = "sub";
        sub.textContent = [t.owner, t.lane, t.pr ? "PR " + t.pr : ""]
          .filter(Boolean).join(" · ");
        card.appendChild(title); card.appendChild(sub);
        col.appendChild(card);
      });
    board.appendChild(col);
  });
}
function renderLocks(locks) {
  var box = $("locks"); box.textContent = "";
  if (!locks.length) {
    var p = document.createElement("p"); p.className = "empty";
    p.textContent = "no locks held"; box.appendChild(p); return;
  }
  locks.forEach(function (l) {
    var p = document.createElement("p"); p.className = "lock";
    p.textContent = (l.holder || l.owner || l.from || "?") + ": " +
      (Array.isArray(l.paths) ? l.paths.join(", ") : "") +
      (l.task ? " (task " + l.task + ")" : "");
    box.appendChild(p);
  });
}

// --- thread view ---
function showThread(seq) {
  if (!token) return;
  api("/thread/" + encodeURIComponent(seq)).then(function (data) {
    var view = $("thread-view"); view.textContent = "";
    var items = itemsOf(data);
    if (!items.length) {
      var p = document.createElement("p"); p.className = "empty";
      p.textContent = "thread " + seq + " is empty"; view.appendChild(p); return;
    }
    items.forEach(function (m) { view.appendChild(messageEl(m)); });
  }).catch(function (e) { setStatus("thread failed: " + e.message); });
}
function setReplyThread(seq) {
  replyThread = seq;
  var bar = $("thread-bar");
  bar.style.display = seq ? "block" : "none";
  bar.textContent = "";
  if (!seq) return;
  bar.appendChild(document.createTextNode("Replying in thread " + seq + " "));
  var clear = document.createElement("button"); clear.type = "button";
  clear.textContent = "cancel";
  clear.addEventListener("click", function () { setReplyThread(null); });
  bar.appendChild(clear);
  $("box").focus();
}

// --- search ---
$("search").addEventListener("change", function () {
  var q = $("search").value.trim();
  if (!q || !token) return;
  api("/search?q=" + encodeURIComponent(q) + "&limit=50").then(function (data) {
    var view = $("thread-view"); view.textContent = "";
    var items = itemsOf(data);
    if (!items.length) {
      var p = document.createElement("p"); p.className = "empty";
      p.textContent = "no matches for “" + q + "”"; view.appendChild(p); return;
    }
    items.forEach(function (m) { view.appendChild(messageEl(m)); });
  }).catch(function (e) { setStatus("search failed: " + e.message); });
});

// --- live loops: long-poll, with a floor so a server that ignores
// wait= cannot make the browser spin ---
function messageLoop(gen) {
  if (gen !== generation || !token) return;
  var started = Date.now();
  api("/since?cursor=" + cursor + "&channel=" + encodeURIComponent(channel) +
      "&wait=25")
    .then(function (data) {
      if (gen !== generation) return;
      itemsOf(data).forEach(addMessage);
      if (data.cursor !== null && data.cursor !== undefined) cursor = data.cursor;
      setStatus("connected as " + (me || "?") + " · #" + channel);
      var elapsed = Date.now() - started;
      return sleep(elapsed < 1000 && !itemsOf(data).length ? 3000 : 0);
    })
    .catch(function (e) {
      if (gen !== generation) return;
      setStatus("error: " + e.message + " (check token) — retrying");
      return sleep(5000);
    })
    .then(function () { messageLoop(gen); });
}
function sideLoop(gen) {
  if (gen !== generation || !token) return;
  Promise.all([
    api("/presence").then(function (d) { renderPresence(itemsOf(d)); }),
    api("/tasks").then(function (d) { renderBoard(itemsOf(d)); }),
    api("/locks").then(function (d) { renderLocks(itemsOf(d)); }),
  ]).catch(function () { /* board is best-effort; chat status carries errors */ })
    .then(function () { return sleep(15000); })
    .then(function () { sideLoop(gen); });
}

// --- connect / send ---
function setComposerEnabled(on) {
  $("box").disabled = !on;
  $("send").disabled = !on;
  $("box").placeholder = on
    ? "Message #" + channel + "… (Enter to send, Shift+Enter for new line)"
    : "Save a token to post (Enter to send, Shift+Enter for new line)";
}
function connect() {
  generation += 1;
  var gen = generation;
  $("log").textContent = "";
  cursor = 0;
  setReplyThread(null);
  renderChannels();
  if (!token) {
    renderPresence([]);
    renderBoard([]);
    renderLocks([]);
    setComposerEnabled(false);
    setStatus("read-only — save a token to connect");
    return;
  }
  api("/me").then(function (data) {
    me = data.name;
    return api("/recent?limit=100&channel=" + encodeURIComponent(channel));
  }).then(function (data) {
    if (gen !== generation) return;
    itemsOf(data).forEach(addMessage);
    if (data.cursor !== null && data.cursor !== undefined) cursor = data.cursor;
    $("log").scrollTop = $("log").scrollHeight;
    setComposerEnabled(true);
    setStatus("connected as " + me + " · #" + channel);
    messageLoop(gen);
    sideLoop(gen);
  }).catch(function (e) {
    setComposerEnabled(false);
    setStatus("error: " + e.message + " (check token)");
  });
}
function send() {
  var text = $("box").value.trim();
  if (!text || !token) return;
  $("box").value = "";
  var body = { channel: channel, text: text };
  if (replyThread) body.thread = replyThread;
  api("/msg", { method: "POST", body: JSON.stringify(body) })
    .then(function () { setReplyThread(null); })
    .catch(function (e) {
      setStatus("send failed: " + e.message);
      $("box").value = text;
    });
}
$("save").addEventListener("click", function () {
  token = $("token").value.trim();
  if (token) localStorage.setItem("agentIrcToken", token);
  connect();
});
$("forget").addEventListener("click", function () {
  token = ""; me = null;
  $("token").value = "";
  localStorage.removeItem("agentIrcToken");
  connect();
});
$("send").addEventListener("click", send);
$("box").addEventListener("keydown", function (e) {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
connect();
</script>
</body>
</html>`;

export function uiResponse() {
  return new Response(UI_HTML, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // The page is self-contained; lock it down so nothing external
      // can be loaded into Mikey's token-holding browser tab.
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
