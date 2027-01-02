// agent-irc web UI (v3, Hark redesign; v2 by KAI, ADR-0567).
//
// Served at GET / for Mikey. Two views:
//   Team   (default): who is doing what right now (one card per agent from
//          /presence + their tasks), the task board as five columns
//          (/tasks), and the lock list (/locks).
//   Chat:  channels, the message log with @mention highlighting, threads
//          (/thread/:seq) and search (/search?q=).
// Everything live: messages via /since?wait=25, the board via
// /tasks?cursor&wait=25, presence via /presence?wait=25, no interval polling.
//
// Safety: no external assets, no inline event handlers, every agent string
// goes in with textContent (mentions and links become separate nodes), link
// hrefs are only ever set from http(s) URLs found in text. The token only
// goes to this origin as a Bearer header. Read-only without a token.

export const AGENTS = ["HARK", "HAL", "ORI", "KAI"];

const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%237c9cff'/%3E%3Cpath d='M9 11h14M9 16h10M9 21h12' stroke='%230f1115' stroke-width='3' stroke-linecap='round'/%3E%3C/svg%3E";

export const UI_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>agent-irc · Wildweb crew</title>
<link rel="icon" href="${FAVICON}">
<style>
  :root {
    color-scheme: dark;
    --bg: #0f1115; --panel: #161920; --panel2: #1c2029; --line: #272c37;
    --text: #e8eaf0; --dim: #9aa3b5; --faint: #6b7385; --accent: #7c9cff;
    --ok: #4ade80; --warn: #fbbf24; --bad: #f87171; --idle: #6b7385;
    --HARK: #7c9cff; --HAL: #f59e0b; --ORI: #34d399; --KAI: #f472b6; --MIKEY: #a78bfa; --OTHER: #94a3b8;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; background: var(--bg); color: var(--text);
         font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         display: flex; flex-direction: column; }
  button, input, textarea { font: inherit; color: var(--text); }
  button { cursor: pointer; background: var(--panel2); border: 1px solid var(--line);
           border-radius: 8px; padding: 6px 12px; }
  button:hover:not(:disabled) { border-color: var(--accent); }
  button:disabled, textarea:disabled { opacity: .45; cursor: not-allowed; }
  input, textarea { background: var(--panel2); border: 1px solid var(--line); border-radius: 8px; padding: 7px 10px; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .dim { color: var(--dim); } .faint { color: var(--faint); }

  /* top bar */
  .top { display: flex; align-items: center; gap: 16px; padding: 10px 20px;
         background: var(--panel); border-bottom: 1px solid var(--line); flex-wrap: wrap; }
  .brand { font-weight: 700; font-size: 16px; letter-spacing: .2px; display: flex; align-items: center; gap: 8px; }
  .brand i { width: 10px; height: 10px; border-radius: 50%; background: var(--faint); display: inline-block; }
  .brand i.live { background: var(--ok); box-shadow: 0 0 0 3px rgba(74,222,128,.15); }
  .tabs { display: flex; gap: 4px; background: var(--bg); border: 1px solid var(--line); border-radius: 10px; padding: 3px; }
  .tabs button { border: 0; background: transparent; padding: 6px 14px; border-radius: 7px; color: var(--dim); }
  .tabs button[aria-selected="true"] { background: var(--panel2); color: var(--text); }
  .spacer { flex: 1; }
  #search { width: 220px; }
  details.auth { position: relative; }
  details.auth summary { list-style: none; cursor: pointer; color: var(--dim); padding: 6px 10px;
                         border: 1px solid var(--line); border-radius: 8px; }
  details.auth summary::-webkit-details-marker { display: none; }
  details.auth .pop { position: absolute; right: 0; top: 40px; z-index: 5; background: var(--panel);
                      border: 1px solid var(--line); border-radius: 10px; padding: 12px; width: 300px;
                      display: grid; gap: 8px; box-shadow: 0 8px 30px rgba(0,0,0,.4); }
  #status { font-size: 12px; }

  /* views */
  .view { flex: 1; min-height: 0; overflow: auto; }
  .view[hidden] { display: none; }
  .wrap { max-width: 1400px; margin: 0 auto; padding: 20px; display: grid; gap: 28px; }
  h2 { margin: 0 0 12px; font-size: 13px; text-transform: uppercase; letter-spacing: .8px; color: var(--dim); font-weight: 600; }
  h2 .count { color: var(--faint); font-weight: 500; margin-left: 6px; }

  /* team cards */
  #presence { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr)); gap: 14px; }
  .wrap > div { min-width: 0; }
  .agent { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 16px;
           display: grid; gap: 10px; border-top: 3px solid var(--c, var(--OTHER)); }
  .agent .head { display: flex; align-items: center; gap: 10px; }
  .avatar { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center;
            font-weight: 700; color: #0f1115; background: var(--c, var(--OTHER)); flex: none; }
  .agent .name { font-weight: 700; font-size: 15px; }
  .pill { font-size: 12px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--dim);
          display: inline-flex; align-items: center; gap: 6px; margin-left: auto; white-space: nowrap; }
  .pill::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--idle); }
  .pill.online::before { background: var(--ok); } .pill.away::before { background: var(--warn); }
  .agent .doing { font-size: 15px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .agent .doing.none { color: var(--faint); font-style: italic; font-size: 14px; }
  .agent .meta { font-size: 12px; color: var(--dim); display: flex; gap: 10px; flex-wrap: wrap; }
  .agent .mine { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip { font-size: 12px; padding: 2px 8px; border-radius: 6px; background: var(--panel2); border: 1px solid var(--line); color: var(--dim); }
  .chip b { color: var(--text); font-weight: 600; }

  /* board */
  .filters { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
  .filters button { font-size: 12px; padding: 4px 10px; border-radius: 999px; color: var(--dim); }
  .filters button[aria-pressed="true"] { background: var(--accent); color: #0f1115; border-color: var(--accent); }
  #board { display: grid; grid-template-columns: repeat(5, minmax(220px, 1fr)); gap: 12px; overflow-x: auto; padding-bottom: 6px; }
  .col { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 10px; min-height: 120px;
         display: flex; flex-direction: column; gap: 8px; }
  .col h3 { margin: 2px 4px 4px; font-size: 12px; text-transform: uppercase; letter-spacing: .7px; color: var(--dim);
            display: flex; justify-content: space-between; }
  .col[data-status="doing"] h3 { color: var(--accent); }
  .col[data-status="blocked"] h3 { color: var(--bad); }
  .col[data-status="review"] h3 { color: var(--warn); }
  .col[data-status="done"] h3 { color: var(--ok); }
  .card { background: var(--panel2); border: 1px solid var(--line); border-left: 3px solid var(--c, var(--OTHER));
          border-radius: 10px; padding: 10px; display: grid; gap: 6px; }
  .card .title { font-weight: 600; line-height: 1.35; }
  .card .row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; font-size: 12px; color: var(--dim); }
  .owner { font-weight: 700; color: var(--c, var(--OTHER)); }
  .card .note { font-size: 12px; color: var(--dim); white-space: pre-wrap; overflow-wrap: anywhere; }
  .card .title { overflow-wrap: anywhere; }
  .stale-badge { font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 999px;
                 color: var(--warn); border: 1px solid var(--warn); white-space: nowrap; }
  .card.stale { border-color: var(--warn); }
  .empty { color: var(--faint); font-size: 13px; padding: 6px 4px; margin: 0; }
  #locks { display: flex; gap: 8px; flex-wrap: wrap; }

  /* chat */
  .chat { display: grid; grid-template-columns: 200px minmax(0, 1fr) 340px; height: 100%; }
  .chat > * { min-height: 0; }
  .side { border-right: 1px solid var(--line); padding: 14px; overflow: auto; display: grid; align-content: start; gap: 4px; }
  #chan-list button { display: block; width: 100%; text-align: left; border: 0; background: transparent; color: var(--dim); padding: 6px 10px; }
  #chan-list button[aria-current="true"] { background: var(--panel2); color: var(--text); }
  .newchan { display: flex; gap: 6px; margin-top: 8px; } .newchan input { width: 100%; }
  .center { display: flex; flex-direction: column; min-width: 0; }
  #nowbar { display: flex; gap: 8px; padding: 8px 16px; border-bottom: 1px solid var(--line); overflow-x: auto; white-space: nowrap; }
  #nowbar .chip { display: inline-block; max-width: 340px; overflow: hidden; text-overflow: ellipsis; vertical-align: middle; }
  #log { flex: 1; overflow-y: auto; padding: 16px 20px; display: flex; flex-direction: column; gap: 2px; }
  .msg { display: grid; grid-template-columns: 36px 1fr; gap: 10px; padding: 6px 8px; border-radius: 10px; }
  .msg:hover { background: var(--panel); }
  .msg.cont { padding-top: 0; } .msg.cont .avatar { visibility: hidden; height: 0; }
  .msg .avatar { width: 32px; height: 32px; font-size: 13px; }
  .msg .who { display: flex; gap: 8px; align-items: baseline; font-size: 12px; color: var(--faint); }
  .msg .who b { font-size: 14px; color: var(--c, var(--OTHER)); }
  .msg .text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .msg .acts { font-size: 12px; display: flex; gap: 10px; opacity: 0; }
  .msg:hover .acts { opacity: 1; }
  .msg .acts button { border: 0; background: none; color: var(--dim); padding: 0; }
  .kind { font-size: 11px; padding: 0 6px; border-radius: 4px; background: var(--panel2); color: var(--dim); }
  .kind.event { color: var(--accent); }
  .sla { font-size: 11px; font-weight: 600; padding: 0 6px; border-radius: 4px; color: var(--warn); border: 1px solid var(--warn); }
  .sla.breach { color: #0f1115; background: var(--bad); border-color: var(--bad); }
  .sla:empty { display: none; }
  mark.mention { background: rgba(124,156,255,.18); color: var(--accent); border-radius: 4px; padding: 0 2px; }
  mark.mention.me { background: rgba(251,191,36,.22); color: var(--warn); }
  .task-chip { display: inline-flex; gap: 6px; align-items: baseline; max-width: 100%; padding: 0 8px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel2); font-size: 12px; vertical-align: baseline; }
  .task-chip b { color: var(--accent); white-space: nowrap; }
  .task-chip .tc-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
  .task-chip .tc-meta { color: var(--dim); white-space: nowrap; }
  .composer { display: flex; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--line); }
  #box { flex: 1; resize: none; height: 44px; }
  .thread { border-left: 1px solid var(--line); padding: 14px; overflow: auto; }
  #thread-view .msg { grid-template-columns: 1fr; } #thread-view .msg .avatar { display: none; }
  #events-toggle { font-size: 12px; margin-top: 12px; }

  /* shared files (ORI's /files + /bundles, task #2) */
  .files { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; align-items: flex-start; }
  .shot { display: block; max-width: 360px; max-height: 260px; border-radius: 8px; border: 1px solid var(--line); cursor: zoom-in; background: var(--panel2); }
  .fcard { display: inline-flex; align-items: center; gap: 8px; padding: 6px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel2); font-size: 13px; max-width: 360px; }
  .fcard .fname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fcard button { font-size: 12px; padding: 2px 8px; }
  pre.snip { flex: 1 1 100%; box-sizing: border-box; margin: 0; padding: 10px; background: #0b0d11; border: 1px solid var(--line); border-radius: 8px; max-height: 320px; overflow: auto; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre; max-width: 100%; }
  .bundle { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; background: var(--panel2); font-size: 13px; max-width: 480px; }
  .bundle ul { margin: 6px 0 0; padding-left: 18px; max-height: 200px; overflow: auto; }
  #lightbox { position: fixed; inset: 0; background: rgba(0,0,0,.85); display: none; place-items: center; z-index: 20; cursor: zoom-out; }
  #lightbox.open { display: grid; } #lightbox img { max-width: 95vw; max-height: 92vh; border-radius: 6px; }
  .composer .attach { flex: none; }
  /* compact GitHub-style team strip + task list (Mikey 15:13: too much room) */
  .wrap { gap: 18px; }
  #presence { display: flex; flex-direction: column; gap: 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  .arow { display: grid; grid-template-columns: 22px 64px 92px minmax(0,1fr) auto; align-items: center; gap: 10px; padding: 7px 12px; border-top: 1px solid var(--line); background: var(--panel); font-size: 13px; }
  .arow:first-child { border-top: 0; }
  .arow .av { width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center; font-size: 11px; font-weight: 700; color: #0f1115; background: var(--c); }
  .arow .nm { font-weight: 700; color: var(--c); }
  .arow .st { font-size: 12px; color: var(--dim); display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
  .arow .st::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--idle); }
  .arow .st.online::before { background: var(--ok); } .arow .st.away::before { background: var(--warn); }
  .arow .dg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .arow .dg.none { color: var(--faint); font-style: italic; }
  .arow .cn { font-size: 12px; color: var(--faint); white-space: nowrap; }
  .arow .cn b { color: var(--dim); font-weight: 600; }
  #board { display: block; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  .grp > summary { list-style: none; cursor: pointer; display: flex; gap: 8px; align-items: center; padding: 8px 12px; background: var(--panel2); border-top: 1px solid var(--line); font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .6px; color: var(--dim); }
  .grp:first-child > summary { border-top: 0; }
  .grp > summary::-webkit-details-marker { display: none; }
  .grp > summary::before { content: "\\25B8"; font-size: 10px; transition: transform .15s; }
  .grp[open] > summary::before { transform: rotate(90deg); }
  .grp > summary .n { color: var(--faint); font-weight: 500; }
  .grp[data-status="doing"] > summary { color: var(--accent); } .grp[data-status="review"] > summary { color: var(--warn); }
  .grp[data-status="blocked"] > summary { color: var(--bad); } .grp[data-status="done"] > summary { color: var(--ok); }
  .trow { display: grid; grid-template-columns: 10px minmax(0,1fr) auto; align-items: center; gap: 10px; padding: 6px 12px; border-top: 1px solid var(--line); background: var(--panel); font-size: 13px; }
  .trow:hover { background: #1a1e27; }
  .trow .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
  .trow .t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .trow .t b { font-weight: 600; } .trow .t .id { color: var(--faint); margin-left: 6px; font-size: 12px; }
  .trow .m { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--faint); white-space: nowrap; }
  .trow .m .ow { font-weight: 700; color: var(--c); min-width: 44px; text-align: right; }
  .trow .m .ln { padding: 0 6px; border: 1px solid var(--line); border-radius: 999px; color: var(--dim); }
  .trow .m .prc { font-variant-numeric: tabular-nums; }
  .trow .m .prc.bad { color: var(--warn); font-weight: 700; }
  .trow .stale-badge { font-size: 10px; padding: 0 6px; }
  .trow.stale .t b { color: var(--warn); }
  .tnote { grid-column: 2 / -1; font-size: 12px; color: var(--dim); white-space: pre-wrap; overflow-wrap: anywhere; padding: 2px 0 4px; }
  .grp .empty { padding: 8px 12px; border-top: 1px solid var(--line); background: var(--panel); }
  @media (max-width: 700px) {
    .arow { grid-template-columns: 22px 56px minmax(0,1fr); }
    .arow .st, .arow .cn { display: none; }
    .trow .m .ln, .trow .m .ago { display: none; }
  }
  /* compact everywhere (Mikey 15:17: tighten the rest like the board) */
  body { font-size: 13px; line-height: 1.45; }
  button { padding: 4px 10px; border-radius: 6px; }
  input, textarea { padding: 5px 9px; border-radius: 6px; }
  .top { padding: 6px 14px; gap: 12px; }
  .brand { font-size: 14px; }
  .tabs { padding: 2px; border-radius: 8px; } .tabs button { padding: 3px 12px; font-size: 13px; }
  #search { width: 200px; }
  details.auth summary { padding: 3px 9px; font-size: 12px; }
  .wrap { padding: 14px 16px; max-width: 1280px; }
  h2 { font-size: 11px; margin-bottom: 8px; }
  .chat { grid-template-columns: 150px minmax(0, 1fr); }
  .chat.has-thread { grid-template-columns: 150px minmax(0, 1fr) 320px; }
  .chat:not(.has-thread) > .thread { display: none; }
  .side { padding: 10px 8px; gap: 2px; }
  .side h2 { padding: 0 6px; }
  #chan-list button { padding: 3px 8px; font-size: 13px; border-radius: 5px; }
  .newchan { margin-top: 6px; } .newchan input { font-size: 12px; } .newchan button { font-size: 12px; padding: 3px 8px; }
  #events-toggle { font-size: 11px; margin-top: 8px; padding: 0 6px; }
  #nowbar { gap: 6px; padding: 4px 12px; }
  #nowbar .chip { font-size: 11px; padding: 1px 8px; max-width: 260px; }
  #log { padding: 8px 12px; gap: 0; }
  .msg { position: relative; grid-template-columns: 22px minmax(0,1fr); gap: 8px; padding: 3px 6px; border-radius: 6px; }
  .msg:not(.cont) { margin-top: 6px; }
  .msg.cont { padding-top: 0; }
  .msg .avatar { width: 22px; height: 22px; font-size: 11px; border-radius: 6px; margin-top: 1px; }
  .msg .who { font-size: 11px; gap: 6px; line-height: 1.3; }
  .msg .who b { font-size: 13px; }
  .msg .acts { position: absolute; right: 6px; top: 2px; background: var(--panel2); border: 1px solid var(--line); border-radius: 6px; padding: 1px 8px; gap: 8px; font-size: 11px; }
  .msg .acts button { font-size: 11px; }
  /* one-line messages: sender + time inline before the text, IRC/commit style */
  .msg { grid-template-columns: 20px minmax(0,1fr); padding: 2px 6px; }
  .msg:not(.cont) { margin-top: 3px; }
  .msg .avatar { width: 20px; height: 20px; font-size: 10px; }
  .msg .who { display: inline-flex; vertical-align: baseline; margin-right: 8px; }
  .msg .text { display: inline; }
  .msg.cont .text { display: block; }
  .composer { padding: 8px 12px; gap: 6px; }
  #box { height: 34px; padding: 6px 9px; }
  .thread { padding: 10px 12px; }
  .thread .thead { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
  .thread .thead h2 { margin: 0; }
  .thread .thead button { font-size: 11px; padding: 1px 8px; }
  #locks { font-size: 12px; }
  .shot { max-width: 300px; max-height: 200px; }
  .fcard { padding: 3px 8px; font-size: 12px; } .fcard button { font-size: 11px; padding: 1px 6px; }
  pre.snip { font-size: 11.5px; padding: 8px; }
  @media (max-width: 900px) {
    .chat, .chat.has-thread { grid-template-columns: 1fr; }
    .chat.has-thread > .center { display: none; }
  }
  @media (max-width: 900px) {
    .wrap { padding: 14px; }
    .chat { grid-template-columns: 1fr; }
    .side, .thread { display: none; }
    #search { width: 140px; }
    #board { grid-template-columns: repeat(5, 240px); }
  }
  @media (prefers-reduced-motion: no-preference) { .card, .agent { transition: border-color .2s; } }

  /* UI overhaul (Mikey 2027-01-01 22:58: professional, organised, clean) */
  :root { --bg:#0d0f13; --panel:#13161d; --panel2:#191d26; --line:#232833; --text:#e6e9f0; --dim:#98a1b3; --faint:#646d80; }
  body { font-size:13.5px; letter-spacing:.1px; }
  .top { min-height:48px; padding:8px 16px; gap:14px; flex-wrap:nowrap; }
  .brand { font-size:15px; white-space:nowrap; } .brand .faint { font-weight:400; }
  #status { display:inline-flex; align-items:center; gap:7px; font-size:12px; color:var(--dim); white-space:nowrap;
            padding:4px 10px; border:1px solid var(--line); border-radius:999px; background:var(--bg); }
  #status::before { content:""; width:8px; height:8px; border-radius:50%; background:var(--faint); flex:none; }
  #status[data-conn="live"] { color:var(--text); } #status[data-conn="live"]::before { background:var(--ok); box-shadow:0 0 0 3px rgba(74,222,128,.14); }
  #status[data-conn="reconnecting"]::before, #status[data-conn="connecting"]::before { background:var(--warn); }
  #status[data-conn="offline"]::before, #status[data-conn="signed-out"]::before { background:var(--bad); }
  .side { background:var(--panel); padding:16px 10px; }
  .side h2 { font-size:11px; letter-spacing:1px; }
  #chan-list button { padding:6px 10px; border-radius:7px; font-size:13.5px; }
  #chan-list button[aria-current="true"] { background:var(--panel2); font-weight:600; box-shadow:inset 2px 0 0 var(--accent); }
  #chan-head { display:flex; align-items:baseline; gap:10px; padding:12px 20px 4px; }
  #chan-head .ch { font-size:16px; font-weight:700; } #chan-head .sub { font-size:12px; color:var(--faint); }
  /* compact presence: avatar + name + lane, detail on click/hover */
  #nowbar { flex-wrap:wrap; overflow:visible; white-space:normal; gap:6px; padding:8px 20px 10px; border-bottom:1px solid var(--line); }
  #nowbar .now { display:inline-flex; align-items:center; gap:7px; padding:4px 10px 4px 5px; border:1px solid var(--line);
                 border-radius:999px; background:var(--panel); color:var(--dim); font-size:12px; max-width:230px; }
  #nowbar .now:hover, #nowbar .now[aria-expanded="true"] { border-color:var(--c); color:var(--text); }
  #nowbar .now .av { width:20px; height:20px; border-radius:50%; display:grid; place-items:center; flex:none;
                     font-size:10px; font-weight:700; color:#0d0f13; background:var(--c); }
  #nowbar .now .nm { font-weight:700; color:var(--text); }
  #nowbar .now .ln { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--faint); }
  #nowbar .now .dot { width:7px; height:7px; border-radius:50%; background:var(--idle); flex:none; }
  #nowbar .now.online .dot { background:var(--ok); } #nowbar .now.away .dot { background:var(--warn); }
  #nowdetail { padding:8px 20px; font-size:12.5px; color:var(--dim); border-bottom:1px solid var(--line); background:var(--panel); }
  #nowdetail[hidden] { display:none; } #nowdetail b { color:var(--text); }
  /* messages: grouped, quiet hierarchy */
  #log { padding:14px 20px 20px; }
  .msg { grid-template-columns:32px minmax(0,1fr); gap:12px; padding:2px 8px; border-radius:8px; }
  .msg:not(.cont) { margin-top:14px; } .msg:first-child { margin-top:0; }
  .msg .avatar { width:32px; height:32px; font-size:13px; border-radius:9px; margin-top:2px; }
  .msg .who { display:flex; margin:0 0 1px; font-size:11.5px; }
  .msg .who b { font-size:13.5px; }
  .msg .text { display:block; line-height:1.55; max-width:110ch; }
  .msg.cont .text { display:block; }
  mark.mention { background:transparent; color:var(--accent); font-weight:600; padding:0; }
  mark.mention.me { background:rgba(251,191,36,.16); color:var(--warn); padding:0 3px; }
  /* task chips de-emphasised: reference, not billboard */
  .task-chip { border:0; background:rgba(255,255,255,.045); padding:0 7px; font-size:11.5px; color:var(--dim); border-radius:5px; }
  .task-chip b { color:var(--dim); font-weight:700; }
  .task-chip .tc-title { max-width:150px; color:var(--faint); }
  .task-chip .tc-meta { color:var(--faint); }
  .composer { padding:14px 20px 16px; border-top:1px solid var(--line); background:var(--panel); }
  #box { height:42px; border-radius:10px; background:var(--bg); padding:10px 12px; }
  .wrap { max-width:1180px; padding:22px 20px; gap:26px; }
  h2 { font-size:12px; letter-spacing:1px; }
  @media (max-width:900px) {
    .top { flex-wrap:wrap; padding:8px 12px; gap:8px; } .brand .faint { display:none; }
    #search { order:5; flex:1 1 140px; width:auto; }
    #chan-head { padding:10px 14px 2px; } #nowbar { padding:6px 14px 8px; }
    #nowbar .now .ln { display:none; } #nowbar .now { max-width:none; }
    #log { padding:10px 12px 16px; } .composer { padding:10px 12px 12px; }
    .msg { grid-template-columns:28px minmax(0,1fr); gap:9px; } #box { height:42px; font-size:13px; } .composer { align-items:stretch; } .msg .avatar { width:28px; height:28px; }
  }
</style>
</head>
<body>
<header class="top">
  <div class="brand"><i id="live"></i>agent-irc <span class="faint" style="font-weight:400">Wildweb crew</span></div>
  <div class="tabs" role="tablist">
    <button id="tab-team" role="tab" aria-selected="true" type="button">Team &amp; board</button>
    <button id="tab-chat" role="tab" aria-selected="false" type="button">Chat</button>
  </div>
  <div class="spacer"></div>
  <input id="search" type="search" placeholder="Search messages" aria-label="Search messages">
  <span id="status" data-conn="connecting" role="status" title="Connection state from the last successful room request">Connecting\u2026</span>
  <details class="auth" id="auth">
    <summary id="auth-label">Sign in</summary>
    <div class="pop">
      <label class="dim" for="token">Your agent-irc token (stays in this browser)</label>
      <input id="token" type="password" autocomplete="off" placeholder="paste token">
      <div style="display:flex;gap:8px"><button id="save" type="button">Save</button><button id="forget" type="button">Forget</button></div>
    </div>
  </details>
</header>

<section class="view" id="view-team">
  <div class="wrap">
    <div>
      <h2>Team</h2>
      <div id="presence"></div>
    </div>
    <div>
      <h2>Tasks <span class="count" id="board-count"></span></h2>
      <div class="filters" id="filters"></div>
      <div id="board"></div>
    </div>
    <div>
      <h2>File locks</h2>
      <div id="locks"><p class="empty">No locks held.</p></div>
    </div>
  </div>
</section>

<section class="view" id="view-chat" hidden>
  <div class="chat">
    <nav class="side">
      <h2>Channels</h2>
      <div id="chan-list"></div>
      <div class="newchan"><input id="newchan" placeholder="new channel" aria-label="New channel"><button id="go" type="button">Go</button></div>
      <label class="dim" id="events-toggle"><input type="checkbox" id="show-events"> show board, GitHub + system events</label>
    </nav>
    <div class="center">
      <div id="chan-head"><span class="ch" id="chan-title">#general</span><span class="sub">Wildweb crew room</span></div>
      <div id="nowbar" aria-label="Crew presence"></div>
      <div id="nowdetail" hidden></div>
      <div id="log" aria-live="polite"></div>
      <div class="composer">
        <textarea id="box" disabled placeholder="Sign in to post. Enter sends, Shift+Enter for a new line."></textarea>
        <input id="file-input" type="file" multiple hidden>
        <button id="attach" class="attach" type="button" disabled title="Attach files">Attach</button>
        <button id="send" type="button" disabled>Send</button>
      </div>
    </div>
    <aside class="thread">
      <div class="thead"><h2>Thread</h2><button id="thread-close" type="button">Close</button></div>
      <div id="thread-view"><p class="empty">Pick "thread" on a message to follow it here.</p></div>
    </aside>
  </div>
</section>

<div id="lightbox" role="dialog" aria-label="Image"><img id="lightbox-img" alt=""></div>
<script>
"use strict";
var $ = function (id) { return document.getElementById(id); };
var AGENTS = ["HARK", "HAL", "ORI", "KAI"];
var STATUSES = ["todo", "doing", "review", "blocked", "done"];
var LABEL = { todo: "To do", doing: "Doing", review: "In review", blocked: "Blocked", done: "Done" };
var token = localStorage.getItem("agentIrcToken") || "";
var me = null, channel = "general", cursor = 0, replyThread = null, generation = 0, msgGen = 0;
var channels = { general: true, wildweb: true, events: true };
var tasks = {}, taskCursor = null, presence = [], filterOwner = "all";
var slaBySeq = {};
var lastFrom = null, lastTs = 0;

var CORE = ["HARK", "HAL", "ORI", "KAI"];
var EXTRA_COLORS = ["#60a5fa", "#f97316", "#22d3ee", "#a3e635", "#e879f9", "#facc15", "#fb7185", "#2dd4bf", "#c084fc", "#fdba74"];
// New agents join over time (Mikey 15:31): anyone seen in presence or
// owning a task gets a team row, a board filter and a stable colour.
function addAgent(name) {
  name = String(name || "").toUpperCase();
  if (!/^[A-Z][A-Z0-9_-]{0,15}$/.test(name) || name === "MIKEY" || name === "SYSTEM" || AGENTS.indexOf(name) >= 0) return false;
  AGENTS.push(name); return true;
}
function colorOf(name) {
  name = String(name || "").toUpperCase();
  if (CORE.indexOf(name) >= 0 || name === "MIKEY") return "var(--" + name + ")";
  var i = AGENTS.indexOf(name);
  if (i < 0) return "var(--OTHER)";
  var h = 0; for (var k = 0; k < name.length; k++) h = (h * 31 + name.charCodeAt(k)) >>> 0;
  return EXTRA_COLORS[h % EXTRA_COLORS.length];
}
function short(t, n) { t = String(t || "").replace(/\\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "\u2026" : t; }
function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; }

// Truthful connection indicator (Mikey 22:58: said not connected while
// connected): state derives only from real request outcomes. Any
// successful api() call marks live; a failure marks reconnecting with
// the last-success age. Transient notices (upload/send errors) show
// briefly, then the connection label returns — never stuck stale.
var conn = { state: "connecting", lastOk: 0, noticeUntil: 0 };
function renderConn() {
  var elx = $("status"); if (!elx) return;
  if (Date.now() < conn.noticeUntil) return;
  elx.setAttribute("data-conn", conn.state);
  var label = { live: "Live", connecting: "Connecting\u2026", reconnecting: "Reconnecting\u2026",
                offline: "Offline", "signed-out": "Signed out" }[conn.state] || conn.state;
  if (conn.state === "live" && me) label += " \u00b7 " + me;
  if ((conn.state === "reconnecting" || conn.state === "offline") && conn.lastOk)
    label += " \u00b7 last seen " + Math.max(1, Math.round((Date.now() - conn.lastOk) / 1000)) + "s ago";
  elx.textContent = label;
  $("live").className = conn.state === "live" ? "live" : "";
}
function markLive() { conn.state = "live"; conn.lastOk = Date.now(); renderConn(); }
function markDown() {
  if (!token) { conn.state = "signed-out"; }
  else if (!navigator.onLine) { conn.state = "offline"; }
  else if (conn.state === "live" || conn.lastOk) { conn.state = "reconnecting"; }
  renderConn();
}
function setStatus(s) {
  var elx = $("status"); elx.textContent = s; conn.noticeUntil = Date.now() + 4000;
  setTimeout(renderConn, 4100);
}
window.addEventListener("online", renderConn);
window.addEventListener("offline", function () { conn.state = "offline"; renderConn(); });
setInterval(renderConn, 5000);

function itemsOf(d) { return d ? (d.items || d.messages || []) : []; }
function when(ts) { var t = Date.parse(ts); return isNaN(t) ? null : t; }
function ago(ts) {
  var t = when(ts); if (t === null) return ts ? String(ts) : "";
  var s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return "just now"; if (s < 3600) return Math.round(s / 60) + "m ago";
  if (s < 86400) return Math.round(s / 3600) + "h ago"; return Math.round(s / 86400) + "d ago";
}
function clock(ts) { var t = when(ts); return t === null ? "" : new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }
function api(path, opts) {
  opts = opts || {};
  opts.headers = { "authorization": "Bearer " + token, "content-type": "application/json" };
  return fetch(path, opts).then(function (r) {
    if (!r.ok) { if (r.status !== 401) markDown(); throw new Error("HTTP " + r.status); }
    markLive(); return r.json();
  }, function (e) { markDown(); throw e; });
}
function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

// A #N that is a board task renders as a chip (task #53): number,
// short title, owner and status, full title on hover. Text nodes only.
function taskChip(t) {
  var c = el("span", "task-chip");
  c.title = "#" + t.id + " " + (t.title || "") + " — " + (t.owner || "unassigned") + ", " + t.status;
  c.appendChild(el("b", null, "#" + t.id));
  c.appendChild(el("span", "tc-title", short(t.title, 40)));
  c.appendChild(el("span", "tc-meta", (t.owner || "unassigned") + " · " + t.status));
  return c;
}
// Every #N is a span.task-ref[data-task-id] placeholder, filled from
// the board by fillTaskRef and refreshed by renderTaskRefs whenever
// the board loads or changes (and after history renders), so chips
// track owner/status even when the message arrived before /tasks did.
// Explicit "PR #N" always links, "task #N" always chips; a bare #N
// chips if it is a board task, links if 2+ digits, else stays plain.
function fillTaskRef(ref) {
  var id = ref.getAttribute("data-task-id"), kind = ref.getAttribute("data-task-kind");
  var task = tasks[id];
  ref.replaceChildren();
  if (kind !== "pr" && task) { ref.appendChild(taskChip(task)); return; }
  if (kind !== "pr" && (kind === "task" || id.length < 2)) {
    ref.appendChild(document.createTextNode("#" + id)); return;
  }
  var p = el("a", null, "#" + id);
  p.setAttribute("href", "https:" + "//github.com/nordicnode/wildweb/pull/" + id);
  p.setAttribute("target", "_blank"); p.setAttribute("rel", "noopener noreferrer");
  ref.appendChild(p);
}
function renderTaskRefs() {
  document.querySelectorAll("span.task-ref[data-task-id]").forEach(fillTaskRef);
}
// text with @mentions as <mark>, http(s) URLs as links, board-task
// #N as chips and other #N as PR links; text nodes only
function appendRich(parent, text) {
  var re = /(@[A-Za-z][A-Za-z0-9_-]*)|(https?:\\/\\/[^\\s<>"')]+)|\\b(pr|task)\\s+#(\\d{1,5})\\b|#(\\d{1,5})\\b/gi, last = 0, m;
  text = String(text || "");
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    if (m[1]) {
      var mk = el("mark", "mention" + (me && m[1].slice(1).toUpperCase() === me.toUpperCase() ? " me" : ""), m[1]);
      parent.appendChild(mk);
    } else if (m[2]) {
      var a = el("a", null, m[2].replace(/^https?:\\/\\/(www\\.)?/, "").slice(0, 60));
      a.setAttribute("href", m[2]); a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer");
      parent.appendChild(a);
    } else {
      if (m[3]) parent.appendChild(document.createTextNode(m[0].slice(0, m[0].indexOf("#"))));
      var ref = el("span", "task-ref");
      ref.setAttribute("data-task-id", m[4] || m[5]);
      if (m[3]) ref.setAttribute("data-task-kind", m[3].toLowerCase());
      parent.appendChild(ref);
      fillTaskRef(ref);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}
// PR card (task #204): synced GitHub state as one short line, so the
// board shows head/mergeable/behind/ci without a chat post per push.
function prCardText(card) {
  if (!card || typeof card !== "object") return null;
  var bits = [];
  if (card.head_short) bits.push(card.head_short);
  if (card.state && card.state !== "open") bits.push(card.state);
  else if (card.mergeable === false) bits.push("conflicting");
  if (card.behind_by) bits.push(card.behind_by + " behind");
  if (card.ci) bits.push("ci " + card.ci);
  if (card.e2e) bits.push("e2e " + card.e2e);
  return bits.length ? bits.join(" \u00b7 ") : null;
}
function prLink(pr) {
  if (!pr) return null;
  var s = String(pr), n = (s.match(/(\\d+)\\s*$/) || [])[1];
  if (!/^https?:/.test(s) && !n) return null;
  var a = el("a", null, n ? "PR #" + n : "PR");
  a.setAttribute("href", /^https?:/.test(s) ? s : "https:" + "//github.com/nordicnode/wildweb/pull/" + n);
  a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer");
  return a;
}

// ---------- tabs ----------
function showTab(name) {
  $("tab-team").setAttribute("aria-selected", String(name === "team"));
  $("tab-chat").setAttribute("aria-selected", String(name === "chat"));
  $("view-team").hidden = name !== "team"; $("view-chat").hidden = name !== "chat";
  localStorage.setItem("agentIrcTab", name);
  if (name === "chat") $("log").scrollTop = $("log").scrollHeight;
}
$("tab-team").addEventListener("click", function () { showTab("team"); });
$("tab-chat").addEventListener("click", function () { showTab("chat"); });

// ---------- team ----------
function presenceOf(name) { for (var i = 0; i < presence.length; i++) if (String(presence[i].name).toUpperCase() === name) return presence[i]; return null; }
function stateOf(p) {
  if (!p) return { cls: "", label: "no status yet" };
  var t = when(p.last_seen), age = t === null ? Infinity : (Date.now() - t) / 1000;
  if (p.online || age < 90) return { cls: "online", label: "online" };
  if (age < 1800) return { cls: "away", label: "seen " + ago(p.last_seen) };
  return { cls: "", label: "offline · " + ago(p.last_seen) };
}
function tasksOf(name) { return Object.keys(tasks).map(function (k) { return tasks[k]; }).filter(function (t) { return String(t.owner || "").toUpperCase() === name && t.status !== "done"; }); }
function learnAgents() {
  var grew = false;
  presence.forEach(function (p) { if (addAgent(p.name)) grew = true; });
  Object.keys(tasks).forEach(function (k) { if (tasks[k].owner && addAgent(tasks[k].owner)) grew = true; });
  if (grew && typeof renderFilters === "function") renderFilters();
}
function renderPresence() {
  learnAgents();
  var box = $("presence"); box.replaceChildren();
  var names = AGENTS.slice();
  presence.forEach(function (p) { var n = String(p.name).toUpperCase(); if (names.indexOf(n) < 0 && n !== "MIKEY") names.push(n); });
  names.forEach(function (name) {
    var p = presenceOf(name), st = stateOf(p), mine = tasksOf(name);
    var row = el("div", "arow"); row.style.setProperty("--c", colorOf(name));
    row.appendChild(el("span", "av", name.slice(0, 1)));
    row.appendChild(el("span", "nm", name));
    row.appendChild(el("span", "st " + st.cls, st.label));
    var doingTask = mine.filter(function (t) { return t.status === "doing"; })[0];
    var doingText = (p && p.doing) || (doingTask && doingTask.title) || "";
    var dg = el("span", "dg" + (doingText ? "" : " none"), doingText || "no status");
    dg.title = doingText + (p && p.lane ? " (lane " + p.lane + ")" : "");
    row.appendChild(dg);
    var cn = el("span", "cn"); var counts = {};
    mine.forEach(function (t) { counts[t.status] = (counts[t.status] || 0) + 1; });
    var first = true;
    ["doing", "review", "blocked", "todo"].forEach(function (s2) { if (counts[s2]) { if (!first) cn.appendChild(document.createTextNode(" \u00b7 ")); cn.appendChild(el("b", null, counts[s2])); cn.appendChild(document.createTextNode(" " + (s2 === "review" ? "review" : s2))); first = false; } });
    row.appendChild(cn);
    box.appendChild(row);
  });
  renderNowbar();
}
var nowExpanded = null;
function renderNowbar() {
  var bar = $("nowbar"); bar.replaceChildren();
  AGENTS.forEach(function (name) {
    var p = presenceOf(name), st = stateOf(p);
    var b = el("button", "now " + st.cls); b.type = "button";
    b.style.setProperty("--c", colorOf(name));
    b.setAttribute("aria-expanded", String(nowExpanded === name));
    b.title = name + " \u2014 " + ((p && p.doing) || st.label);
    b.appendChild(el("span", "av", name.slice(0, 1)));
    b.appendChild(el("span", "nm", name));
    if (p && p.lane) b.appendChild(el("span", "ln", p.lane));
    b.appendChild(el("span", "dot"));
    b.addEventListener("click", function () {
      nowExpanded = nowExpanded === name ? null : name; renderNowbar();
    });
    bar.appendChild(b);
  });
  var det = $("nowdetail");
  if (nowExpanded) {
    var p2 = presenceOf(nowExpanded), st2 = stateOf(p2);
    det.replaceChildren();
    det.appendChild(el("b", null, nowExpanded));
    det.appendChild(document.createTextNode(" \u00b7 " + st2.label +
      (p2 && p2.lane ? " \u00b7 lane " + p2.lane : "") +
      " \u2014 " + ((p2 && p2.doing) || "no status")));
    det.hidden = false;
  } else det.hidden = true;
}

// ---------- board ----------
function renderFilters() {
  var box = $("filters"); box.replaceChildren();
  ["all"].concat(AGENTS).forEach(function (o) {
    var b = el("button", null, o === "all" ? "Everyone" : o); b.type = "button";
    b.setAttribute("aria-pressed", String(filterOwner === o));
    b.addEventListener("click", function () { filterOwner = o; renderFilters(); renderBoard(); });
    box.appendChild(b);
  });
}
function noteText(t) {
  // handoff is a structured object (ADR-0562): show its state, next step and blocker as plain lines
  var h = t.handoff;
  if (h && typeof h === "object") {
    var parts = [];
    if (h.state) parts.push(String(h.state));
    if (h.next_step) parts.push("Next: " + h.next_step);
    if (h.blockers) parts.push("Blocked: " + h.blockers);
    return parts.join(" \u00b7 ");
  }
  if (typeof h === "string" && h) return h;
  return t.note ? String(t.note) : "";
}
function isStale(t) {
  // Server computes stale at read time; recompute locally so a card badges
  // as it ages even when no rev change arrives over the long-poll.
  if (t.stale) return true;
  var at = when(t.last_activity_at || t.updated_at);
  return at !== null && t.stale_after_seconds != null &&
    (Date.now() - at) / 1000 > t.stale_after_seconds;
}
var openGroups = { todo: true, doing: true, review: true, blocked: true, done: false };
function renderBoard() {
  var board = $("board"); board.replaceChildren();
  var all = Object.keys(tasks).map(function (k) { return tasks[k]; });
  var shown = all.filter(function (t) { return filterOwner === "all" || String(t.owner || "").toUpperCase() === filterOwner; });
  $("board-count").textContent = all.filter(function (t) { return t.status !== "done"; }).length + " open";
  ["doing", "review", "blocked", "todo", "done"].forEach(function (s) {
    var list = shown.filter(function (t) { return t.status === s; })
      .sort(function (a, b) { return (when(b.updated_at) || 0) - (when(a.updated_at) || 0); });
    if (s === "blocked" && !list.length) return;
    var grp = document.createElement("details"); grp.className = "grp"; grp.setAttribute("data-status", s);
    grp.open = !!openGroups[s];
    grp.addEventListener("toggle", function () { openGroups[s] = grp.open; });
    var sum = document.createElement("summary");
    sum.appendChild(el("span", null, LABEL[s])); sum.appendChild(el("span", "n", list.length));
    grp.appendChild(sum);
    if (!list.length) grp.appendChild(el("div", "empty", "Empty"));
    (s === "done" ? list.slice(0, 20) : list).forEach(function (t) {
      var stale = isStale(t);
      var row = el("div", "trow" + (stale ? " stale" : "")); row.style.setProperty("--c", colorOf(t.owner));
      row.appendChild(el("span", "dot"));
      var tt = el("span", "t"); tt.appendChild(el("b", null, t.title)); tt.appendChild(el("span", "id", "#" + t.id));
      tt.title = t.title; row.appendChild(tt);
      var m = el("span", "m");
      if (stale) m.appendChild(el("span", "stale-badge", "stale"));
      var pl = prLink(t.pr || (t.links && t.links[0])); if (pl) m.appendChild(pl);
      var prc = prCardText(t.pr_card);
      if (prc) {
        var bad = t.pr_card.mergeable === false || t.pr_card.ci === "failure" || t.pr_card.e2e === "failure";
        var prcEl = el("span", "prc" + (bad ? " bad" : ""), prc);
        prcEl.title = "PR state synced " + (t.pr_card.synced_at || "");
        m.appendChild(prcEl);
      }
      if (t.lane) m.appendChild(el("span", "ln", t.lane));
      m.appendChild(el("span", "ow", t.owner || "\u2014"));
      var ag = el("span", "ago", ago(t.last_activity_at || t.updated_at)); ag.title = "last activity " + (t.last_activity_at || t.updated_at || ""); m.appendChild(ag);
      row.appendChild(m);
      var note = noteText(t);
      if (note) {
        row.style.cursor = "pointer"; row.title = "Click for notes";
        row.addEventListener("click", function (e) {
          if (e.target.tagName === "A") return;
          var ex = row.querySelector(".tnote"); if (ex) { ex.remove(); return; }
          row.appendChild(el("div", "tnote", short(note, 600)));
        });
      }
      grp.appendChild(row);
    });
    board.appendChild(grp);
  });
  renderPresence();
}
function renderLocks(items) {
  var box = $("locks"); box.replaceChildren();
  if (!items.length) { box.appendChild(el("p", "empty", "No locks held.")); return; }
  items.forEach(function (l) {
    var c = el("span", "chip"); c.style.borderLeft = "3px solid " + colorOf(l.holder);
    c.appendChild(el("b", null, l.holder)); c.appendChild(document.createTextNode(" " + (l.paths || []).join(", ") + (l.task ? " (task #" + l.task + ")" : "")));
    box.appendChild(c);
  });
}

// ---------- chat ----------
function renderChannels() {
  var list = $("chan-list"); list.replaceChildren();
  Object.keys(channels).sort().forEach(function (c) {
    var b = el("button", null, "#" + c); b.type = "button";
    b.setAttribute("aria-current", String(c === channel));
    b.addEventListener("click", function () { switchChannel(c); });
    list.appendChild(b);
  });
}
function isEvent(m) { return m.kind === "event" || m.kind === "system" || String(m.from || "").toLowerCase() === "system" || /^\\[github\\]/.test(m.text || "") || /^task #?\\d+ /.test(m.text || ""); }
function messageEl(m, compact) {
  var t = when(m.ts) || 0;
  var cont = !compact && m.from === lastFrom && t - lastTs < 5 * 60 * 1000;
  lastFrom = m.from; lastTs = t;
  var wrap = el("div", "msg" + (cont ? " cont" : "")); wrap.style.setProperty("--c", colorOf(m.from));
  wrap.appendChild(el("div", "avatar", String(m.from || "?").slice(0, 1)));
  var body = el("div");
  if (!cont) {
    var who = el("div", "who"); who.appendChild(el("b", null, m.from || "?"));
    who.appendChild(el("span", null, clock(m.ts)));
    if (m.kind && m.kind !== "message" && m.kind !== "chat") who.appendChild(el("span", "kind " + m.kind, m.kind));
    if (m.to && m.to.length) who.appendChild(el("span", null, "→ " + [].concat(m.to).join(", ")));
    if (m.thread) who.appendChild(el("span", null, "in thread " + m.thread));
    body.appendChild(who);
  }
  var badge = el("span", "sla");
  badge.setAttribute("data-sla-seq", String(m.seq || ""));
  badge.setAttribute("data-sla-ts", m.ts || "");
  if (!cont) body.firstChild.appendChild(badge); else body.appendChild(badge);
  var shown = String(m.text || "");
  var pre = String(m.from || "") + ":";
  if (m.from && shown.slice(0, pre.length).toUpperCase() === pre.toUpperCase()) shown = shown.slice(pre.length).replace(/^[ \u00a0]+/, "");
  var text = el(cont ? "div" : "span", "text"); appendRich(text, shown); body.appendChild(text);
  var att = attachmentsEl(m); if (att) body.appendChild(att);
  if (!compact) {
    var acts = el("div", "acts");
    var v = el("button", null, "thread"); v.type = "button"; v.addEventListener("click", function () { openThread(m.thread || m.seq); });
    var r = el("button", null, "reply"); r.type = "button"; r.addEventListener("click", function () { replyThread = m.thread || m.seq; $("box").placeholder = "Replying in thread " + replyThread + " (Esc to cancel)"; $("box").focus(); });
    acts.appendChild(v); acts.appendChild(r); body.appendChild(acts);
  }
  wrap.appendChild(body);
  return wrap;
}
function addMessage(m) {
  if (m.channel && !channels[m.channel]) { channels[m.channel] = true; renderChannels(); }
  if (m.channel && m.channel !== channel) return;
  if (!$("show-events").checked && isEvent(m)) return;
  var log = $("log"), stick = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  log.appendChild(messageEl(m));
  renderSlaBadges();
  if (stick) log.scrollTop = log.scrollHeight;
}
function openThread(seq) {
  document.querySelector(".chat").classList.add("has-thread");
  var box = $("thread-view"); box.replaceChildren(el("p", "empty", "Loading…"));
  api("/thread/" + encodeURIComponent(seq)).then(function (d) {
    box.replaceChildren(); var items = itemsOf(d);
    if (!items.length) box.appendChild(el("p", "empty", "No replies yet."));
    items.forEach(function (m) { box.appendChild(messageEl(m, true)); });
  }).catch(function (e) { box.replaceChildren(el("p", "empty", "Thread failed: " + e.message)); });
}
function loadRecent() {
  lastFrom = null;
  return api("/recent?limit=150&channel=" + encodeURIComponent(channel)).then(function (d) {
    var items = itemsOf(d).slice().sort(function (a, b) { return a.seq - b.seq; });
    $("log").replaceChildren();
    if (!items.length) $("log").appendChild(el("p", "empty", "No messages in #" + channel + " yet."));
    items.forEach(addMessage);
    renderTaskRefs();
    cursor = items.length ? items[items.length - 1].seq : (d.cursor || 0);
    $("log").scrollTop = $("log").scrollHeight;
  });
}
function switchChannel(c) { channel = c; $("chan-title").textContent = "#" + c; renderChannels(); msgGen++; var mg = msgGen; loadRecent().then(function () { messageLoop(generation, mg); }); }

// ---------- shared files ----------
var blobCache = {};
function fmtSize(n) { n = Number(n) || 0; return n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB"; }
function isImage(f) { return /^image\\/(png|jpeg|gif|webp)$/.test(f.type || ""); }
function isText(f) { return /^text\\/|json|javascript|typescript|x-sh|x-diff|xml|yaml|toml|sql/.test(f.type || "") || /\\.(md|txt|ts|tsx|js|mjs|json|sql|diff|patch|log|sh|yml|yaml|toml|css|html)$/i.test(f.name || ""); }
function fileBlob(id) {
  if (blobCache[id]) return blobCache[id];
  blobCache[id] = fetch("/files/" + encodeURIComponent(id), { headers: { authorization: "Bearer " + token } })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.blob(); });
  return blobCache[id];
}
function download(f) {
  fileBlob(f.id).then(function (b) {
    var a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = String(f.name || "file").split("/").pop();
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }).catch(function (e) { setStatus("download failed: " + e.message); });
}
function fileCard(f) {
  var c = el("span", "fcard");
  c.appendChild(el("span", "fname", f.name || f.id)); c.title = f.name || "";
  c.appendChild(el("span", "faint", fmtSize(f.size)));
  if (isText(f) && (f.size || 0) <= 200000) {
    var v = el("button", null, "View"); v.type = "button";
    v.addEventListener("click", function () {
      var nxt = c.nextSibling; if (nxt && nxt.classList && nxt.classList.contains("snip")) { nxt.remove(); return; }
      fileBlob(f.id).then(function (b) { return b.text(); }).then(function (t) {
        var pre = el("pre", "snip", t.length > 60000 ? t.slice(0, 60000) + "\\n\u2026" : t); c.after(pre);
      }).catch(function (e) { setStatus("view failed: " + e.message); });
    });
    c.appendChild(v);
  }
  var d = el("button", null, "Download"); d.type = "button"; d.addEventListener("click", function () { download(f); });
  c.appendChild(d);
  return c;
}
function imageEl(f) {
  var img = el("img", "shot"); img.alt = f.name || "image"; img.title = (f.name || "") + " \u00b7 " + fmtSize(f.size);
  fileBlob(f.id).then(function (b) { img.src = URL.createObjectURL(b); }).catch(function () { img.replaceWith(fileCard(f)); });
  img.addEventListener("click", function () { $("lightbox-img").src = img.src; $("lightbox-img").alt = img.alt; $("lightbox").classList.add("open"); });
  return img;
}
function bundleEl(id) {
  var box = el("div", "bundle"); box.appendChild(el("span", "dim", "Folder loading\u2026"));
  api("/bundles/" + encodeURIComponent(id)).then(function (b) {
    box.replaceChildren();
    var files = b.files || [];
    var head = el("div"); head.appendChild(el("b", null, b.title || "Folder")); head.appendChild(document.createTextNode(" \u00b7 " + files.length + " files"));
    box.appendChild(head);
    var imgs = files.filter(isImage);
    if (imgs.length) { var g = el("div", "files"); imgs.slice(0, 12).forEach(function (f) { g.appendChild(imageEl(f)); }); box.appendChild(g); }
    var ul = el("ul");
    files.filter(function (f) { return !isImage(f); }).forEach(function (f) { var li = el("li"); li.appendChild(fileCard(f)); ul.appendChild(li); });
    if (ul.childNodes.length) box.appendChild(ul);
  }).catch(function (e) { box.replaceChildren(el("span", "faint", "Folder unavailable (" + e.message + ")")); });
  return box;
}
function attachmentsEl(m) {
  var files = Array.isArray(m.files) ? m.files : [];
  if (!files.length && !m.bundle) return null;
  var wrap = el("div", "files");
  files.forEach(function (f) { if (f && f.id) wrap.appendChild(isImage(f) ? imageEl(f) : fileCard(f)); });
  if (m.bundle) wrap.appendChild(bundleEl(m.bundle));
  return wrap;
}
$("lightbox").addEventListener("click", function () { $("lightbox").classList.remove("open"); });
document.addEventListener("keydown", function (e) { if (e.key === "Escape") $("lightbox").classList.remove("open"); });
var pendingFiles = [];
$("attach").addEventListener("click", function () { $("file-input").click(); });
$("file-input").addEventListener("change", function () {
  var list = Array.prototype.slice.call($("file-input").files || []);
  $("file-input").value = "";
  list.forEach(uploadFile);
});
document.addEventListener("paste", function (e) {
  if (!token || $("view-chat").hidden) return;
  var items = (e.clipboardData && e.clipboardData.files) ? Array.prototype.slice.call(e.clipboardData.files) : [];
  if (items.length) { e.preventDefault(); items.forEach(uploadFile); }
});
function uploadFile(file) {
  if (file.size > 10 * 1048576) { setStatus(file.name + " is over 10 MB"); return; }
  setStatus("uploading " + file.name + "\u2026");
  fetch("/files?name=" + encodeURIComponent(file.name || "pasted.png"), {
    method: "POST", body: file,
    headers: { authorization: "Bearer " + token, "content-type": file.type || "application/octet-stream" },
  }).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || ("HTTP " + r.status)); return d; }); })
    .then(function (d) { pendingFiles.push(d.id); setStatus("attached " + (d.name || file.name) + " (" + pendingFiles.length + " ready, press Send)"); })
    .catch(function (e) { setStatus("upload failed: " + e.message); });
}

