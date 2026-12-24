/** Pure detection heuristics (no DOM access), kept separate so they can be unit-tested. */

export interface ViewportGeometry {
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
  /** Page zoom relative to when monitoring started (devicePixelRatio / baseline). */
  zoom: number;
}

/**
 * In full screen the viewport should cover the screen. DevTools docked inside
 * the window shrinks one side only (width when docked left/right, height when
 * docked at the bottom). If both sides shrink by the same proportion, the page
 * is zoomed or the display is scaled, which is not a violation.
 */
export function dockedDevtoolsSuspected(g: ViewportGeometry): { suspected: boolean; widthGap: number; heightGap: number } {
  const width = g.innerWidth * g.zoom;
  const height = g.innerHeight * g.zoom;
  const widthGap = Math.round(g.screenWidth - width);
  const heightGap = Math.round(g.screenHeight - height);
  if (g.screenWidth <= 0 || g.screenHeight <= 0) return { suspected: false, widthGap, heightGap };
  const widthRatio = width / g.screenWidth;
  const heightRatio = height / g.screenHeight;
  const uniform = Math.abs(widthRatio - heightRatio) < 0.04;
  const suspected = !uniform && (widthGap > 160 || heightGap > 160);
  return { suspected, widthGap, heightGap };
}

export interface GraphicsVerdict {
  /** "hypervisor": a virtual machine's display driver. "software": no GPU (VM, remote desktop, or acceleration turned off). */
  kind: "hypervisor" | "software";
  /** Name of what matched, for the event log. */
  match: string;
}

const HYPERVISOR_RENDERERS: [RegExp, string][] = [
  [/vmware/i, "VMware"],
  [/virtualbox|\bvbox/i, "VirtualBox"],
  [/parallels/i, "Parallels"],
  [/qemu|bochs|virgl|virtio|red hat|\bqxl\b/i, "QEMU/KVM"],
  [/hyper-?v/i, "Hyper-V"],
  [/citrix|xen/i, "Citrix/Xen"],
];

const SOFTWARE_RENDERERS: [RegExp, string][] = [
  [/swiftshader/i, "SwiftShader"],
  [/llvmpipe|softpipe/i, "llvmpipe"],
  [/microsoft basic render/i, "Microsoft Basic Render Driver"],
];

/** Classifies the WebGL renderer string (WEBGL_debug_renderer_info). Null for a normal GPU. */
export function classifyRenderer(renderer: string | null | undefined): GraphicsVerdict | null {
  if (!renderer) return null;
  for (const [pattern, match] of HYPERVISOR_RENDERERS) if (pattern.test(renderer)) return { kind: "hypervisor", match };
  for (const [pattern, match] of SOFTWARE_RENDERERS) if (pattern.test(renderer)) return { kind: "software", match };
  return null;
}

/** The parts of a KeyboardEvent the shortcut rules look at. */
export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type BlockedKeyEvent =
  | "SHORTCUT_BLOCKED"
  | "CLIPBOARD_BLOCKED"
  | "DEVTOOLS_SHORTCUT"
  | "SCREENSHOT_ATTEMPT"
  | "APP_SWITCH_ATTEMPT"
  | "NAVIGATION_BLOCKED"
  | "PRINT_ATTEMPT";

export interface BlockedKey {
  type: BlockedKeyEvent;
  reason: string;
}

const block = (type: BlockedKeyEvent, reason: string): BlockedKey => ({ type, reason });

/**
 * Which keyboard shortcuts the locked exam blocks, and what each one is reported as.
 * `mac` selects the macOS meaning of Cmd (Meta), which on Windows is the Windows key.
 * Copy, cut and paste are reported here too, so an attempt counts even with nothing selected.
 * Escape, zoom and plain typing pass through.
 */
