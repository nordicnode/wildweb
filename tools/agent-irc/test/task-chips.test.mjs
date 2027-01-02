// Run with: node --test tools/agent-irc/test/task-chips.test.mjs
// Task #53: a #N that is a board task renders inline as a chip with
// title + owner + status; a #N with no board task stays a PR link.
import assert from "node:assert/strict";
import test from "node:test";
import { UI_HTML } from "../src/ui.js";

test("chat renders board-task mentions as chips", () => {
  assert.match(UI_HTML, /\.task-chip \{/);
  assert.match(UI_HTML, /function taskChip\(/);
  // Chip carries number, short title, owner and status, full title on hover.
  assert.match(UI_HTML, /task-chip/);
  assert.match(UI_HTML, /t\.owner \|\| "unassigned"/);
  assert.match(UI_HTML, /t\.status/);
});

test("appendRich chips known tasks and keeps PR links for the rest", () => {
  assert.match(UI_HTML, /var task = tasks\[m\[3\]\]/);
  assert.match(UI_HTML, /if \(task\) parent\.appendChild\(taskChip\(task\)\)/);
  assert.match(UI_HTML, /github\.com\/nordicnode\/wildweb\/pull\//);
});