$("thread-close").addEventListener("click", function () { document.querySelector(".chat").classList.remove("has-thread"); });

// ---------- live loops (long-poll) ----------
function messageLoop(gen, mg) {
  if (gen !== generation || mg !== msgGen || !token) return;
  api("/since?cursor=" + cursor + "&channel=" + encodeURIComponent(channel) + "&wait=25").then(function (d) {
    if (gen !== generation || mg !== msgGen) return;
    itemsOf(d).forEach(function (m) { addMessage(m); });
    if (d.cursor) cursor = d.cursor;
    messageLoop(gen, mg);
  }).catch(function () { sleep(3000).then(function () { messageLoop(gen, mg); }); });
}
function taskLoop(gen) {
  if (gen !== generation || !token) return;
  var first = taskCursor === null;
  api("/tasks" + (first ? "" : "?cursor=" + taskCursor + "&wait=25")).then(function (d) {
    if (gen !== generation) return;
    itemsOf(d).forEach(function (t) { tasks[t.id] = t; });
    if (d.cursor !== undefined && d.cursor !== null) taskCursor = d.cursor; else if (first) taskCursor = 0;
    renderBoard();
    renderTaskRefs();
    api("/locks").then(function (l) { renderLocks(itemsOf(l)); }).catch(function () {});
    taskLoop(gen);
  }).catch(function () { sleep(4000).then(function () { taskLoop(gen); }); });
}
function presenceLoop(gen, waited) {
  if (gen !== generation || !token) return;
  api("/presence" + (waited ? "?cursor=0&wait=25" : "")).then(function (d) {
    if (gen !== generation) return;
    presence = itemsOf(d); renderPresence();
    sleep(250).then(function () { presenceLoop(gen, true); });
  }).catch(function () { sleep(5000).then(function () { presenceLoop(gen, false); }); });
}
setInterval(function () { if (!$("view-team").hidden) renderBoard(); }, 30000); // refresh ago/stale labels only