export function classifyShortcut(k: KeyPress, mac: boolean): BlockedKey | null {
  const key = k.key.toLowerCase();
  const code = k.code;
  const mod = k.ctrlKey || k.metaKey;
  // The typed letter (follows the keyboard layout, as browser shortcuts do). Option on macOS
  // turns letters into symbols (Option+I is "ˆ"), so fall back to the physical key.
  const letter = /^[a-z]$/.test(key) ? key : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : "";

  // Screenshots and screen recording.
  if (key === "printscreen" || code === "PrintScreen") return block("SCREENSHOT_ATTEMPT", "print-screen");
  if (mac && k.metaKey && k.shiftKey && ["Digit3", "Digit4", "Digit5", "Digit6"].includes(code)) return block("SCREENSHOT_ATTEMPT", "mac-screenshot");
  if (!mac && k.metaKey && k.shiftKey && letter === "s") return block("SCREENSHOT_ATTEMPT", "snipping-tool");
  if (!mac && k.metaKey && (letter === "g" || (k.altKey && letter === "r"))) return block("SCREENSHOT_ATTEMPT", "screen-recording");

  // Developer tools.
  if (key === "f12") return block("DEVTOOLS_SHORTCUT", "f12");
  if (mod && k.shiftKey && ["i", "j", "c", "k", "e", "m"].includes(letter)) return block("DEVTOOLS_SHORTCUT", "devtools");
  if (mac && k.metaKey && k.altKey && ["i", "j", "c"].includes(letter)) return block("DEVTOOLS_SHORTCUT", "devtools");

  // Switching, hiding or minimising apps and desktops.
  if (code === "Tab" && (k.altKey || k.metaKey)) return block("APP_SWITCH_ATTEMPT", "app-switcher");
  if (key === "escape" && (k.altKey || k.ctrlKey || k.metaKey)) return block("APP_SWITCH_ATTEMPT", "start-menu");
  if (k.altKey && code === "Space") return block("APP_SWITCH_ATTEMPT", "launcher");
  if (k.metaKey && code === "Space") return block("APP_SWITCH_ATTEMPT", "launcher");
  if (mac && k.metaKey && ["h", "m"].includes(letter)) return block("APP_SWITCH_ATTEMPT", letter === "h" ? "hide-app" : "minimise");
  if (mac && k.ctrlKey && key.startsWith("arrow")) return block("APP_SWITCH_ATTEMPT", "spaces");
  if (!mac && k.metaKey && (["d", "m", "e", "r", "a", "n", "v", "x", "i", "l", "c", "h", "k", "p", "u"].includes(letter) || key.startsWith("arrow") || /^Digit\d$/.test(code)))
    return block("APP_SWITCH_ATTEMPT", "windows-key");

  // Leaving the page through history.
  if (key === "browserback" || key === "browserforward" || key === "browserhome") return block("NAVIGATION_BLOCKED", "browser-key");
  if (k.altKey && !k.ctrlKey && (key === "arrowleft" || key === "arrowright" || key === "home")) return block("NAVIGATION_BLOCKED", "alt-arrow");
  if (mac && k.metaKey && (code === "BracketLeft" || code === "BracketRight" || key === "[" || key === "]" || key === "arrowleft" || key === "arrowright"))
    return block("NAVIGATION_BLOCKED", "cmd-bracket");

  // Clipboard (after the Windows-key rules: Win+V is clipboard history, an app of its own).
  if (mod && !k.altKey && ["c", "x", "v"].includes(letter)) return block("CLIPBOARD_BLOCKED", letter === "c" ? "copy" : letter === "x" ? "cut" : "paste");

  // Printing.
  if (mod && letter === "p") return block("PRINT_ATTEMPT", "shortcut");

  // Browser features.
  if (key === "f5" || (mod && letter === "r")) return block("SHORTCUT_BLOCKED", "reload");
  if (key === "f11" || (mac && k.metaKey && k.ctrlKey && letter === "f")) return block("SHORTCUT_BLOCKED", "fullscreen-toggle");
  if (mod && ["t", "n", "w"].includes(letter)) return block("SHORTCUT_BLOCKED", "new-tab-or-window");
  if (k.ctrlKey && (code === "Tab" || key === "pageup" || key === "pagedown" || key === "f4")) return block("SHORTCUT_BLOCKED", "switch-tab");
  if (mod && /^Digit[1-9]$/.test(code)) return block("SHORTCUT_BLOCKED", "switch-tab");
  if (mod && letter === "q") return block("SHORTCUT_BLOCKED", "quit");
  if (k.altKey && key === "f4") return block("SHORTCUT_BLOCKED", "quit");
  if (mod && ["s", "o"].includes(letter)) return block("SHORTCUT_BLOCKED", "save-or-open");
  if (mod && letter === "u") return block("SHORTCUT_BLOCKED", "view-source");
  if (mac && k.metaKey && k.altKey && letter === "u") return block("SHORTCUT_BLOCKED", "view-source");
  if (mod && ["f", "g"].includes(letter)) return block("SHORTCUT_BLOCKED", "find");
  if (key === "f3") return block("SHORTCUT_BLOCKED", "find");
  if (mod && ["l", "e", "k"].includes(letter)) return block("SHORTCUT_BLOCKED", "address-bar");
  if ((k.altKey && letter === "d") || key === "f6") return block("SHORTCUT_BLOCKED", "address-bar");
  if (mod && ["h", "j", "d", "y", "b"].includes(letter)) return block("SHORTCUT_BLOCKED", "history-downloads-bookmarks");
  if (mac && k.metaKey && code === "Comma") return block("SHORTCUT_BLOCKED", "settings");
  if (key === "f7" || key === "f10" || (k.altKey && (letter === "f" || letter === "e"))) return block("SHORTCUT_BLOCKED", "browser-menu");
  return null;
}

// ── People in view ──────────────────────────────────────────────────────────

/** Box in normalised (0..1) camera-frame coordinates. */
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_PERSON_AREA = 0.01;

interface Detected {
  label: string;
  box?: Box;
}

/**
 * People seen besides the candidate. The candidate is the largest person in
 * frame (nearest the camera); a box mostly inside theirs is part of them (an
 * arm, or the upper body found twice), not someone else.
 */
export function otherPeople<T extends Detected>(seen: T[]): T[] {
  // Under 1% of the frame is a stray match (a face in a photo, a fold of cloth), not a person in the room.
  const people = seen
    .filter((o) => o.label === "person" && (!o.box || area(o.box) >= MIN_PERSON_AREA))
    .sort((a, b) => area(b.box) - area(a.box));
  const [candidate, ...rest] = people;
  if (!candidate) return [];
  const main = candidate.box;
  if (!main) return rest;
  return rest.filter((o) => !o.box || overlap(o.box, main) / Math.max(area(o.box), 1e-6) < 0.6);
}

function area(b: Box | undefined): number {
  return b ? b.width * b.height : 0;
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}
