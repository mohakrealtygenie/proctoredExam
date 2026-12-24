"use client";

import type { FaceLandmarker, ObjectDetector } from "@mediapipe/tasks-vision";
import { useEffect, useId, useRef, useState } from "react";

import { AudioMonitor } from "@/lib/proctor/client/audio-monitor";
import type { StudentExam } from "@/lib/exam-types";
import {
  isBraveBrowser,
  isDesktopDevice,
  isFullscreen,
  keyboardLockSupported,
  releaseKeyboardLock,
  requestFullscreen,
} from "@/lib/proctor/client/environment-monitor";
import {
  acquireMedia,
  createAnalysisVideo,
  describeMediaError,
  detectGraphics,
  hasMultipleDisplays,
  listDevices,
  stopMedia,
  waitForVideo,
  type AcquiredMedia,
  type DeviceLists,
} from "@/lib/proctor/client/media";
import { detectObjects, headsetDevices, loadObjectDetector, otherPeople, type SeenObject } from "@/lib/proctor/client/gadget-monitor";
import { boundingBox, calibrate, detect, faceMetrics, loadFaceLandmarker, type Baseline } from "@/lib/proctor/client/vision";
import { TIMING } from "@/lib/proctor/protocol";

import { CameraIcon, CheckIcon, ChevronLeft, ChevronRight, ExpandIcon, FaceScanIcon, MicIcon, WarningIcon } from "../icons";
import { Button, Notice, Select, Spinner, cx, type Tone } from "../ui";
import { CameraPreview } from "./camera-preview";
import { ExamSteps } from "./steps";
import type { ReadyMedia } from "./exam-app";

type CheckState = "pending" | "running" | "pass" | "warn" | "fail";

interface Check {
  label: string;
  state: CheckState;
  detail: string;
  /** What the candidate should do (or wait for) while this check isn't done. */
  todo?: string;
}

interface Acquired {
  media: AcquiredMedia;
  video: HTMLVideoElement;
  audio: AudioMonitor;
}

const isDone = (c: Check) => c.state === "pass" || c.state === "warn";

function release(a: Acquired | null): void {
  if (!a) return;
  a.audio.stop();
  stopMedia(a.media);
  a.video.remove();
}

function environmentChecks(): Check[] {
  const basicsOk =
    window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof WebAssembly === "object" &&
    !!crypto?.subtle &&
    (document.fullscreenEnabled || "webkitFullscreenEnabled" in document);
  // The lockdown needs Keyboard Lock (Chromium): without it Esc, Ctrl/Cmd+W and app switching can't be held back.
  const lockOk = keyboardLockSupported();
  const brave = isBraveBrowser();
  const desktop = isDesktopDevice();
  const graphics = detectGraphics();
  const displays = hasMultipleDisplays();
  return [
    {
      label: "Browser",
      state: basicsOk && lockOk ? "pass" : "fail",
      detail: !basicsOk
        ? "This browser can't run the exam. Use the latest Google Chrome or Microsoft Edge over a secure (https) connection."
        : !lockOk
          ? brave
            ? "Brave Shields is hiding the keyboard lock. Click the Brave lion icon in the address bar and turn off fingerprint blocking (or Shields) for this site, then check again. Or use Google Chrome or Microsoft Edge."
            : "This browser can't lock the keyboard in full screen. Use the latest Google Chrome or Microsoft Edge."
          : "Supports full screen, keyboard lock and a secure connection.",
      todo: basicsOk && !lockOk && brave ? "Turn off Brave Shields for this site" : "Switch to Chrome or Edge",
    },
    {
      label: "Computer",
      state: !desktop || graphics.verdict?.kind === "hypervisor" ? "fail" : graphics.verdict ? "warn" : "pass",
      detail: !desktop
        ? "Phones and tablets can't be used. Use a laptop or desktop computer."
        : graphics.verdict?.kind === "hypervisor"
          ? `This looks like a virtual machine (${graphics.verdict.match}). Take the exam on your own computer directly.`
          : graphics.verdict
            ? `Graphics acceleration is off (${graphics.verdict.match}). Turn on hardware acceleration in your browser settings if the exam runs slowly.`
            : "A laptop or desktop, not a virtual machine.",
      todo: !desktop ? "Switch to a laptop or desktop" : "Use your own computer, not a virtual machine",
    },
    {
      label: "Automation",
      state: navigator.webdriver ? "fail" : "pass",
      detail: navigator.webdriver ? "This browser is being controlled by automation software." : "No automation software is controlling this browser.",
      todo: "Close the automation software",
    },
    {
      label: "Displays",
      state: displays === true ? "fail" : displays === null ? "warn" : "pass",
      detail:
        displays === true
          ? "More than one display is connected. Disconnect extra monitors, then check again."
          : displays === null
            ? "This browser does not report connected displays; extra monitors will still be flagged if detected."
            : "Only one display is connected.",
      todo: "Disconnect extra monitors",
    },
  ];
}