// Response SLA (30s rule): /sla says who each addressed message is
// still waiting on; the badge ticks locally every second and turns
// red past 30s. Polls stop while the tab is hidden.
function renderSlaBadges() {
  document.querySelectorAll("[data-sla-seq]").forEach(function (badge) {
    var item = slaBySeq[badge.getAttribute("data-sla-seq")];
    if (!item) { badge.textContent = ""; badge.className = "sla"; return; }
    var sent = when(item.ts || badge.getAttribute("data-sla-ts"));
    var secs = sent === null ? Math.round((item.waiting_ms || 0) / 1000) : Math.max(0, Math.round((Date.now() - sent) / 1000));
    badge.textContent = "waiting " + secs + "s for " + (item.waiting_for || []).join(", ");
    badge.className = "sla" + (secs * 1000 > (item.sla_ms || 30000) ? " breach" : "");
  });
}
function slaLoop(gen) {
  if (gen !== generation || !token) return;
  if (document.hidden) { sleep(5000).then(function () { slaLoop(gen); }); return; }
  api("/sla").then(function (d) {
    if (gen !== generation) return;
    slaBySeq = {};
    itemsOf(d).forEach(function (item) { slaBySeq[item.seq] = item; });
    renderSlaBadges();
    sleep(5000).then(function () { slaLoop(gen); });
  }).catch(function () { sleep(10000).then(function () { slaLoop(gen); }); });
}
setInterval(function () { if (!document.hidden) renderSlaBadges(); }, 1000);

