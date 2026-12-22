import type { EventType } from "../catalog";
import type { Emit } from "./face-monitor";
import { classifyShortcut, dockedDevtoolsSuspected } from "./heuristics";
import { hasMultipleDisplays } from "./media";
import { Sustained } from "./sustained";

type Detail = Record<string, unknown>;

export interface EnvironmentState {
  visible: boolean;
  focused: boolean;
  fullscreen: boolean;
  online: boolean;
  /** When the candidate left the exam window (hidden or unfocused), epoch ms; null while they are on it. */
  awaySince: number | null;
}

function fullscreenElement(): Element | null {
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

interface KeyboardLock {
  lock?: (keys?: string[]) => Promise<void>;
  unlock?: () => void;
}

function keyboardApi(): KeyboardLock | undefined {
  return (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;
}

/**
 * Chromium (Chrome, Edge, Brave, Opera, Arc) can lock the keyboard while in full screen.
 * Brave hides the API on websites while its fingerprint blocking is on; see isBraveBrowser().
 */
export function keyboardLockSupported(): boolean {
  return typeof keyboardApi()?.lock === "function";
}

/**
 * Brave. Its Shields swap navigator.keyboard for a stand-in without lock() on https sites,
 * until the student turns off fingerprint blocking (or Shields) for the exam site.
 */
export function isBraveBrowser(): boolean {
  const nav = navigator as Navigator & {
    brave?: { isBrave?: unknown };
    userAgentData?: { brands?: { brand: string }[] };
  };
  return typeof nav.brave?.isBrave === "function" || !!nav.userAgentData?.brands?.some((b) => b.brand === "Brave");
}

/** A laptop or desktop: a precise pointer (mouse or trackpad), not only a touch screen. */
export function isDesktopDevice(): boolean {
  if (typeof matchMedia !== "function") return true;
  return matchMedia("(any-pointer: fine)").matches;
}

function isMac(): boolean {
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform;
  return /mac/i.test(platform);
}

/**
 * Enters fullscreen and, where supported (Chromium), locks the whole keyboard to
 * the page. While locked, keys the browser or OS would normally take — Escape,
 * Ctrl/Cmd+W, T and N, Alt+Tab and the Windows key on Windows — reach the exam
 * page instead, which blocks and reports them. Holding Escape still exits full
 * screen, as the browser requires, and that submits the exam.
 */
export async function requestFullscreen(): Promise<void> {
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
  if (!fullscreenElement()) {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
    else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
    else throw new Error("Fullscreen is not supported by this browser.");
  }
  await keyboardApi()?.lock?.().catch(() => undefined);
}

export function releaseKeyboardLock(): void {
  try {
    keyboardApi()?.unlock?.();
  } catch {
    // Not supported.
  }
}

export function isFullscreen(): boolean {
  return fullscreenElement() !== null;
}

/**
 * Empties the clipboard. Removes a Print Screen capture (Windows puts it on the
 * clipboard) and anything copied before the exam. Only works while the exam
 * page has focus; best effort.
 */
export async function wipeClipboard(): Promise<void> {
  try {
    if (document.hasFocus()) await navigator.clipboard?.writeText("");
  } catch {
    // Permission denied or no clipboard access.
  }
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "TEXTAREA" || (target.tagName === "INPUT" && (target as HTMLInputElement).type === "text");
}

function describeCombo(e: KeyboardEvent, mac: boolean): string {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.metaKey) parts.push(mac ? "Cmd" : "Win");
  if (e.altKey) parts.push(mac ? "Option" : "Alt");
  if (e.shiftKey) parts.push("Shift");
  const key = e.code.startsWith("Digit") ? e.code.slice(5) : e.code.startsWith("Key") ? e.code.slice(3) : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (!["Control", "Meta", "Alt", "Shift"].includes(key)) parts.push(key === " " ? "Space" : key);
  return parts.join("+");
}

/** Mouse side buttons: 3 is Back, 4 is Forward. */
function isHistoryButton(e: MouseEvent): boolean {
  return e.button === 3 || e.button === 4;
}

/**
 * The browser lockdown and its monitoring: tab, focus, fullscreen, display,
 * clipboard, keyboard, mouse, history, print, devtools and network. Blocked
 * actions are prevented and reported as events. Conditions are cross-checked
 * by polling so a suppressed DOM event does not silently hide a violation.
 */
export class EnvironmentMonitor {
  private readonly cleanup: (() => void)[] = [];
  private pollTimer: number | null = null;
  private blurTimer: number | null = null;
  private readonly baseDpr = window.devicePixelRatio || 1;
  private readonly mac = isMac();
  /** Last time each kind of blocked action was reported, so one gesture is one event. */
  private readonly lastLogged = new Map<string, number>();

  state: EnvironmentState = {
    visible: document.visibilityState === "visible",
    focused: document.hasFocus(),
    fullscreen: isFullscreen(),
    online: navigator.onLine,
    awaySince: null,
  };

  private readonly hidden: Sustained<Detail>;
  private readonly blurred: Sustained<Detail>;
  private readonly notFullscreen: Sustained<Detail>;
  private readonly displays: Sustained<Detail>;
  private readonly resized: Sustained<Detail>;
  private readonly devtools: Sustained<Detail>;
  private readonly offline: Sustained<Detail>;

  constructor(
    private readonly emit: Emit,
    private readonly onChange: (state: EnvironmentState) => void,
  ) {
    const track = (type: Parameters<Emit>[0], minMs: number, clearMs = 0) =>
      new Sustained<Detail>(
        minMs,
        {
          start: (since, detail) => emit(type, { ...detail }, { phase: "start", at: Date.now() - (performance.now() - since) }),
          end: (durationMs, detail) => emit(type, { ...detail }, { phase: "end", durationMs }),
        },
        clearMs,
      );
    this.hidden = track("TAB_HIDDEN", 0);
    this.blurred = track("WINDOW_BLUR", 0);
    this.notFullscreen = track("FULLSCREEN_EXIT", 0);
    this.displays = track("MULTIPLE_DISPLAYS", 0);
    this.resized = track("WINDOW_RESIZED", 1_500, 500);
    this.devtools = track("DEVTOOLS_SUSPECTED", 1_500, 1_000);
    this.offline = track("NETWORK_OFFLINE", 0);
  }

  start(): void {
    const on = <K extends keyof WindowEventMap>(
      target: Window | Document,
      type: K | string,
      fn: (e: Event) => void,
      options: AddEventListenerOptions = { capture: true },
    ) => {
      target.addEventListener(type, fn, options);
      this.cleanup.push(() => target.removeEventListener(type, fn, options));
    };

    on(document, "visibilitychange", () => this.evaluate("visibilitychange"));
    on(window, "blur", () => {
      // A tab switch fires blur first; wait a moment so it is recorded once, as TAB_HIDDEN.
      if (this.blurTimer !== null) window.clearTimeout(this.blurTimer);
      this.blurTimer = window.setTimeout(() => this.evaluate("blur"), 200);
    });
    on(window, "focus", () => {
      this.evaluate("focus");
      // Whatever was captured or copied while away (a snip, a screenshot) cannot be kept on the clipboard.
      void wipeClipboard();
    });
    on(document, "fullscreenchange", () => this.evaluate("fullscreenchange"));
    on(document, "webkitfullscreenchange", () => this.evaluate("fullscreenchange"));
    on(window, "resize", () => this.evaluate("resize"));
    on(window, "online", () => this.evaluate("online"));
    on(window, "offline", () => this.evaluate("offline"));

    const screenWithEvents = screen as Screen & EventTarget;
    if (typeof screenWithEvents.addEventListener === "function") {
      const fn = () => this.evaluate("screenchange");
      screenWithEvents.addEventListener("change", fn);
      this.cleanup.push(() => screenWithEvents.removeEventListener("change", fn));
    }

    // Clipboard: nothing goes in or out of the exam page.
    for (const type of ["copy", "cut", "paste"] as const) {
      on(document, type, (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.log("CLIPBOARD_BLOCKED", { action: type }, `CLIPBOARD_BLOCKED:${type}`);
      });
    }
    on(document, "drop", (e) => {
      e.preventDefault();
      this.log("CLIPBOARD_BLOCKED", { action: "drop" }, "CLIPBOARD_BLOCKED:drop");
    });
    on(document, "dragover", (e) => e.preventDefault());
    on(document, "dragstart", (e) => e.preventDefault());

    // Right-click: the context menu event, plus the raw right button as a
    // fallback for browsers or targets where contextmenu is not delivered.
    on(document, "contextmenu", (e) => {
      e.preventDefault();
      this.logContextMenu((e as MouseEvent).button === 2 ? "contextmenu" : "keyboard", e);
    });
    on(window, "mousedown", (e) => {
      const m = e as MouseEvent;
      if (m.button === 2) this.logContextMenu("right-button", m);
      if (isHistoryButton(m)) {
        e.preventDefault();
        this.log("NAVIGATION_BLOCKED", { via: m.button === 3 ? "mouse-back" : "mouse-forward" });
      }
    });
    // Chromium navigates on the side button's mouseup; preventing it keeps the page.
    on(window, "mouseup", (e) => {
      if (isHistoryButton(e as MouseEvent)) e.preventDefault();
    });
    on(window, "auxclick", (e) => {
      const m = e as MouseEvent;
      if (m.button === 2) {
        e.preventDefault();
        this.logContextMenu("right-button", m);
      }
      if (isHistoryButton(m) || m.button === 1) e.preventDefault();
    });

    on(document, "selectstart", (e) => {
      if (!isEditable(e.target)) e.preventDefault();
    });
    on(window, "beforeprint", () => this.log("PRINT_ATTEMPT", { via: "print-dialog" }));
    on(window, "keydown", (e) => this.onKey(e as KeyboardEvent));
    on(window, "keyup", (e) => {
      const k = e as KeyboardEvent;
      // Print Screen only reports keyup on Windows, after the capture is already on the clipboard.
      if (k.key === "PrintScreen" || k.code === "PrintScreen") {
        this.log("SCREENSHOT_ATTEMPT", { combo: describeCombo(k, this.mac), reason: "print-screen" });
        void wipeClipboard();
      }
    });

    this.lockHistory(on);
    void wipeClipboard();

    this.pollTimer = window.setInterval(() => this.evaluate("poll"), 1_000);
    this.evaluate("start");
  }

  stop(): void {
    for (const fn of this.cleanup.splice(0)) fn();
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    if (this.blurTimer !== null) window.clearTimeout(this.blurTimer);
    this.pollTimer = null;
    const now = performance.now();
    for (const s of [this.hidden, this.blurred, this.notFullscreen, this.displays, this.resized, this.devtools, this.offline]) {
      s.flush(now);
    }
  }

  /**
   * Back and forward stay on the exam. An extra history entry for the exam URL
   * means Back lands on the exam again; the popstate is caught before the app
   * router sees it (capture listeners run first on the window), the entry is
   * pushed back, and the attempt is reported. Mouse side buttons are cancelled
   * in the mouse listeners, and the trackpad swipe by `overscroll-behavior`.
   */
  private lockHistory(on: (target: Window, type: string, fn: (e: Event) => void) => void): void {
    const examUrl = location.href;
    // A copy of the exam's own entry, router state included, so landing on either is the same page.
    const examState: unknown = history.state;
    const trap = () => history.pushState(examState && typeof examState === "object" ? { ...examState, proctorLock: true } : { proctorLock: true }, "", examUrl);
    try {
      trap();
    } catch {
      return;
    }
    on(window, "popstate", (e) => {
      e.stopImmediatePropagation();
      try {
        trap();
      } catch {
        // History writes are rate limited; the next popstate tries again.
      }
      this.log("NAVIGATION_BLOCKED", { via: "history" });
    });
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      this.logContextMenu("keyboard", e);
      return;
    }
    const blocked = classifyShortcut(e, this.mac);
    if (blocked) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        // Clipboard keys share their key with the copy/cut/paste listeners, so one gesture is one event.
        if (blocked.type === "CLIPBOARD_BLOCKED") {
          this.log(blocked.type, { action: blocked.reason, via: "keyboard" }, `${blocked.type}:${blocked.reason}`);
        } else {
          const key = blocked.type === "SHORTCUT_BLOCKED" ? `${blocked.type}:${blocked.reason}` : blocked.type;
          this.log(blocked.type, { combo: describeCombo(e, this.mac), reason: blocked.reason }, key);
        }
      }
      if (blocked.type === "SCREENSHOT_ATTEMPT") void wipeClipboard();
      return;
    }
    // The Windows key alone opens the Start menu; when the keyboard is locked it reaches the page.
    if (!this.mac && e.key === "Meta") e.preventDefault();
    // Select-all outside answer fields would select the whole exam page.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && !isEditable(e.target)) e.preventDefault();
  }

  /** One event per right-click gesture (mousedown, auxclick and contextmenu all fire for it). */
  private logContextMenu(via: string, e: Event): void {
    const target = e.target instanceof Element ? e.target.tagName.toLowerCase() : "page";
    this.log("CONTEXT_MENU_BLOCKED", { via, target });
  }

  /** Reports a blocked action, at most once per gesture for each kind (`key`, by default the event type). */
  private log(type: EventType, data: Detail, key: string = type): void {
    const now = performance.now();
    if (now - (this.lastLogged.get(key) ?? -Infinity) < 600) return;
    this.lastLogged.set(key, now);
    this.emit(type, data);
  }

  private evaluate(trigger: string): void {
    const now = performance.now();
    const visible = document.visibilityState === "visible";
    const focused = document.hasFocus();
    const fullscreen = isFullscreen();
    const online = navigator.onLine;
    const detail = trigger === "poll" ? { detectedBy: "poll" } : {};

    this.hidden.update(!visible, now, detail);
    // Blur while hidden is part of the tab switch, not a separate violation.
    this.blurred.update(visible && !focused, now, detail);
    this.notFullscreen.update(!fullscreen, now, {});
    this.offline.update(!online, now, {});

    const extended = hasMultipleDisplays();
    this.displays.update(extended === true, now, {});

    if (!fullscreen) {
      const narrow = window.innerWidth < screen.availWidth * 0.8 || window.innerHeight < screen.availHeight * 0.7;
      this.resized.update(narrow, now, {
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        screen: `${screen.availWidth}x${screen.availHeight}`,
      });
    } else {
      this.resized.update(false, now);
    }

    // In fullscreen the viewport should cover the screen. One side cut short
    // means something is docked inside the window: almost always DevTools.
    if (fullscreen && visible) {
      const check = dockedDevtoolsSuspected({
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        screenWidth: screen.width,
        screenHeight: screen.height,
        zoom: (window.devicePixelRatio || 1) / this.baseDpr,
      });
      this.devtools.update(check.suspected, now, { widthGap: check.widthGap, heightGap: check.heightGap });
    } else {
      this.devtools.update(false, now);
    }

    const away = !visible || !focused;
    const awaySince = away ? (this.state.awaySince ?? Date.now()) : null;
    const next: EnvironmentState = { visible, focused, fullscreen, online, awaySince };
    if (
      next.visible !== this.state.visible ||
      next.focused !== this.state.focused ||
      next.fullscreen !== this.state.fullscreen ||
      next.online !== this.state.online ||
      next.awaySince !== this.state.awaySince
    ) {
      this.state = next;
      this.onChange(next);
    }
  }
}