// ── Face guide ──────────────────────────────────────────────────────────────

/** The preview is shown 4:3, mirrored, and cropped to fill (object-cover). */
const PREVIEW_ASPECT = 4 / 3;
/** The face oval, as fractions of the preview: centred, 38% wide and 62% tall. */
const OVAL = { rx: 0.19, ry: 0.31 };
/** The same oval in a 100×75 viewBox, starting at 12 o'clock so the scan ring fills clockwise from the top. */
const OVAL_PATH = "M50 14.25A19 23.25 0 1 1 50 60.75A19 23.25 0 1 1 50 14.25";

/** Maps normalised camera-frame coordinates to where they appear in the mirrored, cropped preview. */
function previewMapping(video: HTMLVideoElement) {
  const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : PREVIEW_ASPECT;
  const fx = aspect > PREVIEW_ASPECT ? PREVIEW_ASPECT / aspect : 1;
  const fy = aspect < PREVIEW_ASPECT ? aspect / PREVIEW_ASPECT : 1;
  return {
    x: (x: number) => 1 - (x - (1 - fx) / 2) / fx,
    y: (y: number) => (y - (1 - fy) / 2) / fy,
    w: (w: number) => w / fx,
    h: (h: number) => h / fy,
  };
}

interface FaceHint {
  ok: boolean;
  text: string;
}

/** Live coaching before the face scan: where the face sits relative to the oval the candidate sees. */
function faceHint(landmarker: FaceLandmarker, video: HTMLVideoElement): FaceHint | null {
  const result = detect(landmarker, video);
  if (!result) return null;
  const faces = result.faceLandmarks;
  if (faces.length === 0) return { ok: false, text: "We can't see your face. Sit facing the camera." };
  if (faces.length > 1) return { ok: false, text: "Only you should be in view." };
  const box = boundingBox(faces[0]!);
  const view = previewMapping(video);
  const cx = view.x((box.minX + box.maxX) / 2);
  const cy = view.y((box.minY + box.maxY) / 2);
  const height = view.h(box.maxY - box.minY);
  if (height < 0.22) return { ok: false, text: "Move a little closer to the camera." };
  if (height > 0.8) return { ok: false, text: "Move back a little." };
  const dx = (cx - 0.5) / OVAL.rx;
  const dy = (cy - 0.5) / OVAL.ry;
  if (dx * dx + dy * dy > 0.3) {
    // The preview is a mirror: moving to your left moves your image left.
    if (Math.abs(dx) > Math.abs(dy)) return { ok: false, text: cx > 0.5 ? "Move a little to your left." : "Move a little to your right." };
    return { ok: false, text: "Tilt your screen until your face is inside the oval." };
  }
  // Same tolerance the scan itself uses, so "looks good" means the scan will accept these frames.
  if (Math.abs(faceMetrics(result, 0).yawRatio - 0.5) >= 0.2) return { ok: false, text: "Turn to face the screen." };
  return { ok: true, text: "Looks good. Now press Start face scan." };
}

function FaceGuide({ state, progress, aligned }: { state: CheckState; progress: number; aligned: boolean }) {
  const maskId = `face-oval-${useId().replace(/[^\w-]/g, "")}`;
  const done = state === "pass";
  const scanning = state === "running";
  return (
    <svg viewBox="0 0 100 75" preserveAspectRatio="none" aria-hidden className="pointer-events-none absolute inset-0 size-full">
      <defs>
        <mask id={maskId}>
          <rect width="100" height="75" fill="white" />
          <path d={OVAL_PATH} fill="black" />
        </mask>
      </defs>
      {/* Dim everything outside the oval so the eye goes straight to it. */}
      <rect width="100" height="75" mask={`url(#${maskId})`} className="fill-black transition-[fill-opacity] duration-500" style={{ fillOpacity: done ? 0.12 : 0.42 }} />
      <path
        d={OVAL_PATH}
        fill="none"
        strokeWidth={0.55}
        strokeDasharray={done || scanning || aligned ? undefined : "1.6 1.2"}
        // Dashed while you're getting into place, solid once you're in it, green only when the scan is saved.
        className={cx("transition-[stroke,stroke-opacity] duration-300", done ? "stroke-ok-vivid" : "stroke-white")}
        style={{ strokeOpacity: scanning ? 0.3 : done || aligned ? 1 : 0.8 }}
      />
      {scanning && (
        <path
          d={OVAL_PATH}
          pathLength={100}
          fill="none"
          strokeWidth={0.95}
          strokeLinecap="round"
          strokeDasharray="100 100"
          className="stroke-white"
          style={{ strokeDashoffset: 100 - progress * 100, transition: "stroke-dashoffset 160ms linear" }}
        />
      )}
    </svg>
  );
}

// ── Checklist ───────────────────────────────────────────────────────────────

