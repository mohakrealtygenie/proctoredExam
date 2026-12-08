import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

import type { SebProof } from "@/lib/proctor/protocol";

import { HttpError, isRecord } from "./http";

/**
 * Safe Exam Browser (SEB) support.
 *
 * SEB is a locked-down browser for Windows, macOS and iPad. While it runs, the
 * candidate cannot switch apps, open tabs, take screenshots, share or record the
 * screen, or use a second display, and the apps listed below are closed. A web
 * page cannot enforce any of that itself, so the exam only starts inside SEB.
 *
 * How the server knows the page is really running in SEB with our settings:
 * SEB exposes `SafeExamBrowser.security.configKey`, which is
 * SHA-256(page URL + Config Key). The Config Key is a hash of the SEB settings,
 * so a candidate who edits the settings (to allow screenshots, say) produces a
 * different key and is refused. See https://safeexambrowser.org/developer/seb-config-key.html
 *
 * Accepted Config Keys:
 *  - the key computed here for the settings file this app serves at /exam.seb, and
 *  - any keys in SEB_CONFIG_KEYS (comma separated), copied from SEB's own
 *    settings window. Use these if the computed key is not recognised.
 * SEB_BROWSER_EXAM_KEYS, if set, must also match. The Browser Exam Key also
 * covers the SEB program itself, which makes faking SEB much harder, but it
 * changes with every SEB version and platform.
 */

/** Exams open only in SEB unless PROCTOR_REQUIRE_SEB=0 (for local development). */
export function sebRequired(): boolean {
  return process.env.PROCTOR_REQUIRE_SEB !== "0";
}

function envKeys(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter((k) => /^[0-9a-f]{64}$/.test(k));
}

/** The address students reach the app on; the SEB start page and quit link live here. */
export function publicOrigin(fallback: string): string {
  return (process.env.PROCTOR_PUBLIC_URL || fallback).replace(/\/+$/, "");
}

// ── Settings file ───────────────────────────────────────────────────────────

type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };
type PlistDict = { [key: string]: PlistValue };

const OS_MAC = 0;
const OS_WIN = 1;

/** Apps SEB closes before the exam: messaging, calls, remote control, screen capture, AI assistants, other browsers, music. */
const PROHIBITED: { name: string; mac?: [string, string]; win?: string[] }[] = [
  { name: "Spotify", mac: ["Spotify", "com.spotify.client"], win: ["Spotify.exe"] },
  { name: "Music", mac: ["Music", "com.apple.Music"] },
  { name: "Messages", mac: ["Messages", "com.apple.MobileSMS"] },
  { name: "FaceTime", mac: ["FaceTime", "com.apple.FaceTime"] },
  { name: "WhatsApp", mac: ["WhatsApp", "net.whatsapp.WhatsApp"], win: ["WhatsApp.exe"] },
  { name: "Telegram", mac: ["Telegram", "ru.keepcoder.Telegram"], win: ["Telegram.exe"] },
  { name: "Discord", mac: ["Discord", "com.hnc.Discord"], win: ["Discord.exe"] },
  { name: "Slack", mac: ["Slack", "com.tinyspeck.slackmacgap"], win: ["slack.exe"] },
  { name: "Microsoft Teams", mac: ["Microsoft Teams", "com.microsoft.teams2"], win: ["ms-teams.exe", "Teams.exe"] },
  { name: "Zoom", mac: ["zoom.us", "us.zoom.xos"], win: ["Zoom.exe"] },
  { name: "Skype", mac: ["Skype", "com.skype.skype"], win: ["Skype.exe"] },
  { name: "Google Meet / Chrome", mac: ["Google Chrome", "com.google.Chrome"], win: ["chrome.exe"] },
  { name: "Safari", mac: ["Safari", "com.apple.Safari"] },
  { name: "Firefox", mac: ["firefox", "org.mozilla.firefox"], win: ["firefox.exe"] },
  { name: "Microsoft Edge", mac: ["Microsoft Edge", "com.microsoft.edgemac"], win: ["msedge.exe"] },
  { name: "Brave", mac: ["Brave Browser", "com.brave.Browser"], win: ["brave.exe"] },
  { name: "Arc", mac: ["Arc", "company.thebrowser.Browser"] },
  { name: "Opera", mac: ["Opera", "com.operasoftware.Opera"], win: ["opera.exe"] },
  { name: "TeamViewer", mac: ["TeamViewer", "com.teamviewer.TeamViewer"], win: ["TeamViewer.exe"] },
  { name: "AnyDesk", mac: ["AnyDesk", "com.philandro.anydesk"], win: ["AnyDesk.exe"] },
  { name: "Screen Sharing", mac: ["Screen Sharing", "com.apple.ScreenSharing"] },
  { name: "Remote Desktop", win: ["mstsc.exe"] },
  { name: "OBS Studio", mac: ["OBS", "com.obsproject.obs-studio"], win: ["obs64.exe", "obs32.exe"] },
  { name: "Loom", mac: ["Loom", "com.loom.desktop"], win: ["Loom.exe"] },
  { name: "QuickTime Player", mac: ["QuickTime Player", "com.apple.QuickTimePlayerX"] },
  { name: "Screenshot", mac: ["Screenshot", "com.apple.screenshot.launcher"], win: ["SnippingTool.exe", "ScreenSketch.exe"] },
  { name: "CleanShot X", mac: ["CleanShot X", "pl.maketheweb.cleanshotx"] },
  { name: "Shottr", mac: ["Shottr", "cc.ffitch.shottr"] },
  { name: "ShareX", win: ["ShareX.exe"] },
  { name: "ChatGPT", mac: ["ChatGPT", "com.openai.chat"], win: ["ChatGPT.exe"] },
  { name: "Claude", mac: ["Claude", "com.anthropic.claudefordesktop"], win: ["claude.exe"] },
  { name: "Notes", mac: ["Notes", "com.apple.Notes"] },
];

