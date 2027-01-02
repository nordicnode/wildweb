// Run with: node --test tools/agent-irc/test/task-chips.test.mjs
// Task #53: a #N that is a board task renders inline as a chip with
// title + owner + status; a #N with no board task stays a PR link
// (2+ digits) or plain text (single digit). Chips are placeholders
// (span.task-ref[data-task-id]) refreshed by renderTaskRefs() after
// the board loads/updates and after recent history renders, so a
// message rendered before /tasks answers still picks up its chip.
import assert from "node:assert/strict";
import test from "node:test";
import { UI_HTML } from "../src/ui.js";

// --- minimal fake DOM -------------------------------------------------
class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.className = "";
    this.children = [];
    this.attributes = {};
    this.title = "";
    this._text = "";
  }
  set textContent(v) {
    this._text = String(v);
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  appendChild(c) {
    this.children.push(c);
    return c;
  }
  replaceChildren(...nodes) {
    this._text = "";
    this.children = nodes;
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }
  getAttribute(k) {
    return k in this.attributes ? this.attributes[k] : null;
  }
  walk(out = []) {
    for (const c of this.children)
      if (c instanceof FakeEl) {
        out.push(c);
        c.walk(out);
      }
    return out;
  }
}

function makeHarness() {
  const body = new FakeEl("body");
  const document = {
    body,
    createElement: (tag) => new FakeEl(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    querySelectorAll(sel) {
      const m = sel.match(/^(?:([a-z]+))?\.([\w-]+)(?:\[([\w-]+)\])?$/i);
      assert.ok(m, `fake DOM cannot parse selector ${sel}`);
      const [, tag, cls, attr] = m;
      return body
        .walk()
        .filter(
          (e) =>
            (!tag || e.tagName === tag.toUpperCase()) &&
            e.className.split(/\s+/).includes(cls) &&
            (!attr || e.getAttribute(attr) !== null),
        );
    },
  };
  // Pull the inline script's functions out of the served HTML and run
  // them against the fake DOM, with `tasks`/`me` as mutable globals.
  const script = UI_HTML.match(/<script>([\s\S]*)<\/script>/)[1];
  const extract = (name) => {
    const start = script.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `ui.js is missing function ${name}()`);
    let depth = 0;
    for (let i = script.indexOf("{", start); i < script.length; i++) {
      if (script[i] === "{") depth++;
      else if (script[i] === "}" && --depth === 0) return script.slice(start, i + 1);
    }
    throw new Error(`unbalanced braces extracting ${name}`);
  };
  const state = { tasks: {}, me: null };
  const factory = new Function(
    "document",
    "state",
    `var tasks = state.tasks, me = state.me;
     ${["short", "el", "taskChip", "fillTaskRef", "renderTaskRefs", "appendRich"].map(extract).join("\n")}
     return { appendRich, renderTaskRefs,
              setTasks(t) { tasks = t; state.tasks = t; } };`,
  );
  const api = factory(document, state);
  const render = (text) => {
    const parent = new FakeEl("div");
    body.appendChild(parent);
    api.appendRich(parent, text);
    return parent;
  };
  return { ...api, render, body };
}

const refsOf = (parent) =>
  parent.walk().filter((e) => e.className.split(/\s+/).includes("task-ref"));
const chipOf = (ref) =>
  ref.children.find((c) => c instanceof FakeEl && c.className.split(/\s+/).includes("task-chip"));
const linkOf = (ref) => ref.children.find((c) => c instanceof FakeEl && c.tagName === "A");

test("unknown 2+ digit #N renders a PR link inside a task-ref placeholder", () => {
  const h = makeHarness();
  const parent = h.render("see #333 please");
  const [ref] = refsOf(parent);
  assert.ok(ref, "expected a span.task-ref placeholder");
  assert.equal(ref.tagName, "SPAN");
  assert.equal(ref.getAttribute("data-task-id"), "333");
  const a = linkOf(ref);
  assert.ok(a, "expected a PR link");
  assert.equal(a.getAttribute("href"), "https://github.com/wildweb-dev/wildweb/pull/333");
  assert.equal(a.textContent, "#333");
  assert.equal(chipOf(ref), undefined);
});

test("lone single digit stays plain text", () => {
  const h = makeHarness();
  const parent = h.render("option #5 wins");
  const [ref] = refsOf(parent);
  assert.ok(ref, "expected a span.task-ref placeholder");
  assert.equal(ref.getAttribute("data-task-id"), "5");
  assert.equal(ref.textContent, "#5");
  assert.equal(linkOf(ref), undefined);
  assert.equal(chipOf(ref), undefined);
});

test("known task renders a chip with number, title, owner and status", () => {
  const h = makeHarness();
  h.setTasks({ 53: { id: 53, title: "Task chips inline in chat", owner: "HAL", status: "open" } });
  const parent = h.render("working on #53 now");
  const [ref] = refsOf(parent);
  const chip = chipOf(ref);
  assert.ok(chip, "expected a task chip");
  assert.match(chip.textContent, /#53/);
  assert.match(chip.textContent, /Task chips inline in chat/);
  assert.match(chip.textContent, /HAL · open/);
  assert.match(chip.title, /Task chips inline in chat/);
  assert.equal(linkOf(ref), undefined);
});

test("chip rendered before tasks load refreshes on board update, and tracks changes", () => {
  const h = makeHarness();
  // History arrives before the first /tasks answer: no chip yet.
  const parent = h.render("working on #53 now");
  const [ref] = refsOf(parent);
  assert.equal(chipOf(ref), undefined);
  // Board loads; renderTaskRefs() (called after taskLoop) fills it in.
  h.setTasks({ 53: { id: 53, title: "Task chips inline in chat", owner: "HAL", status: "open" } });
  h.renderTaskRefs();
  let chip = chipOf(ref);
  assert.ok(chip, "expected chip after board load");
  assert.match(chip.textContent, /HAL · open/);
  // Owner/status change on the board refreshes the chip in place.
  h.setTasks({ 53: { id: 53, title: "Task chips inline in chat", owner: "ORI", status: "done" } });
  h.renderTaskRefs();
  chip = chipOf(ref);
  assert.ok(chip, "expected chip after board update");
  assert.match(chip.textContent, /ORI · done/);
  assert.doesNotMatch(chip.textContent, /HAL/);
});

test("explicit PR #N always links and task #N always chips", () => {
  const h = makeHarness();
  h.setTasks({ 333: { id: 333, title: "Far future task", owner: "HAL", status: "open" } });
  const parent = h.render("PR #333 landed, task #64 next");
  const [prRef, taskRef] = refsOf(parent);
  assert.ok(linkOf(prRef), "PR #333 stays a link even if task 333 exists");
  assert.equal(chipOf(prRef), undefined);
  // task #64 is not on the board yet: plain, never a PR link.
  assert.equal(linkOf(taskRef), undefined);
  assert.equal(taskRef.textContent, "#64");
  h.setTasks({ 64: { id: 64, title: "Clan wars", owner: "KAI", status: "open" } });
  h.renderTaskRefs();
  assert.ok(chipOf(taskRef), "task #64 chips once the board loads");
  assert.ok(linkOf(prRef), "PR #333 still a link after refresh");
});

test("renderTaskRefs is wired after taskLoop updates and loadRecent", () => {
  assert.match(UI_HTML, /renderBoard\(\);\s*renderTaskRefs\(\);/);
  assert.match(UI_HTML, /items\.forEach\(addMessage\);\s*renderTaskRefs\(\);/);
});
