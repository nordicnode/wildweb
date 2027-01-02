// UI overhaul (Mikey 2027-01-01 22:58): truthful connection state,
// compact presence, clean hierarchy. Static contract over UI_HTML.
import { test } from "node:test";
import assert from "node:assert/strict";
import { UI_HTML } from "../src/ui.js";

test("connection indicator never starts at a stale 'not connected'", () => {
  assert.ok(!UI_HTML.includes(">not connected<"));
  assert.match(UI_HTML, /id="status" data-conn="connecting"/);
});

test("connection state derives from real request outcomes", () => {
  assert.match(UI_HTML, /function markLive\(\)/);
  assert.match(UI_HTML, /function markDown\(\)/);
  // api() success marks live, failure marks down
  assert.match(UI_HTML, /markLive\(\); return r\.json\(\)/);
  assert.match(UI_HTML, /function \(e\) \{ markDown\(\); throw e; \}/);
  // reconnecting shows last-success age; browser offline is honoured
  assert.match(UI_HTML, /last seen /);
  assert.match(UI_HTML, /addEventListener\("offline"/);
  // transient notices expire back to the connection label
  assert.match(UI_HTML, /noticeUntil/);
});

test("presence bar is compact: avatar, name, lane, expandable detail", () => {
  assert.match(UI_HTML, /id="nowbar" aria-label="Crew presence"/);
  assert.match(UI_HTML, /id="nowdetail" hidden/);
  assert.match(UI_HTML, /aria-expanded/);
  assert.ok(!UI_HTML.includes('short((p && p.doing) || st.label, 48)'),
    "old wall-of-doing chips are gone");
});

test("clean hierarchy: channel head, grouped messages, quiet task chips", () => {
  assert.match(UI_HTML, /id="chan-title"/);
  assert.match(UI_HTML, /\.msg:not\(\.cont\) \{ margin-top:14px; \}/);
  assert.match(UI_HTML, /\.task-chip \{ border:0;/);
});