function prohibitedProcesses(): PlistDict[] {
  const entry = (os: number, description: string, executable: string, identifier = ""): PlistDict => ({
    active: true,
    currentUser: true,
    description,
    executable,
    identifier,
    ignoreInAAC: true,
    originalName: executable,
    os,
    strongKill: false,
    user: "",
    windowHandlingProcess: "",
  });
  const out: PlistDict[] = [];
  for (const app of PROHIBITED) {
    if (app.mac) out.push(entry(OS_MAC, app.name, app.mac[0], app.mac[1]));
    for (const exe of app.win ?? []) out.push(entry(OS_WIN, app.name, exe));
  }
  return out;
}

/**
 * True when the exam is served from this computer or the home/office network (local testing).
 * macOS Assessment Mode cuts every other app off the internet, including a dev server running
 * on the same Mac, which then can't reach the database. Deployed exams always use it.
 */
function servedLocally(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

/** Strict exam settings. Keys SEB does not know on a platform are ignored there. */
export function sebSettings(origin: string): PlistDict {
  return {
    sebConfigPurpose: 0, // start an exam (not "configure a client")
    startURL: `${origin}/`,
    quitURL: `${origin}/seb/quit`,
    quitURLConfirm: false,
    allowQuit: true, // quitting closes the exam page, which submits the attempt
    sendBrowserExamKey: true,
    // Always the modern WebView (WKWebView). SEB's default opens pages on the exam's own host
    // in the deprecated classic WebView whenever sendBrowserExamKey is on, and the classic one
    // has no camera or microphone support. 0 automatic, 1 classic, 2 modern in new tabs, 3 modern.
    browserWindowWebView: 3,
    browserWindowWebViewClassicHideDeprecationNote: false,
    examSessionClearCookiesOnStart: true,
    examSessionClearCookiesOnEnd: true,

    // One window, no tabs, no navigation away.
    browserViewMode: 1,
    newBrowserWindowByLinkPolicy: 0,
    newBrowserWindowByScriptPolicy: 0,
    newBrowserWindowByLinkBlockForeign: true,
    blockPopUpWindows: true,
    allowBrowsingBackForward: false,
    browserWindowAllowReload: false,
    showReloadButton: false,
    showMenuBar: false,
    allowDeveloperConsole: false,
    allowPreferencesWindow: false,
    allowSpellCheck: false,
    allowDictionaryLookup: false,
    allowPDFReaderToolbar: false,
    enablePrivateClipboard: true,
    enableRightMouse: false,

    // Camera and microphone for proctoring.
    allowAudioCapture: true,
    allowVideoCapture: true,
    browserMediaCaptureCamera: true,
    browserMediaCaptureMicrophone: true,
    browserMediaAutoplay: true,

    // No screenshots, recording, sharing, mirroring or extra displays.
    enablePrintScreen: false,
    allowScreenSharing: false,
    allowDisplayMirroring: false,
    allowedDisplaysMaxNumber: 1,
    allowVirtualMachine: false,
    allowSiri: false,
    allowDictation: false,
    enableAppSwitcherCheck: true,
    detectStoppedProcess: true,
    // macOS Assessment Mode (AAC): the OS itself blocks other apps, screenshots, screen sharing
    // and other apps' network access. SEB 3.7+ reads lockdownModePolicy (0 automatic,
    // 1 classic kiosk mode, 2 Assessment Mode); the older enableMacOSAAC key is ignored.
    // Classic mode only when testing against a server on this computer.
    lockdownModePolicy: servedLocally(origin) ? 1 : 2,

    // Windows kiosk mode: a separate desktop, no task switching or start menu.
    createNewDesktop: true,
    killExplorerShell: false,
    enableAltTab: false,
    enableAltEsc: false,
    enableAltF4: false,
    enableCtrlEsc: false,
    enableStartMenu: false,
    enableEsc: false,

    prohibitedProcesses: prohibitedProcesses(),
    permittedProcesses: [],
  };
}

function plistValue(value: PlistValue, indent: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  if (typeof value === "boolean") return `${indent}<${value}/>`;
  if (typeof value === "number") return `${indent}<integer>${Math.trunc(value)}</integer>`;
  if (typeof value === "string") return `${indent}<string>${esc(value)}</string>`;
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}<array/>`;
    return `${indent}<array>\n${value.map((v) => plistValue(v, indent + "\t")).join("\n")}\n${indent}</array>`;
  }
  const body = Object.entries(value)
    .map(([k, v]) => `${indent}\t<key>${esc(k)}</key>\n${plistValue(v, indent + "\t")}`)
    .join("\n");
  return `${indent}<dict>\n${body}\n${indent}</dict>`;
}

/** The settings as an unencrypted SEB settings file (XML property list). */
export function sebSettingsFile(origin: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n' +
    plistValue(sebSettings(origin), "") +
    "\n</plist>\n"
  );
}

/** SEB's canonical JSON: keys sorted case-insensitively at every level, no whitespace. */
function canonicalJson(value: PlistValue): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value)
      .filter((k) => k !== "originatorVersion")
      .sort((a, b) => {
        const x = a.toLowerCase();
        const y = b.toLowerCase();
        return x < y ? -1 : x > y ? 1 : 0;
      });
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k]!)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Config Key of the settings file served for this origin. */
export function computedConfigKey(origin: string): string {
  return createHash("sha256").update(canonicalJson(sebSettings(origin)), "utf8").digest("hex");
}

// ── Verification ────────────────────────────────────────────────────────────

export function parseSebProof(value: unknown): SebProof | null {
  if (!isRecord(value)) return null;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);
  const url = str(value.url, 2048);
  if (!url) return null;
  return {
    url,
    configKeyHash: str(value.configKeyHash, 128)?.toLowerCase() ?? null,
    browserExamKeyHash: str(value.browserExamKeyHash, 128)?.toLowerCase() ?? null,
    version: str(value.version, 120),
  };
}

function matches(url: string, presented: string | null, keys: string[]): boolean {
  if (!presented || !/^[0-9a-f]{64}$/.test(presented)) return false;
  const got = Buffer.from(presented, "hex");
  return keys.some((key) => timingSafeEqual(got, createHash("sha256").update(url + key, "utf8").digest()));
}

export interface SebVerdict {
  ok: boolean;
  /** Why it failed, for the candidate. */
  code?: "seb_required" | "seb_unverified" | "seb_not_configured";
  message?: string;
  version?: string | null;
}

/**
 * Checks that the request comes from SEB running our settings.
 * `proof` is what the page read from the SEB JavaScript API; `headers` are
 * SEB's request headers, used when the JavaScript API is not available.
 */
export function verifySeb(
  proof: SebProof | null,
  headers: Headers,
  requestUrl: string,
  originHeader: string,
): SebVerdict {
  const origin = publicOrigin(originHeader);
  const configKeys = [...new Set([computedConfigKey(origin), ...envKeys("SEB_CONFIG_KEYS")])];
  const examKeys = envKeys("SEB_BROWSER_EXAM_KEYS");

  const candidates: { url: string; config: string | null; exam: string | null }[] = [];
  if (proof) {
    let sameOrigin = false;
    try {
      const u = new URL(proof.url);
      sameOrigin = u.origin === new URL(originHeader).origin || u.origin === new URL(origin).origin;
    } catch {
      sameOrigin = false;
    }
    if (sameOrigin) candidates.push({ url: proof.url.split("#")[0]!, config: proof.configKeyHash, exam: proof.browserExamKeyHash });
  }
  const headerConfig = headers.get("x-safeexambrowser-configkeyhash")?.toLowerCase() ?? null;
  const headerExam = headers.get("x-safeexambrowser-requesthash")?.toLowerCase() ?? null;
  if (headerConfig || headerExam) candidates.push({ url: requestUrl.split("#")[0]!, config: headerConfig, exam: headerExam });

  if (candidates.length === 0) {
    return {
      ok: false,
      code: "seb_required",
      message: "This exam can only be taken in Safe Exam Browser. Open it from the link in your exam email.",
    };
  }
  const ok = candidates.some(
    (c) => matches(c.url, c.config, configKeys) && (examKeys.length === 0 || matches(c.url, c.exam, examKeys)),
  );
  if (!ok) {
    return {
      ok: false,
      code: "seb_unverified",
      message:
        "Safe Exam Browser is running with different settings. Quit it, then open the exam again from the link in your exam email.",
      version: proof?.version ?? null,
    };
  }
  return { ok: true, version: proof?.version ?? null };
}

/** Throws unless SEB is verified (or not required). */
export function requireSeb(proof: SebProof | null, headers: Headers, requestUrl: string, originHeader: string): SebVerdict {
  if (!sebRequired()) return { ok: true, version: proof?.version ?? null };
  const verdict = verifySeb(proof, headers, requestUrl, originHeader);
  if (!verdict.ok) throw new HttpError(403, verdict.code!, verdict.message!);
  return verdict;
}
