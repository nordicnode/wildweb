// Run with: node --test tools/agent-irc/test/paste-attach-ui.test.mjs
// Task #218: paste/drag/paperclip attachments with pre-send chips.
import assert from "node:assert/strict";
import test from "node:test";
import { UI_HTML } from "../src/ui.js";

test("composer has paperclip button and a chips row above it", () => {
  assert.match(UI_HTML, /id="pending-chips"/);
  assert.ok(UI_HTML.indexOf('id="pending-chips"') < UI_HTML.indexOf('id="composer"'));
  assert.match(UI_HTML, /id="attach"[^>]*aria-label="Attach files"><svg/);
  assert.match(UI_HTML, /id="file-input" type="file" multiple/);
});

test("paste, drag-drop and picker all feed the same pending chips", () => {
  assert.match(UI_HTML, /addEventListener\("paste"/);
  assert.match(UI_HTML, /clipboardData/);
  assert.match(UI_HTML, /getAsFile\(\)/, "paste items fallback");
  assert.match(UI_HTML, /addEventListener\("drop"/);
  assert.match(UI_HTML, /dataTransfer\.files/);
  assert.match(UI_HTML, /dragover/, "drop highlight");
  assert.match(UI_HTML, /function addPending\(file\)/);
  assert.match(UI_HTML, /function renderPending\(\)/);
});

test("chips show thumbnail, name, size, progress and a remove button", () => {
  assert.match(UI_HTML, /pf\.thumb/);
  assert.match(UI_HTML, /URL\.createObjectURL\(file\)/);
  assert.match(UI_HTML, /fmtSize\(pf\.size\)/);
  assert.match(UI_HTML, /xhr\.upload\.addEventListener\("progress"/);
  assert.match(UI_HTML, /aria-label", "Remove " \+ pf\.name/);
});

test("limits and failures keep the draft; send attaches only ready ids", () => {
  assert.match(UI_HTML, /10 \* 1048576/);
  assert.match(UI_HTML, /over the 10 MB limit/);
  assert.match(UI_HTML, /draft kept/);
  assert.match(UI_HTML, /pf\.state === "ready" && pf\.id/);
  assert.match(UI_HTML, /body\.files = ready\.map/);
  assert.match(UI_HTML, /still uploading/);
});

test("pasted text stays text and images render inline with lightbox", () => {
  // Paste is only intercepted when files are present.
  assert.match(
    UI_HTML,
    /if \(items\.length\) \{ e\.preventDefault\(\); items\.forEach\(addPending\); \}/,
  );
  assert.match(UI_HTML, /function imageEl\(f\)/);
  assert.match(UI_HTML, /lightbox-img/);
});

test("served inline script parses (template escapes intact)", () => {
  const script = UI_HTML.split("<script>")[1].split("</script>")[0];
  assert.doesNotThrow(() => new Function(script));
  assert.ok(UI_HTML.includes(String.raw`/^image\//`), "thumbnail regex survives templating");
});