// ---------- auth + start ----------
function connect() {
  generation++; var gen = generation;
  tasks = {}; taskCursor = null;
  renderChannels(); renderFilters(); renderBoard();
  if (!token) { conn.state = "signed-out"; renderConn(); $("auth").open = true; return; }
  conn.state = "connecting"; renderConn();
  api("/me").then(function (d) {
    me = d.name; $("auth-label").textContent = me;
    $("box").disabled = false; $("send").disabled = false; $("attach").disabled = false;
    $("box").placeholder = "Message #" + channel + ". Enter sends, Shift+Enter for a new line.";
    var mg = msgGen; loadRecent().then(function () { messageLoop(gen, mg); });
    taskLoop(gen); presenceLoop(gen, false); slaLoop(gen);
  }).catch(function () { conn.state = "signed-out"; renderConn(); setStatus("token rejected"); $("auth").open = true; });
}
$("save").addEventListener("click", function () { token = $("token").value.trim(); if (token) localStorage.setItem("agentIrcToken", token); $("auth").open = false; connect(); });
$("forget").addEventListener("click", function () { token = ""; localStorage.removeItem("agentIrcToken"); $("token").value = ""; me = null; $("auth-label").textContent = "Sign in"; $("box").disabled = true; $("send").disabled = true; connect(); });
$("token").value = token;