const STATE_TONE: Record<CheckState, Tone> = { pending: "neutral", running: "accent", pass: "ok", warn: "warn", fail: "danger" };

function StateIcon({ state, small }: { state: CheckState; small?: boolean }) {
  const box = small ? "size-[18px]" : "size-[22px]";
  if (state === "running") {
    return (
      <span className={cx("flex items-center justify-center", box)}>
        <Spinner className={cx("text-accent", small ? "size-[15px]" : "size-[18px]")} />
      </span>
    );
  }
  const tone = STATE_TONE[state];
  return (
    <span
      className={cx(
        "flex shrink-0 items-center justify-center rounded-full",
        box,
        tone === "ok" && "bg-ok text-white",
        tone === "warn" && "bg-warn text-white",
        tone === "danger" && "bg-danger text-white",
        tone === "neutral" && "border-2 border-surface-3",
      )}
    >
      {state === "pass" && <CheckIcon size={small ? 11 : 14} strokeWidth={2.8} />}
      {(state === "warn" || state === "fail") && <span className={cx("leading-none font-bold", small ? "text-[11px]" : "text-[13px]")}>!</span>}
    </span>
  );
}

/** Worst state first: what a collapsed group shows. */
const SUMMARY_ORDER: CheckState[] = ["fail", "running", "pending", "warn", "pass"];

function groupSummary(checks: Check[]): { state: CheckState; text: string } {
  const state = SUMMARY_ORDER.find((s) => checks.some((c) => c.state === s)) ?? "pass";
  const failing = checks.filter((c) => c.state === "fail").length;
  const done = checks.filter(isDone).length;
  const text =
    failing > 0
      ? `${failing} to fix`
      : done < checks.length
        ? `${done} of ${checks.length} done`
        : state === "warn"
          ? "Passed, with a note"
          : checks.length === 1
            ? "Passed"
            : `All ${checks.length} passed`;
  return { state, text };
}

