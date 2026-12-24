/** Detection logic tests. Run with: npm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyRenderer, classifyShortcut, dockedDevtoolsSuspected, otherPeople, type KeyPress } from "./heuristics.ts";
import { Sustained } from "./sustained.ts";

function recorder(minMs: number, clearMs: number, graceMs: number) {
  const log: string[] = [];
  const s = new Sustained<void>(minMs, { start: () => log.push("start"), end: (ms) => log.push(`end:${Math.round(ms)}`) }, clearMs, graceMs);
  return { s, log };
}

/** Feeds frames every `step` ms; `pattern(i)` is the condition for frame i. */
function feed(s: Sustained<void>, frames: number, step: number, pattern: (i: number) => boolean) {
  for (let i = 0; i < frames; i++) s.update(pattern(i), i * step);
}

test("a real 3 s head turn with flickering frames is reported (the bug)", () => {
  // Condition true except every 5th frame, as noisy pose estimates do near the threshold.
  const flicker = (i: number) => i % 5 !== 4;
  const without = recorder(1_500, 800, 0);
  feed(without.s, 20, 150, flicker);
  assert.deepEqual(without.log, [], "without grace, one missed frame restarts the timer forever");

  const withGrace = recorder(1_500, 800, 450);
  feed(withGrace.s, 20, 150, flicker);
  assert.deepEqual(withGrace.log, ["start"]);
});

test("short glances below the minimum duration are still ignored", () => {
  const { s, log } = recorder(1_500, 800, 450);
  feed(s, 40, 150, (i) => i % 10 < 6); // 0.9 s on, 0.6 s off, repeatedly
  assert.deepEqual(log, []);
});

test("a condition ends only after it has cleared, with its full duration", () => {
  const { s, log } = recorder(1_500, 800, 450);
  feed(s, 60, 100, (i) => i < 30); // true for 3 s
  assert.deepEqual(log, ["start", "end:3000"]);
});

test("DevTools: uniform shrink (browser zoom / display scaling) is not flagged", () => {
  // The attempt that was wrongly flagged: 210 px narrower and 127 px shorter on a 1680×1050 screen.
  const r = dockedDevtoolsSuspected({ innerWidth: 1470, innerHeight: 923, screenWidth: 1680, screenHeight: 1050, zoom: 1 });
  assert.equal(r.suspected, false);
  assert.equal(r.widthGap, 210);
});

test("DevTools docked to the side or bottom is flagged; a full-size viewport is not", () => {
  assert.equal(dockedDevtoolsSuspected({ innerWidth: 1180, innerHeight: 1050, screenWidth: 1680, screenHeight: 1050, zoom: 1 }).suspected, true);
  assert.equal(dockedDevtoolsSuspected({ innerWidth: 1680, innerHeight: 700, screenWidth: 1680, screenHeight: 1050, zoom: 1 }).suspected, true);
  assert.equal(dockedDevtoolsSuspected({ innerWidth: 1680, innerHeight: 1050, screenWidth: 1680, screenHeight: 1050, zoom: 1 }).suspected, false);
});