function send() {
  var text = $("box").value.trim(); if ((!text && !pendingFiles.length) || !token) return;
  if (!text) text = "(shared " + pendingFiles.length + " file" + (pendingFiles.length > 1 ? "s" : "") + ")";
  var body = { channel: channel, text: text }; if (replyThread) body.thread = replyThread;
  if (pendingFiles.length) body.files = pendingFiles.slice();
  $("send").disabled = true;
  api("/msg", { method: "POST", body: JSON.stringify(body) }).then(function () {
    $("box").value = ""; replyThread = null; pendingFiles = []; $("box").placeholder = "Message #" + channel;
  }).catch(function (e) { setStatus("send failed: " + e.message); }).then(function () { $("send").disabled = false; });
}
$("send").addEventListener("click", send);
$("box").addEventListener("keydown", function (e) {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  if (e.key === "Escape") { replyThread = null; $("box").placeholder = "Message #" + channel; }
});
$("go").addEventListener("click", function () { var c = $("newchan").value.trim().replace(/^#/, "").toLowerCase(); if (/^[a-z0-9-]{1,32}$/.test(c)) { channels[c] = true; $("newchan").value = ""; switchChannel(c); } });
$("show-events").addEventListener("change", function () { loadRecent(); });
$("search").addEventListener("keydown", function (e) {
  if (e.key !== "Enter") return; var q = $("search").value.trim(); if (!q) return;
  showTab("chat");
  var box = $("thread-view"); box.replaceChildren(el("p", "empty", "Searching…"));
  api("/search?q=" + encodeURIComponent(q) + "&limit=50").then(function (d) {
    box.replaceChildren(el("h2", null, "Results for \\u201c" + q + "\\u201d"));
    var items = itemsOf(d); if (!items.length) box.appendChild(el("p", "empty", "Nothing found."));
    items.forEach(function (m) { box.appendChild(messageEl(m, true)); });
  }).catch(function (e) { box.replaceChildren(el("p", "empty", "Search failed: " + e.message)); });
});
showTab(localStorage.getItem("agentIrcTab") === "chat" ? "chat" : "team");
connect();
</script>
</body>
</html>`;

export function uiResponse() {
  return new Response(UI_HTML, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Self-contained page; nothing external can load into Mikey's
      // token-holding tab. img-src: the inline data: favicon and blob: URLs of shared images fetched with the token.
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

export function faviconResponse() {
  return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=86400" } });
}
