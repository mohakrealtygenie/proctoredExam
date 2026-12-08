"use client";

import type { FaceLandmarker, ObjectDetector } from "@mediapipe/tasks-vision";
import { useEffect, useRef, useState } from "react";

import { AudioMonitor } from "@/lib/proctor/client/audio-monitor";
import type { StudentExam } from "@/lib/exam-types";
import { isFullscreen, releaseKeyboardLock, requestFullscreen } from "@/lib/proctor/client/environment-monitor";
import {
  acquireMedia,
  createAnalysisVideo,
  describeMediaError,
  hasMultipleDisplays,
  listDevices,
  stopMedia,
  waitForVideo,
  type AcquiredMedia,
  type DeviceLists,
} from "@/lib/proctor/client/media";
import { detectObjects, headsetDevices, loadObjectDetector } from "@/lib/proctor/client/gadget-monitor";
import { insideSeb, sebProof } from "@/lib/proctor/client/seb";
import { calibrate, loadFaceLandmarker, type Baseline } from "@/lib/proctor/client/vision";

import { CameraIcon, CheckIcon, ChevronLeft, ExpandIcon, MicIcon } from "../icons";
import { api, errorMessage } from "../api";
import { Button, Notice, Select, Spinner, cx, type Tone } from "../ui";
import { CameraPreview } from "./camera-preview";
import { SebSteps } from "./seb-steps";
import { ExamSteps } from "./steps";
import type { ReadyMedia } from "./exam-app";

type CheckState = "pending" | "running" | "pass" | "warn" | "fail";

interface Check {
  label: string;
  state: CheckState;
  detail: string;
}

interface Acquired {
  media: AcquiredMedia;
  video: HTMLVideoElement;
  audio: AudioMonitor;
}

function release(a: Acquired | null): void {
  if (!a) return;
  a.audio.stop();
  stopMedia(a.media);
  a.video.remove();
}

function environmentChecks(): Check[] {
  const browserOk =
    window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof WebAssembly === "object" &&
    !!crypto?.subtle &&
    (document.fullscreenEnabled || "webkitFullscreenEnabled" in document || insideSeb());
  const displays = hasMultipleDisplays();
  // Safe Exam Browser's page can't list displays, but SEB itself refuses to run with more than
  // one display or with mirroring (allowedDisplaysMaxNumber 1), so a single display is guaranteed.
  const sebEnforcesDisplays = displays === null && insideSeb();
  return [
    {
      label: "Browser",
      state: browserOk ? "pass" : "fail",
      detail: browserOk ? "Secure connection, camera and WebAssembly available." : "This browser can't run the exam. Use the latest Safe Exam Browser.",
    },
    {
      label: "Automation",
      state: navigator.webdriver ? "fail" : "pass",
      detail: navigator.webdriver ? "This browser is being controlled by automation software." : "No automation detected.",
    },
    {
      label: "Displays",
      state: displays === true ? "fail" : displays === null && !sebEnforcesDisplays ? "warn" : "pass",
      detail:
        displays === true
          ? "More than one display is connected. Disconnect extra monitors, then re-check."
          : sebEnforcesDisplays
            ? "Single display. Safe Exam Browser blocks extra monitors and mirroring."
            : displays === null
            ? "This browser does not report connected displays; extra monitors will still be flagged if detected."
            : "Single display.",
    },
  ];
}

async function verifySeb(): Promise<{ state: CheckState; detail: string }> {
  try {
    const proof = await sebProof();
    const r = await api<{ required: boolean; ok: boolean; message: string | null }>("/api/proctor/seb", { method: "POST", json: { seb: proof } });
    if (r.ok) return { state: "pass", detail: "Running in Safe Exam Browser with the exam settings." };
    if (!r.required) return { state: "warn", detail: "Not required on this server (development mode)." };
    return { state: "fail", detail: r.message ?? "Open this exam in Safe Exam Browser." };
  } catch (e) {
    return { state: "fail", detail: errorMessage(e) };
  }
}

const STATE_TONE: Record<CheckState, Tone> = { pending: "neutral", running: "accent", pass: "ok", warn: "warn", fail: "danger" };