function press(key: string, code: string, mods: Partial<Pick<KeyPress, "ctrlKey" | "metaKey" | "altKey" | "shiftKey">> = {}): KeyPress {
  return { key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

test("lockdown: screenshots, app switching and devtools are told apart", () => {
  assert.equal(classifyShortcut(press("PrintScreen", "PrintScreen"), false)?.type, "SCREENSHOT_ATTEMPT");
  // macOS reports Shift+3 as "#"; the physical key decides.
  assert.equal(classifyShortcut(press("#", "Digit3", { metaKey: true, shiftKey: true }), true)?.type, "SCREENSHOT_ATTEMPT");
  assert.equal(classifyShortcut(press("S", "KeyS", { metaKey: true, shiftKey: true }), false)?.type, "SCREENSHOT_ATTEMPT");
  assert.equal(classifyShortcut(press("Tab", "Tab", { altKey: true }), false)?.type, "APP_SWITCH_ATTEMPT");
  assert.equal(classifyShortcut(press("v", "KeyV", { metaKey: true }), false)?.reason, "windows-key");
  assert.equal(classifyShortcut(press("h", "KeyH", { metaKey: true }), true)?.reason, "hide-app");
  // Option+I types "ˆ" on a Mac.
  assert.equal(classifyShortcut(press("ˆ", "KeyI", { metaKey: true, altKey: true }), true)?.type, "DEVTOOLS_SHORTCUT");
  assert.equal(classifyShortcut(press("F12", "F12"), false)?.type, "DEVTOOLS_SHORTCUT");
});

test("lockdown: browser shortcuts, history and printing are blocked", () => {
  assert.equal(classifyShortcut(press("w", "KeyW", { ctrlKey: true }), false)?.reason, "new-tab-or-window");
  assert.equal(classifyShortcut(press("r", "KeyR", { metaKey: true }), true)?.reason, "reload");
  assert.equal(classifyShortcut(press("ArrowLeft", "ArrowLeft", { altKey: true }), false)?.type, "NAVIGATION_BLOCKED");
  assert.equal(classifyShortcut(press("[", "BracketLeft", { metaKey: true }), true)?.type, "NAVIGATION_BLOCKED");
  assert.equal(classifyShortcut(press("p", "KeyP", { ctrlKey: true }), false)?.type, "PRINT_ATTEMPT");
  assert.equal(classifyShortcut(press("[", "", { metaKey: true }), true)?.type, "NAVIGATION_BLOCKED");
  // Copy and paste count even with nothing selected; Win+V is the clipboard history app.
  assert.deepEqual(classifyShortcut(press("c", "KeyC", { ctrlKey: true }), false), { type: "CLIPBOARD_BLOCKED", reason: "copy" });
  assert.deepEqual(classifyShortcut(press("v", "KeyV", { metaKey: true }), true), { type: "CLIPBOARD_BLOCKED", reason: "paste" });
  assert.equal(classifyShortcut(press("v", "KeyV", { metaKey: true }), false)?.type, "APP_SWITCH_ATTEMPT");
});

test("lockdown: answering keys, arrows and Escape pass through", () => {
  for (const k of [press("a", "KeyA"), press("B", "KeyB", { shiftKey: true }), press("ArrowRight", "ArrowRight"), press("Escape", "Escape"), press("=", "Equal", { ctrlKey: true })]) {
    assert.equal(classifyShortcut(k, false), null, k.key);
    assert.equal(classifyShortcut(k, true), null, k.key);
  }
});

test("virtual machines are recognised from the graphics driver", () => {
  assert.deepEqual(classifyRenderer("ANGLE (VMware, Inc., VMware SVGA 3D (Microsoft Corporation - WDDM), Direct3D11)"), { kind: "hypervisor", match: "VMware" });
  assert.equal(classifyRenderer("Parallels Display Adapter (WDDM)")?.kind, "hypervisor");
  assert.equal(classifyRenderer("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)")?.kind, "software");
  assert.equal(classifyRenderer("ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)"), null);
  assert.equal(classifyRenderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)"), null);
  assert.equal(classifyRenderer(null), null);
});

// ── People in view ──────────────────────────────────────────────────────────

const person = (x: number, y: number, width: number, height: number) => ({ label: "person", box: { x, y, width, height } });

test("the candidate alone is not someone else", () => {
  assert.deepEqual(otherPeople([person(0.25, 0.2, 0.5, 0.8)]), []);
  assert.deepEqual(otherPeople([]), []);
});

test("a person behind the candidate is reported, even small and off to the side", () => {
  const candidate = person(0.3, 0.2, 0.45, 0.8);
  const behind = person(0.02, 0.25, 0.16, 0.45);
  assert.deepEqual(otherPeople([behind, candidate]), [behind]);
});

test("a second box mostly inside the candidate's is part of them, not another person", () => {
  const candidate = person(0.3, 0.2, 0.45, 0.8);
  const upperBody = person(0.35, 0.25, 0.3, 0.4);
  assert.deepEqual(otherPeople([candidate, upperBody]), []);
});

test("other kinds of object are ignored", () => {
  assert.deepEqual(otherPeople([person(0.3, 0.2, 0.45, 0.8), { label: "cell phone", box: { x: 0, y: 0, width: 0.1, height: 0.1 } }]), []);
});

test("a tiny stray person match is not someone in the room", () => {
  const candidate = person(0.3, 0.2, 0.45, 0.8);
  const stray = person(0.05, 0.1, 0.05, 0.05); // 0.25% of the frame: a photo on the wall, a fold of cloth
  assert.deepEqual(otherPeople([candidate, stray]), []);
});
