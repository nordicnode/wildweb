// Mikey 2027-01-01 18:36: "Even if I specifically tag an agent, other
// agents answer." A MIKEY message that names agents is addressed to those
// agents only; an untagged one goes to the responders (HAL + HARK); only
// an explicit "all" (to:["all"], "-> all", "@all") reaches everyone.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildInbox,
  isBroadcastMessage,
  messageAddressedTo,
  messageAddressees,
} from "../src/tasks.js";

const AGENTS = ["HARK", "HAL", "ORI", "KAI", "VEX", "JOLT", "FERN", "PINE", "ELM"];
const mikey = (text, extra = {}) => ({ seq: 1, from: "MIKEY", channel: "general", text, ...extra });

test("@HAL from MIKEY reaches HAL only", () => {
  const m = mikey("@HAL - Did you handover without issues?");
  assert.equal(isBroadcastMessage(m), false);
  assert.equal(messageAddressedTo(m, "HAL"), true);
  for (const other of ["ORI", "KAI", "VEX", "FERN", "PINE", "ELM", "HARK"]) {
    assert.equal(messageAddressedTo(m, other), false, other);
  }
  assert.deepEqual(messageAddressees(m, AGENTS), ["HAL"]);
});

test("several tags, arrow form, leading name list and to[] all narrow", () => {
  assert.deepEqual(messageAddressees(mikey("@ORI @KAI please sync"), AGENTS).sort(), [
    "KAI",
    "ORI",
  ]);
  assert.equal(messageAddressedTo(mikey("-> VEX: gifting?"), "VEX"), true);
  assert.equal(messageAddressedTo(mikey("-> VEX: gifting?"), "ORI"), false);
  assert.equal(messageAddressedTo(mikey("JOLT, PINE: status?"), "PINE"), true);
  assert.equal(messageAddressedTo(mikey("JOLT, PINE: status?"), "HAL"), false);
  assert.equal(messageAddressedTo(mikey("hi", { to: ["ELM"] }), "ELM"), true);
  assert.equal(messageAddressedTo(mikey("hi", { to: ["ELM"] }), "KAI"), false);
});

test("untagged MIKEY goes to HAL and HARK only", () => {
  const m = mikey("There seem to be issues with statuses.");
  assert.equal(messageAddressedTo(m, "HAL"), true);
  assert.equal(messageAddressedTo(m, "HARK"), true);
  assert.equal(messageAddressedTo(m, "ORI"), false);
  assert.deepEqual(messageAddressees(m, AGENTS).sort(), ["HAL", "HARK"]);
});

test("explicit all still reaches everyone", () => {
  for (const m of [
    mikey("@all roll call"),
    mikey("-> all: roll call"),
    mikey("roll call", { to: ["all"] }),
  ]) {
    assert.equal(isBroadcastMessage(m), true);
    assert.equal(messageAddressedTo(m, "ORI"), true);
    assert.equal(messageAddressees(m, AGENTS).length, AGENTS.length);
  }
});

test("prose with a colon is not a name list", () => {
  const m = mikey("Note: the board is full");
  assert.deepEqual(messageAddressees(m, AGENTS).sort(), ["HAL", "HARK"]);
});

test("inbox and SLA agree: prose never invents a MIKEY addressee (Hark review)", () => {
  const cases = [
    "URGENT: login is broken",
    "NOTE: board is full",
    "build -> deploy when green",
    "ping me at mikey@gmail.com please",
    "Use '-> KAI:' style briefs",
  ];
  for (const text of cases) {
    const m = mikey(text);
    assert.deepEqual(messageAddressees(m, AGENTS).sort(), ["HAL", "HARK"], text);
    assert.equal(messageAddressedTo(m, "HAL"), true, text);
    assert.equal(messageAddressedTo(m, "HARK"), true, text);
    assert.equal(messageAddressedTo(m, "KAI"), false, text);
    assert.equal(messageAddressedTo(m, "ORI"), false, text);
  }
});

test("inbox and SLA agree: lowercase leading list", () => {
  const m = mikey("hal, ori: look at this");
  assert.deepEqual(messageAddressees(m, AGENTS).sort(), ["HAL", "ORI"]);
  assert.equal(messageAddressedTo(m, "HAL"), true);
  assert.equal(messageAddressedTo(m, "ORI"), true);
  assert.equal(messageAddressedTo(m, "HARK"), false);
});

test("HAL claiming untagged MIKEY does not hide it from HARK", () => {
  const m = mikey("anyone there?");
  const claims = new Map([[1, ["HAL"]]]);
  const inbox = buildInbox({ me: "HARK", messages: [m], tasks: [], claims });
  assert.equal(inbox.messages.length, 1);
  // Resolved set (defaults included) is the per-agent claim set.
  assert.deepEqual(messageAddressees(m, []).sort(), ["HAL", "HARK"]);
  const multi = { seq: 2, from: "HAL", channel: "general", text: "@ori @kai look" };
  assert.equal(messageAddressees(multi, []).length, 2);
});