function StateIcon({ state }: { state: CheckState }) {
  if (state === "running") return <Spinner className="size-[18px] text-accent" />;
  const tone = STATE_TONE[state];
  return (
    <span
      className={cx(
        "flex size-[22px] items-center justify-center rounded-full",
        tone === "ok" && "bg-ok text-white",
        tone === "warn" && "bg-warn text-white",
        tone === "danger" && "bg-danger text-white",
        tone === "neutral" && "border-2 border-surface-3",
      )}
    >
      {state === "pass" && <CheckIcon size={14} strokeWidth={2.6} />}
      {(state === "warn" || state === "fail") && <span className="text-[13px] leading-none font-bold">!</span>}
    </span>
  );
}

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
  const [seb, setSeb] = useState<{ state: CheckState; detail: string }>({ state: "running", detail: "Checking for Safe Exam Browser…" });
  const [headsets, setHeadsets] = useState<string[] | null>(null);
  const [desk, setDesk] = useState<{ clearSince: number | null; seen: string[] }>({ clearSince: null, seen: [] });
  const [now, setNow] = useState(() => Date.now());
  const [acquired, setAcquired] = useState<Acquired | null>(null);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [devices, setDevices] = useState<DeviceLists | null>(null);
  const [level, setLevel] = useState(0);
  const [calibration, setCalibration] = useState<{ state: CheckState; progress: number; message: string; baseline: Baseline | null }>({
    state: "pending",
    progress: 0,
    message: "Enable your camera first.",
    baseline: null,
  });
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
    void verifySeb().then((result) => !cancelled && setSeb(result));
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
    const id = window.setInterval(() => setLevel(acquired.audio.level), 100);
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

  // Desk scan: no phone, second screen or notes in view.
  useEffect(() => {
    if (!acquired || !objectDetector) return;
    const id = window.setInterval(() => {
      let seen: string[] = [];
      try {
        seen = [...new Set(detectObjects(objectDetector, acquired.video).map((o) => o.label))];
      } catch {
        seen = [];
      }
      const at = Date.now();
      setNow(at);
      setDesk((d) => (seen.length > 0 ? { clearSince: null, seen } : { clearSince: d.clearSince ?? at, seen: [] }));
    }, 800);
    return () => window.clearInterval(id);
  }, [acquired, objectDetector]);

  async function enableMedia(cameraId?: string, microphoneId?: string) {
    setMediaBusy(true);
    setMediaError(null);
    release(acquiredRef.current);
    acquiredRef.current = null;
    setAcquired(null);
    setCalibration({ state: "pending", progress: 0, message: "Starting camera…", baseline: null });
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
      setCalibration({ state: "pending", progress: 0, message: "Look at the centre of the screen, then calibrate.", baseline: null });
    } catch (e) {
      release(acquiredRef.current);
      acquiredRef.current = null;
      setMediaError(describeMediaError(e));
      setCalibration({ state: "pending", progress: 0, message: "Enable your camera first.", baseline: null });
    } finally {
      setMediaBusy(false);
    }
  }

  async function runCalibration() {
    const a = acquiredRef.current;
    if (!a || !landmarker) return;
    setCalibration({ state: "running", progress: 0, message: "Hold still and look at the centre of the screen…", baseline: null });
    try {
      const baseline = await calibrate(landmarker, a.video, (p) =>
        setCalibration((c) => ({ ...c, progress: p.progress, message: p.message })),
      );
      setCalibration({ state: "pass", progress: 1, message: "Calibrated to your normal sitting position.", baseline });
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

  const virtual = acquired?.media.virtualCamera ?? null;
  const cameraCheck: Check = acquired
    ? virtual
      ? { label: "Camera", state: "fail", detail: `${virtual} detected. Select your physical webcam.` }
      : { label: "Camera", state: "pass", detail: acquired.media.camera.label || "Camera connected." }
    : mediaError
      ? { label: "Camera", state: "fail", detail: mediaError }
      : { label: "Camera", state: mediaBusy ? "running" : "pending", detail: "Camera access is required." };
  const micCheck: Check = acquired
    ? acquired.media.microphone
      ? { label: "Microphone", state: "pass", detail: acquired.media.microphone.label || "Microphone connected." }
      : { label: "Microphone", state: "fail", detail: "No microphone track. Connect a microphone." }
    : { label: "Microphone", state: mediaBusy ? "running" : "pending", detail: "Microphone access is required." };
  const modelError2 = modelError ?? objectError;
  const modelCheck: Check =
    landmarker && objectDetector
      ? { label: "Proctoring models", state: "pass", detail: "Face and device detection loaded on this device." }
      : modelError2
        ? { label: "Proctoring models", state: "fail", detail: modelError2 }
        : { label: "Proctoring models", state: "running", detail: "Loading face and device detection…" };
  const sebCheck: Check = { label: "Safe Exam Browser", state: seb.state, detail: seb.detail };
  const headsetCheck: Check = !acquired
    ? { label: "Headphones and earbuds", state: "pending", detail: "Checked once your camera and microphone are on." }
    : headsets === null
      ? { label: "Headphones and earbuds", state: "running", detail: "Checking connected audio devices…" }
      : headsets.length > 0
        ? { label: "Headphones and earbuds", state: "fail", detail: `Disconnect ${headsets.join(", ")}. Use your computer's built-in microphone and speakers.` }
        : { label: "Headphones and earbuds", state: "pass", detail: "None connected." };
  const deskClear = desk.clearSince !== null && now - desk.clearSince >= 2_000;
  const deskLabel: Record<string, string> = { "cell phone": "a phone", laptop: "another screen", tv: "another screen", book: "a book or notes" };
  const deskCheck: Check = !acquired || !objectDetector
    ? { label: "Desk check", state: "pending", detail: "Checked once your camera is on." }
    : desk.seen.length > 0
      ? { label: "Desk check", state: "fail", detail: `The camera can see ${[...new Set(desk.seen.map((l) => deskLabel[l] ?? l))].join(" and ")}. Put it away, out of reach.` }
      : deskClear
        ? { label: "Desk check", state: "pass", detail: "No phone, other screen or notes in view." }
        : { label: "Desk check", state: "running", detail: "Looking for phones, other screens and notes…" };
  const calibrationCheck: Check = { label: "Calibration", state: calibration.state, detail: calibration.message };

  const checks = [sebCheck, ...env, cameraCheck, micCheck, headsetCheck, modelCheck, deskCheck, calibrationCheck];
  const ready = checks.every((c) => c.state === "pass" || c.state === "warn");

  const passed = checks.filter((c) => c.state === "pass" || c.state === "warn").length;
  const failed = checks.some((c) => c.state === "fail");
  const canCalibrate = !!acquired && !!landmarker && !virtual && calibration.state !== "running";
  const showSebHelp = seb.state === "fail" && !insideSeb();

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

      {showSebHelp ? (
        <SebSteps className="animate-enter mt-7 max-w-2xl" />
      ) : (
      <div className="mt-7 grid items-start gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-8">
        <section className="animate-enter space-y-3">
          {acquired ? (
            <div className="overflow-hidden rounded-[20px] bg-surface shadow-[var(--shadow-md)] ring-1 ring-line">
              <CameraPreview stream={acquired.media.stream} className="">
                <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div
                    className={cx(
                      "h-[62%] w-[38%] rounded-[50%] border-2 transition-colors duration-200",
                      calibration.state === "pass" ? "border-[#34c759]" : calibration.state === "running" ? "border-white" : "border-dashed border-white/60",
                    )}
                  />
                </div>
                <p
                  className="absolute inset-x-0 bottom-3 mx-auto w-fit max-w-[90%] rounded-full bg-black/55 px-3 py-1.5 text-center text-[12px] font-medium text-white backdrop-blur"
                  aria-live="polite"
                >
                  {calibration.state === "pass" ? "Calibrated" : calibration.message}
                </p>
                {calibration.state === "running" && (
                  <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
                    <div className="h-full bg-white transition-[width] duration-150" style={{ width: `${Math.round(calibration.progress * 100)}%` }} />
                  </div>
                )}
              </CameraPreview>
              <div className="space-y-4 px-4 py-4 sm:px-5">
                <div className="flex items-center gap-3">
                  <MicIcon size={17} className="shrink-0 text-muted" />
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
                    <div className="h-full rounded-full bg-[#34c759] transition-[width] duration-100" style={{ width: `${Math.round(level * 100)}%` }} />
                  </div>
                  <span className="w-20 text-right text-[12px] text-muted">Say something</span>
                </div>
                {devices && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block min-w-0">
                      <span className="mb-1 block text-[12px] font-medium text-muted">Camera</span>
                      <Select
                        value={acquired.media.camera.getSettings().deviceId ?? ""}
                        onChange={(e) => void enableMedia(e.target.value, acquired.media.microphone?.getSettings().deviceId)}
                        disabled={mediaBusy || calibration.state === "running"}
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
                        disabled={mediaBusy || calibration.state === "running"}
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
            <div className="flex aspect-[4/3] flex-col items-center justify-center gap-4 rounded-[20px] bg-surface p-6 text-center shadow-[var(--shadow-sm)] ring-1 ring-line">
              <span className="flex size-14 items-center justify-center rounded-full bg-surface-2 text-muted">
                <CameraIcon size={26} />
              </span>
              <div>
                <p className="text-[17px] font-semibold tracking-[-0.015em]">Turn on your camera and microphone</p>
                <p className="mx-auto mt-1 max-w-xs text-[14px] text-muted text-pretty">
                  Your browser will ask for permission. Choose your built-in or USB webcam, not a virtual camera.
                </p>
              </div>
              <Button onClick={() => void enableMedia()} disabled={mediaBusy}>
                {mediaBusy && <Spinner />} Allow camera and microphone
              </Button>
            </div>
          )}
        </section>

        <section className="animate-enter space-y-4" style={{ animationDelay: "60ms" }}>
          <div className="overflow-hidden rounded-[20px] bg-surface shadow-[var(--shadow-sm)] ring-1 ring-line">
            <div className="px-5 pt-4 pb-3">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-[15px] font-semibold">
                  {passed} of {checks.length} ready
                </h2>
                <button type="button" className="focus-ring rounded text-[13px] text-accent hover:underline" onClick={() => {
                    setEnv(environmentChecks());
                    void verifySeb().then(setSeb);
                  }}>
                  Check again
                </button>
              </div>
              <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-surface-3">
                <div
                  className={cx("h-full rounded-full transition-[width] duration-300 ease-[var(--ease-out)]", failed ? "bg-danger" : passed === checks.length ? "bg-ok" : "bg-accent")}
                  style={{ width: `${(passed / checks.length) * 100}%` }}
                />
              </div>
            </div>
            <ul className="divide-y divide-line border-t border-line">
              {checks.map((c) => {
                const isCalibration = c === calibrationCheck;
                return (
                  <li key={c.label} className="flex items-start gap-3 px-5 py-3">
                    <span className="mt-px">
                      <StateIcon state={c.state} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] font-medium">{c.label}</p>
                      <p className={cx("mt-0.5 text-[13px] text-pretty break-words", c.state === "fail" ? "text-danger" : "text-muted")}>{c.detail}</p>
                    </div>
                    {isCalibration && (
                      <Button
                        size="sm"
                        variant={calibration.state === "pass" ? "secondary" : "primary"}
                        className="shrink-0"
                        onClick={() => void runCalibration()}
                        disabled={!canCalibrate}
                      >
                        {calibration.state === "running" && <Spinner />}
                        {calibration.state === "pass" ? "Redo" : calibration.state === "fail" ? "Try again" : "Calibrate"}
                      </Button>
                    )}
                  </li>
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
                The exam opens in full screen and the timer starts.{" "}
                <strong className="font-semibold">Leaving full screen submits it immediately</strong>
                {exam.strictFocus ? ", and so does switching to another tab or app." : "."}
              </p>
            </div>
            <Button size="lg" className="mt-4 w-full" onClick={() => void start()} disabled={!ready || starting}>
              {starting ? <Spinner /> : <ExpandIcon size={18} />} {starting ? "Opening exam…" : "Start exam"}
            </Button>
            {!ready && !starting && <p className="mt-2.5 text-center text-[12px] text-muted">Finish every check above to start.</p>}
            {startError && <Notice className="mt-3">{startError}</Notice>}
          </div>
        </section>
      </div>
      )}
    </main>
  );
}