function CheckGroup({ title, checks, open, onToggle }: { title: string; checks: Check[]; open: boolean; onToggle: () => void }) {
  const panelId = useId();
  const summary = groupSummary(checks);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className="focus-ring flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors duration-150 hover:bg-surface-2/70"
      >
        <StateIcon state={summary.state} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold tracking-[-0.012em]">{title}</span>
          <span className={cx("block text-[13px]", summary.state === "fail" ? "text-danger" : "text-muted")}>{summary.text}</span>
        </span>
        <ChevronRight size={16} className={cx("shrink-0 text-subtle transition-transform duration-200 ease-[var(--ease-out)]", open && "rotate-90")} />
      </button>
      <div
        id={panelId}
        inert={!open}
        className={cx(
          "grid transition-[grid-template-rows] duration-300 ease-[var(--ease-out)] motion-reduce:transition-none",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <ul className="min-h-0 overflow-hidden">
          {checks.map((c) => (
            <li key={c.label} className="flex items-start gap-3 pr-5 pb-3 pl-[54px] first:pt-0.5">
              <span className="mt-px">
                <StateIcon state={c.state} small />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">{c.label}</p>
                <p className={cx("mt-0.5 text-[13px] text-pretty break-words", c.state === "fail" ? "text-danger" : "text-muted")}>{c.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </li>
  );
}

// ── Desk check labels ───────────────────────────────────────────────────────

/** For sentences: "The camera can see a phone." */
const DESK_ARTICLE: Record<string, string> = { "cell phone": "a phone", laptop: "another screen", tv: "another screen", book: "a book or notes" };
/** For the camera overlay: "Phone in view". */
const DESK_NAME: Record<string, string> = { "cell phone": "phone", laptop: "another screen", tv: "another screen", book: "book or notes" };

/** How long the view must stay clear before a desk or room check passes. */
const CLEAR_FOR_MS = 2_000;

function joinAnd(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const SCAN_HOLD = "Hold still and keep looking at the middle of the screen.";

export function SystemCheck({
  exam,
  onBack,
  onStart,
}: {
  exam: StudentExam;
  onBack: () => void;
  onStart: (ready: ReadyMedia) => Promise<void>;
}) {
  const [env, setEnv] = useState<Check[]>(environmentChecks);
  const [landmarker, setLandmarker] = useState<FaceLandmarker | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [objectDetector, setObjectDetector] = useState<ObjectDetector | null>(null);
  const [objectError, setObjectError] = useState<string | null>(null);
  const [headsets, setHeadsets] = useState<string[] | null>(null);
  // What the object detector sees: things on the desk, and people besides the candidate.
  const [scene, setScene] = useState<{ items: SeenObject[]; people: SeenObject[]; itemsClearSince: number | null; peopleClearSince: number | null }>({
    items: [],
    people: [],
    itemsClearSince: null,
    peopleClearSince: null,
  });
  const [now, setNow] = useState(() => Date.now());
  const [acquired, setAcquired] = useState<Acquired | null>(null);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [devices, setDevices] = useState<DeviceLists | null>(null);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(false);
  const [hint, setHint] = useState<FaceHint | null>(null);
  const [calibration, setCalibration] = useState<{ state: CheckState; progress: number; message: string; baseline: Baseline | null }>({
    state: "pending",
    progress: 0,
    message: "",
    baseline: null,
  });
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const acquiredRef = useRef<Acquired | null>(null);
  const handedOff = useRef(false);

  useEffect(() => {
    let cancelled = false;
    loadFaceLandmarker().then(
      (l) => !cancelled && setLandmarker(l),
      (e: unknown) => !cancelled && setModelError(e instanceof Error ? e.message : String(e)),
    );
    loadObjectDetector().then(
      (d) => !cancelled && setObjectDetector(d),
      (e: unknown) => !cancelled && setObjectError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Release camera/mic if the candidate leaves this step without starting.
  useEffect(
    () => () => {
      if (!handedOff.current) release(acquiredRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!acquired) return;
    const id = window.setInterval(() => {
      const l = acquired.audio.level;
      setLevel(l);
      if (l > 0.25) setHeard(true);
    }, 100);
    return () => window.clearInterval(id);
  }, [acquired]);

  // Headphones and earbuds: re-checked whenever devices change.
  useEffect(() => {
    if (!acquired) return;
    let cancelled = false;
    const check = () => void headsetDevices().then((names) => !cancelled && setHeadsets(names));
    check();
    navigator.mediaDevices.addEventListener("devicechange", check);
    const id = window.setInterval(check, 3_000);
    return () => {
      cancelled = true;
      navigator.mediaDevices.removeEventListener("devicechange", check);
      window.clearInterval(id);
    };
  }, [acquired]);

  // Desk and room scan: no phone, second screen or notes in view, and nobody besides the candidate.
  useEffect(() => {
    if (!acquired || !objectDetector) return;
    const id = window.setInterval(() => {
      let seen: SeenObject[] = [];
      try {
        seen = detectObjects(objectDetector, acquired.video);
      } catch {
        seen = [];
      }
      const items = seen.filter((o) => o.label !== "person");
      const people = otherPeople(seen);
      const at = Date.now();
      setNow(at);
      setScene((d) => ({
        items,
        people,
        itemsClearSince: items.length > 0 ? null : (d.itemsClearSince ?? at),
        peopleClearSince: people.length > 0 ? null : (d.peopleClearSince ?? at),
      }));
    }, 800);
    return () => window.clearInterval(id);
  }, [acquired, objectDetector]);

  // Face position coaching, until the scan starts or is done.
  const coaching = !!acquired && !!landmarker && calibration.state !== "running" && calibration.state !== "pass";
  useEffect(() => {
    if (!coaching || !acquired || !landmarker) return;
    const id = window.setInterval(() => {
      try {
        setHint(faceHint(landmarker, acquired.video));
      } catch {
        setHint(null);
      }
    }, 300);
    return () => window.clearInterval(id);
  }, [coaching, acquired, landmarker]);

  async function enableMedia(cameraId?: string, microphoneId?: string) {
    setMediaBusy(true);
    setMediaError(null);
    release(acquiredRef.current);
    acquiredRef.current = null;
    setAcquired(null);
    setHint(null);
    setHeard(false);
    setCalibration({ state: "pending", progress: 0, message: "", baseline: null });
    try {
      const media = await acquireMedia(cameraId, microphoneId);
      const video = createAnalysisVideo(media.stream);
      const audio = new AudioMonitor(media.stream, null, null);
      const next = { media, video, audio };
      acquiredRef.current = next;
      await waitForVideo(video);
      await audio.start();
      setAcquired(next);
      setDevices(await listDevices());
    } catch (e) {
      release(acquiredRef.current);
      acquiredRef.current = null;
      setMediaError(describeMediaError(e));
    } finally {
      setMediaBusy(false);
    }
  }

  async function runCalibration() {
    const a = acquiredRef.current;
    if (!a || !landmarker) return;
    setCalibration({ state: "running", progress: 0, message: SCAN_HOLD, baseline: null });
    try {
      const baseline = await calibrate(landmarker, a.video, (p) =>
        setCalibration((c) => ({
          ...c,
          progress: p.progress,
          message:
            p.faceCount === 0
              ? "We lost your face. Move back inside the oval."
              : p.faceCount > 1
                ? "Someone else is in view. Only you should be visible."
                : SCAN_HOLD,
        })),
      );
      setCalibration({ state: "pass", progress: 1, message: "", baseline });
    } catch (e) {
      setCalibration({ state: "fail", progress: 0, message: e instanceof Error ? e.message : String(e), baseline: null });
    }
  }

  async function start() {
    const a = acquiredRef.current;
    if (!a || !landmarker || !objectDetector || !calibration.baseline) return;
    // Must be requested synchronously inside the click.
    const fullscreen = requestFullscreen();
    setStarting(true);
    setStartError(null);
    handedOff.current = true;
    try {
      await fullscreen.catch(() => {
        throw new Error("Full screen was blocked. Allow full screen for this site, then try again.");
      });
      // The exam must never start outside full screen: leaving it ends the attempt.
      await new Promise((r) => setTimeout(r, 150));
      if (!isFullscreen()) throw new Error("The exam needs full screen. Allow full screen for this site, then try again.");
      await onStart({ media: a.media, video: a.video, landmarker, objectDetector, baseline: calibration.baseline });
      a.audio.stop();
    } catch (e) {
      handedOff.current = false;
      setStartError(e instanceof Error ? e.message : String(e));
      setStarting(false);
      releaseKeyboardLock();
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    }
  }

  const TURN_ON = "Turn on your camera and microphone";
  const virtual = acquired?.media.virtualCamera ?? null;
  const cameraCheck: Check = acquired
    ? virtual
      ? { label: "Camera", state: "fail", detail: `${virtual} detected. Choose your real webcam below the preview.`, todo: "Choose your real webcam" }
      : { label: "Camera", state: "pass", detail: acquired.media.camera.label || "Camera connected." }
    : mediaError
      ? { label: "Camera", state: "fail", detail: mediaError, todo: "Allow camera access" }
      : { label: "Camera", state: mediaBusy ? "running" : "pending", detail: "Needed so the exam can be proctored.", todo: TURN_ON };
  const micCheck: Check = acquired
    ? acquired.media.microphone
      ? { label: "Microphone", state: "pass", detail: acquired.media.microphone.label || "Microphone connected." }
      : { label: "Microphone", state: "fail", detail: "No microphone found. Connect one, then turn your camera on again.", todo: "Connect a microphone" }
    : { label: "Microphone", state: mediaBusy ? "running" : "pending", detail: "Needed so the exam can be proctored.", todo: TURN_ON };
  const anyModelError = modelError ?? objectError;
  const modelCheck: Check =
    landmarker && objectDetector
      ? { label: "Proctoring tools", state: "pass", detail: "Face and phone detection is ready on this device." }
      : anyModelError
        ? { label: "Proctoring tools", state: "fail", detail: anyModelError, todo: "Reload the page to try again" }
        : { label: "Proctoring tools", state: "running", detail: "Loading face and phone detection…", todo: "Getting the proctoring tools ready…" };
  const headsetCheck: Check = !acquired
    ? { label: "Headphones and earbuds", state: "pending", detail: "Checked once your camera is on.", todo: TURN_ON }
    : headsets === null
      ? { label: "Headphones and earbuds", state: "running", detail: "Checking connected audio devices…", todo: "Checking for headphones…" }
      : headsets.length > 0
        ? {
            label: "Headphones and earbuds",
            state: "fail",
            detail: `Disconnect ${headsets.join(", ")}. Use your computer's built-in microphone and speakers.`,
            todo: "Disconnect your headphones or earbuds",
          }
        : { label: "Headphones and earbuds", state: "pass", detail: "None connected." };
  const deskClear = scene.itemsClearSince !== null && now - scene.itemsClearSince >= CLEAR_FOR_MS;
  const deskLabels = [...new Set(scene.items.map((o) => o.label))];
  const deskCheck: Check =
    !acquired || !objectDetector
      ? { label: "Clear desk", state: "pending", detail: "Checked once your camera is on.", todo: TURN_ON }
      : deskLabels.length > 0
        ? {
            label: "Clear desk",
            state: "fail",
            detail: `The camera can see ${joinAnd([...new Set(deskLabels.map((l) => DESK_ARTICLE[l] ?? l))])}. Put it away, out of reach.`,
            todo: "Clear your desk",
          }
        : deskClear
          ? { label: "Clear desk", state: "pass", detail: "No phone, other screen or notes in view." }
          : { label: "Clear desk", state: "running", detail: "Looking for phones, other screens and notes…", todo: "Checking your desk…" };
  const roomClear = scene.peopleClearSince !== null && now - scene.peopleClearSince >= CLEAR_FOR_MS;
  const roomCheck: Check =
    !acquired || !objectDetector
      ? { label: "Only you in view", state: "pending", detail: "Checked once your camera is on.", todo: TURN_ON }
      : scene.people.length > 0
        ? {
            label: "Only you in view",
            state: "fail",
            detail: "The camera can see someone else. Ask them to leave the room, or turn so that no one is behind you.",
            todo: "Make sure no one else is in view",
          }
        : roomClear
          ? { label: "Only you in view", state: "pass", detail: "No one else is in view." }
          : { label: "Only you in view", state: "running", detail: "Looking for other people in the room…", todo: "Checking the room…" };
  const pct = Math.round(calibration.progress * 100);
  const faceCheck: Check = !acquired
    ? { label: "Face scan", state: "pending", detail: "Done once your camera is on.", todo: TURN_ON }
    : calibration.state === "pass"
      ? { label: "Face scan", state: "pass", detail: "Your normal sitting position is saved." }
      : calibration.state === "running"
        ? { label: "Face scan", state: "running", detail: `Scanning… ${pct}%`, todo: "Hold still while we scan your face" }
        : calibration.state === "fail"
          ? { label: "Face scan", state: "fail", detail: calibration.message, todo: "Try the face scan again" }
          : { label: "Face scan", state: "pending", detail: "Press Start face scan under your camera.", todo: "Scan your face" };

  const groups = [
    { id: "computer", title: "This computer", checks: [...env, modelCheck] },
    { id: "media", title: "Camera and sound", checks: [cameraCheck, micCheck, headsetCheck] },
    { id: "you", title: "You and your desk", checks: [roomCheck, deskCheck, faceCheck] },
  ];
  const checks = groups.flatMap((g) => g.checks);
  const remaining = checks.filter((c) => !isDone(c));
  const ready = remaining.length === 0;
  const passed = checks.length - remaining.length;
  const failed = remaining.some((c) => c.state === "fail");
  // Fix problems first, then do the next thing that needs you, then wait for what's still checking.
  const next = remaining.find((c) => c.state === "fail") ?? remaining.find((c) => c.state === "pending") ?? remaining[0];
  const canCalibrate = !!acquired && !!landmarker && !virtual && calibration.state !== "running";

  const scanning = calibration.state === "running";
  const scanned = calibration.state === "pass";
  const overlay: { tone: "ok" | "warn" | "plain"; text: string } = scanning
    ? calibration.message === SCAN_HOLD
      ? { tone: "plain", text: `Hold still… ${pct}%` }
      : { tone: "warn", text: calibration.message }
    : scanned
      ? { tone: "ok", text: "Face scan done" }
      : !landmarker
        ? { tone: "plain", text: "Getting face detection ready…" }
        : hint
          ? { tone: hint.ok ? "ok" : "warn", text: hint.text }
          : { tone: "plain", text: "Fit your face inside the oval." };

  const view = acquired ? previewMapping(acquired.video) : null;
  const deskNames = [...new Set(deskLabels.map((l) => DESK_NAME[l] ?? l))];

  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-6 pb-20 sm:px-6 sm:pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          className="focus-ring -ml-1 inline-flex items-center gap-0.5 rounded-full py-1 pr-2 pl-1 text-[14px] text-accent hover:bg-accent-soft disabled:opacity-40"
          onClick={onBack}
          disabled={starting}
        >
          <ChevronLeft size={16} /> Rules
        </button>
        <ExamSteps current={2} />
      </div>

      <div className="animate-enter mt-8">
        <h1 className="text-title">Check your setup</h1>
        <p className="mt-1 text-[15px] text-muted text-pretty">
          {exam.title} · takes about a minute. Your camera and microphone are only analysed on this device.
        </p>
      </div>

      <div className="mt-7 grid items-start gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-8">
        <section className="animate-enter" aria-label="Camera">
          {acquired && view ? (
            <div className="overflow-hidden rounded-[22px] bg-surface shadow-[var(--shadow-md)] ring-1 ring-line">
              <CameraPreview stream={acquired.media.stream} className="">
                <FaceGuide state={calibration.state} progress={calibration.progress} aligned={coaching && !!hint?.ok} />

                {/* Outline what the desk and room checks object to, right where the candidate can see it. */}
                {[...scene.people, ...scene.items].map((o, i) =>
                  o.box ? (
                    <div
                      key={`${o.label}-${i}`}
                      aria-hidden
                      className="pointer-events-none absolute rounded-xl border-2 border-danger bg-danger/10"
                      style={{
                        left: `${Math.max(0, view.x(o.box.x + o.box.width)) * 100}%`,
                        top: `${Math.max(0, view.y(o.box.y)) * 100}%`,
                        width: `${view.w(o.box.width) * 100}%`,
                        height: `${view.h(o.box.height) * 100}%`,
                      }}
                    >
                      <span className="absolute top-1 left-1 rounded-full bg-danger px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap text-white">
                        {o.label === "person" ? "Someone else" : capitalise(DESK_NAME[o.label] ?? o.label)}
                      </span>
                    </div>
                  ) : null,
                )}
                {(scene.people.length > 0 || deskNames.length > 0) && (
                  <div className="absolute inset-x-0 top-3 flex flex-col items-center gap-1.5 px-3">
                    {scene.people.length > 0 && (
                      <p role="alert" className="animate-pop flex max-w-full items-center gap-1.5 rounded-full bg-danger px-3 py-1.5 text-[13px] font-semibold text-white shadow-[var(--shadow-md)]">
                        <WarningIcon size={15} />
                        Someone else is in view · only you may be in the room
                      </p>
                    )}
                    {deskNames.length > 0 && (
                      <p role="alert" className="animate-pop flex max-w-full items-center gap-1.5 rounded-full bg-danger px-3 py-1.5 text-[13px] font-semibold text-white shadow-[var(--shadow-md)]">
                        <WarningIcon size={15} />
                        {capitalise(joinAnd(deskNames))} in view · put {deskNames.length > 1 ? "them" : "it"} away
                      </p>
                    )}
                  </div>
                )}

                {scanned && (
                  <span className="animate-pop absolute top-[19%] left-1/2 flex size-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-ok-vivid text-white shadow-[var(--shadow-md)]">
                    <CheckIcon size={20} strokeWidth={2.8} />
                  </span>
                )}

                <p
                  className="absolute inset-x-0 bottom-3 mx-auto flex w-fit max-w-[92%] items-center gap-2 rounded-full bg-black/60 px-3.5 py-1.5 text-center text-[13px] font-medium tracking-[0.005em] text-white backdrop-blur-md"
                  aria-live="polite"
                >
                  {overlay.tone !== "plain" && (
                    <span aria-hidden className={cx("size-2 shrink-0 rounded-full", overlay.tone === "ok" ? "bg-ok-vivid" : "bg-warn-vivid")} />
                  )}
                  {overlay.text}
                </p>
              </CameraPreview>

              {/* Face scan: right under the picture it's about. */}
              <div className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span
                    className={cx(
                      "flex size-10 shrink-0 items-center justify-center rounded-full transition-colors duration-300",
                      scanned ? "bg-ok-soft text-ok" : calibration.state === "fail" ? "bg-danger-soft text-danger" : "bg-accent-soft text-accent",
                    )}
                  >
                    {scanned ? <CheckIcon size={20} strokeWidth={2.4} /> : <FaceScanIcon size={22} />}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold tracking-[-0.012em]">
                      {scanned ? "Face scan done" : scanning ? "Scanning your face" : calibration.state === "fail" ? "The scan didn't finish" : "Scan your face"}
                    </p>
                    {scanned ? (
                      <p className="mt-0.5 text-[13px] leading-snug text-muted text-pretty">
                        Your normal sitting position is saved. Try to stay roughly like this during the exam.
                      </p>
                    ) : scanning ? (
                      <p className="mt-0.5 text-[13px] leading-snug text-muted text-pretty">{calibration.message}</p>
                    ) : calibration.state === "fail" ? (
                      <p className="mt-0.5 text-[13px] leading-snug text-danger text-pretty">{calibration.message}</p>
                    ) : (
                      <>
                        <p className="mt-0.5 text-[13px] leading-snug text-foreground text-pretty">
                          Sit as you will for the exam, fit your face inside the oval and look at the middle of the screen.
                        </p>
                        <p className="mt-1 text-[12px] leading-snug text-muted text-pretty">
                          Takes a few seconds. It saves how you normally sit, so small natural movements aren&apos;t flagged as looking away.
                        </p>
                      </>
                    )}
                  </div>
                </div>
                {scanned ? (
                  <Button variant="secondary" className="w-full sm:w-auto" onClick={() => void runCalibration()} disabled={!canCalibrate}>
                    Scan again
                  </Button>
                ) : (
                  <Button className="w-full disabled:opacity-100 sm:w-auto" onClick={() => void runCalibration()} disabled={!canCalibrate}>
                    {scanning ? (
                      <>
                        <Spinner /> <span className="tabular-nums">Scanning {pct}%</span>
                      </>
                    ) : !landmarker ? (
                      <>
                        <Spinner /> Getting ready…
                      </>
                    ) : (
                      <>
                        <FaceScanIcon size={18} /> {calibration.state === "fail" ? "Try again" : "Start face scan"}
                      </>
                    )}
                  </Button>
                )}
              </div>

              <div className="space-y-4 border-t border-line px-5 py-4">
                <div className="flex items-center gap-3">
                  <span
                    className={cx(
                      "flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-300",
                      heard ? "bg-ok-soft text-ok" : "bg-surface-2 text-muted",
                    )}
                  >
                    <MicIcon size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{heard ? "We can hear you" : "Say a few words to test your microphone"}</p>
                    <div
                      className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3"
                      role="meter"
                      aria-label="Microphone level"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(level * 100)}
                    >
                      <div className="h-full rounded-full bg-ok-vivid transition-[width] duration-100" style={{ width: `${Math.round(level * 100)}%` }} />
                    </div>
                  </div>
                </div>
                {devices && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block min-w-0">
                      <span className="mb-1 block text-[12px] font-medium text-muted">Camera</span>
                      <Select
                        value={acquired.media.camera.getSettings().deviceId ?? ""}
                        onChange={(e) => void enableMedia(e.target.value, acquired.media.microphone?.getSettings().deviceId)}
                        disabled={mediaBusy || scanning}
                      >
                        {devices.cameras.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.label}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <label className="block min-w-0">
                      <span className="mb-1 block text-[12px] font-medium text-muted">Microphone</span>
                      <Select
                        value={acquired.media.microphone?.getSettings().deviceId ?? ""}
                        onChange={(e) => void enableMedia(acquired.media.camera.getSettings().deviceId, e.target.value)}
                        disabled={mediaBusy || scanning}
                      >
                        {devices.microphones.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.label}
                          </option>
                        ))}
                      </Select>
                    </label>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex aspect-[4/3] flex-col items-center justify-center gap-4 rounded-[22px] bg-surface p-6 text-center shadow-[var(--shadow-sm)] ring-1 ring-line">
              <span className="flex size-14 items-center justify-center rounded-full bg-accent-soft text-accent">
                <CameraIcon size={26} />
              </span>
              <div>
                <p className="text-[17px] font-semibold tracking-[-0.015em]">Turn on your camera and microphone</p>
                <p className="mx-auto mt-1 max-w-xs text-[14px] text-muted text-pretty">
                  Your browser will ask for permission. Choose your built-in or USB webcam, not a virtual camera.
                </p>
              </div>
              <Button onClick={() => void enableMedia()} disabled={mediaBusy}>
                {mediaBusy && <Spinner />} {mediaError ? "Try again" : "Allow camera and microphone"}
              </Button>
              {mediaError && <Notice className="max-w-sm text-left">{mediaError}</Notice>}
              <ol className="mt-3 grid w-full max-w-sm grid-cols-3 gap-2 border-t border-line pt-5 text-[12px] text-muted" aria-label="What happens next">
                {["Turn on camera", "Clear the room and desk", "Scan your face"].map((s, i) => (
                  <li key={s} className="flex flex-col items-center gap-1.5">
                    <span className="flex size-6 items-center justify-center rounded-full bg-surface-3 text-[12px] font-semibold text-foreground tabular-nums">
                      {i + 1}
                    </span>
                    {s}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>

        <section className="animate-enter space-y-4" style={{ animationDelay: "60ms" }} aria-label="Setup checks">
          <div className="overflow-hidden rounded-[20px] bg-surface shadow-[var(--shadow-sm)] ring-1 ring-line">
            <div className="px-5 pt-4 pb-4">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-eyebrow text-muted">{ready ? "All checks passed" : next?.state === "running" ? "Please wait" : "Next step"}</p>
                <button type="button" className="focus-ring rounded text-[13px] text-accent hover:underline" onClick={() => setEnv(environmentChecks())}>
                  Check again
                </button>
              </div>
              <h2 className={cx("mt-1 text-headline text-pretty", ready && "text-ok")} aria-live="polite">
                {ready ? "You're ready to start" : (next?.todo ?? next?.label)}
              </h2>
              <div className="mt-3 flex items-center gap-3">
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-3">
                  <div
                    className={cx("h-full rounded-full transition-[width] duration-300 ease-[var(--ease-out)]", failed ? "bg-danger" : ready ? "bg-ok" : "bg-accent")}
                    style={{ width: `${(passed / checks.length) * 100}%` }}
                  />
                </div>
                <span className="text-[12px] text-muted tabular-nums">
                  {passed} of {checks.length}
                </span>
              </div>
            </div>
            <ul className="divide-y divide-line border-t border-line">
              {groups.map((g) => {
                const open = openGroups[g.id] ?? groupSummary(g.checks).state !== "pass";
                return (
                  <CheckGroup
                    key={g.id}
                    title={g.title}
                    checks={g.checks}
                    open={open}
                    onToggle={() => setOpenGroups((o) => ({ ...o, [g.id]: !open }))}
                  />
                );
              })}
            </ul>
          </div>

          <div className="rounded-[20px] bg-surface p-5 shadow-[var(--shadow-sm)] ring-1 ring-line">
            <div className="flex gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
                <ExpandIcon size={16} />
              </span>
              <p className="text-[14px] leading-relaxed text-pretty">
                The exam locks your browser in full screen and the timer starts.{" "}
                <strong className="font-semibold">Leaving full screen submits it immediately</strong>
                {exam.strictFocus
                  ? `, and so does switching to another tab or app, or leaving the exam window for more than ${TIMING.focusLossSubmitMs / 1000} seconds.`
                  : "."}{" "}
                Right-click, copy and paste, screenshots and shortcuts are blocked and flagged.
              </p>
            </div>
            <Button size="lg" className="mt-4 w-full" onClick={() => void start()} disabled={!ready || starting}>
              {starting ? <Spinner /> : <ExpandIcon size={18} />} {starting ? "Opening exam…" : "Start exam"}
            </Button>
            {!ready && !starting && (
              <p className="mt-2.5 text-center text-[12px] text-muted text-pretty">Still to do: {remaining.map((c) => c.label).join(", ")}</p>
            )}
            {startError && <Notice className="mt-3">{startError}</Notice>}
          </div>
        </section>
      </div>
    </main>
  );
}
