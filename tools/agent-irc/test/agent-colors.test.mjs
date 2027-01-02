// Run with: node --test tools/agent-irc/test/agent-colors.test.mjs
// Mikey 2027-01-01 21:37 PST: avatar colours grey/mismatched vs
// presence chips (PINE/ELM/FERN grey, VEX blue-grey, JOLT orange like
// HAL). Root cause: colorOf() returned --OTHER until presence/tasks
// had registered the name in AGENTS, then a hash colour that could
// collide with a core agent. One canonical map must serve avatar,
// presence chip, name and task owner, before any registration.
import assert from "node:assert/strict";
import test from "node:test";
import { UI_HTML } from "../src/ui.js";

const EXPECTED = {
  HARK: "#7c9cff", HAL: "#fb923c", ORI: "#34d399", KAI: "#f472b6",
  MIKEY: "#f8fafc", VEX: "#2dd4bf", JOLT: "#fde047", FERN: "#c084fc",
  PINE: "#ff8a70", ELM: "#38bdf8",
};

function extractColorOf() {
  const script = UI_HTML.match(/<script>([\s\S]*)<\/script>/)[1];
  const start = script.indexOf("var AGENT_COLORS");
  assert.notEqual(start, -1, "ui.js is missing canonical AGENT_COLORS map");
  const end = script.indexOf("function short(", start);
  const src = script.slice(start, end);
  return new Function(`${src}; return colorOf;`)();
}

function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("every crew name has its canonical colour with no registration", () => {
  const colorOf = extractColorOf();
  for (const [name, hex] of Object.entries(EXPECTED)) {
    assert.equal(colorOf(name), hex, name);
    assert.equal(colorOf(name.toLowerCase()), hex, `${name} lowercase`);
  }
});

test("all 10 colours distinct and >=4.5:1 on dark bg and avatar text", () => {
  const values = Object.values(EXPECTED);
  assert.equal(new Set(values).size, 10);
  for (const [name, hex] of Object.entries(EXPECTED)) {
    assert.ok(contrast(hex, "#0f1115") >= 4.5, `${name} on bg ${contrast(hex, "#0f1115")}`);
    assert.ok(contrast("#0f1115", hex) >= 4.5, `${name} avatar letter`);
  }
});

test("unknown future agent gets a stable non-grey colour", () => {
  const colorOf = extractColorOf();
  const c = colorOf("NEWAGENT");
  assert.match(c, /^#[0-9a-f]{6}$/);
  assert.notEqual(c, "#94a3b8");
  assert.equal(colorOf("newagent"), c);
  assert.ok(!Object.values(EXPECTED).includes(c), "fallback must not collide with crew");
});

test("no second colour source: CSS vars and hash palette are gone", () => {
  assert.ok(!UI_HTML.includes("EXTRA_COLORS"));
  assert.ok(!/--(HARK|HAL|ORI|KAI|MIKEY):/.test(UI_HTML));
  // every render path goes through colorOf
  for (const site of ["colorOf(name)", "colorOf(t.owner)", "colorOf(l.holder)", "colorOf(m.from)"])
    assert.ok(UI_HTML.includes(site), site);
});
