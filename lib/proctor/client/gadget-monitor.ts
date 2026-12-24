import type { ObjectDetector } from "@mediapipe/tasks-vision";

import type { EventType } from "../catalog";
import type { Emit } from "./face-monitor";
import { otherPeople } from "./heuristics";
import { Sustained } from "./sustained";

export { otherPeople };

/**
 * Looks for gadgets during the exam:
 *  - phones, tablets/laptops/monitors and books or notes in the camera image,
 *    using MediaPipe's object detector (COCO classes) on this device,
 *  - other people in the room: the face model only finds faces near the
 *    camera, but the object detector's "person" class sees whole bodies at
 *    any distance and angle, so someone sitting behind the candidate counts, and
 *  - headphones, earbuds and headsets from the connected audio devices.
 *
 * Small in-ear earbuds can't be seen reliably by a camera model, so audio
 * devices are checked by name instead: Bluetooth and USB headsets announce
 * themselves (e.g. "AirPods Pro", "realme Buds T200 Lite (Bluetooth)").
 */

export const OBJECT_MODEL_PATH = "/models/object_detector.tflite";

let detectorPromise: Promise<ObjectDetector> | null = null;

export function loadObjectDetector(): Promise<ObjectDetector> {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const head = await fetch(OBJECT_MODEL_PATH, { method: "HEAD", cache: "no-store" }).catch(() => null);
      if (!head?.ok) throw new Error("The device-detection model is missing on the server. Contact your administrator.");
      const { ObjectDetector, FilesetResolver } = await import("@mediapipe/tasks-vision");
      const fileset = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
      // CPU only. The model is int8-quantised (built for CPU/XNNPACK): on the GPU delegate it
      // loads without error but returns no detections at all, so phones were never seen.
      // On the CPU it takes ~120 ms a frame, run every 0.75 s.
      return ObjectDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: OBJECT_MODEL_PATH, delegate: "CPU" },
        runningMode: "VIDEO",
        scoreThreshold: 0.3,
        maxResults: 12,
        categoryAllowlist: [...PHONE, ...SCREEN, ...NOTES, ...PEOPLE],
      });
    })();
    detectorPromise.catch(() => {
      detectorPromise = null;
    });
  }
  return detectorPromise;
}

const PHONE = ["cell phone", "remote"];
const SCREEN = ["laptop", "tv"];
const NOTES = ["book"];
const PEOPLE = ["person"];

/** Minimum confidence per class; "remote" is mostly a phone held at an angle, so it needs more. */
// People at the edge of the frame or half hidden (someone sitting behind the candidate) score
// 0.35–0.5, against 0.85+ for the candidate; tiny boxes are dropped in otherPeople instead.
const MIN_SCORE: Record<string, number> = { "cell phone": 0.35, remote: 0.5, laptop: 0.5, tv: 0.5, book: 0.45, person: 0.35 };

export interface SeenObject {
  label: string;
  score: number;
  /** Where it is in the camera frame, normalised 0..1 (unmirrored). */
  box?: { x: number; y: number; width: number; height: number };
}

let lastTimestamp = 0;

/** Objects of interest in the current frame. */
export function detectObjects(detector: ObjectDetector, video: HTMLVideoElement): SeenObject[] {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return [];
  let ts = performance.now();
  if (ts <= lastTimestamp) ts = lastTimestamp + 1;
  lastTimestamp = ts;
  const result = detector.detectForVideo(video, ts);
  const seen: SeenObject[] = [];
  for (const d of result.detections) {
    const top = d.categories[0];
    if (!top) continue;
    const label = top.categoryName;
    if (top.score < (MIN_SCORE[label] ?? 0.5)) continue;
    const b = d.boundingBox;
    seen.push({
      label: label === "remote" ? "cell phone" : label,
      score: top.score,
      box: b
        ? { x: b.originX / video.videoWidth, y: b.originY / video.videoHeight, width: b.width / video.videoWidth, height: b.height / video.videoHeight }
        : undefined,
    });
  }
  return seen;
}

// ── Audio devices ───────────────────────────────────────────────────────────

const HEADSET_PATTERN =
  /air ?pods|ear ?pods|ear ?buds?|\bbuds\b|headphone|headset|earphone|hands-?free|bluetooth|\bbose\b|beats|jabra|plantronics|poly |sennheiser|jbl (tune|live|wave|endurance|vibe)|sony w[fh]-|galaxy buds|nothing ear|boat |boult|noise ?buds|skullcandy|soundcore|marshall/i;

/** Names of connected audio devices that look like headphones, earbuds or headsets. */
export async function headsetDevices(): Promise<string[]> {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
  const names = new Set<string>();
  for (const d of devices) {
    if (d.kind !== "audioinput" && d.kind !== "audiooutput") continue;
    const label = d.label.replace(/^(Default|Communications) - /i, "").trim();
    if (label && HEADSET_PATTERN.test(label)) names.add(label.slice(0, 80));
  }
  return [...names];
}

// ── Monitor ─────────────────────────────────────────────────────────────────

type Detail = Record<string, unknown>;

export class GadgetMonitor {
  private timer: number | null = null;
  private deviceTimer: number | null = null;
  private running = false;
  private readonly phone: Sustained<Detail>;
  private readonly screen: Sustained<Detail>;
  private readonly notes: Sustained<Detail>;
  private readonly people: Sustained<Detail>;
  private readonly headset: Sustained<Detail>;
  private lastError = 0;

  constructor(
    private readonly detector: ObjectDetector,
    private readonly video: HTMLVideoElement,
    private readonly emit: Emit,
  ) {
    const track = (type: EventType, minMs: number, clearMs: number) =>
      new Sustained<Detail>(
        minMs,
        {
          start: (since, detail) => this.emit(type, { ...detail }, { phase: "start", at: Date.now() - (performance.now() - since) }),
          end: (durationMs, detail) => this.emit(type, { ...detail }, { phase: "end", durationMs }),
        },
        clearMs,
        2_500,
      );
    // A phone needs two consecutive sightings (~1.5 s); flicker between frames is tolerated.
    this.phone = track("PHONE_DETECTED", 1_200, 3_000);
    this.screen = track("SCREEN_DEVICE_DETECTED", 2_500, 3_000);
    this.notes = track("NOTES_DETECTED", 3_000, 3_000);
    // Someone has to stay in view ~2 s, so a person walking past the doorway isn't flagged.
    this.people = track("PERSON_IN_BACKGROUND", 2_000, 3_000);
    this.headset = track("HEADSET_CONNECTED", 0, 0);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule(500);
    void this.checkDevices();
    this.deviceTimer = window.setInterval(() => void this.checkDevices(), 5_000);
    navigator.mediaDevices.addEventListener("devicechange", this.onDeviceChange);
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) window.clearTimeout(this.timer);
    if (this.deviceTimer !== null) window.clearInterval(this.deviceTimer);
    navigator.mediaDevices.removeEventListener("devicechange", this.onDeviceChange);
    const now = performance.now();
    this.phone.flush(now);
    this.screen.flush(now);
    this.notes.flush(now);
    this.people.flush(now);
    this.headset.flush(now);
  }

  private readonly onDeviceChange = () => void this.checkDevices();

  private schedule(ms: number): void {
    if (!this.running) return;
    this.timer = window.setTimeout(() => this.tick(), ms);
  }

  private tick(): void {
    if (!this.running) return;
    const now = performance.now();
    try {
      const seen = detectObjects(this.detector, this.video);
      const best = (labels: string[]) => {
        const hits = seen.filter((o) => labels.includes(o.label));
        if (hits.length === 0) return null;
        return { objects: hits.map((h) => h.label), confidence: Math.round(Math.max(...hits.map((h) => h.score)) * 100) / 100 };
      };
      const phone = best(["cell phone"]);
      const screen = best(SCREEN);
      const notes = best(NOTES);
      this.phone.update(!!phone, now, phone ?? undefined);
      this.screen.update(!!screen, now, screen ?? undefined);
      this.notes.update(!!notes, now, notes ?? undefined);
      const others = otherPeople(seen);
      this.people.update(
        others.length > 0,
        now,
        others.length > 0
          ? { people: others.length + 1, confidence: Math.round(Math.max(...others.map((o) => o.score)) * 100) / 100 }
          : undefined,
      );
    } catch (error) {
      if (Date.now() - this.lastError > 30_000) {
        this.lastError = Date.now();
        this.emit("DETECTOR_ERROR", { detector: "objects", message: String(error instanceof Error ? error.message : error).slice(0, 200) });
      }
    }
    // Every ~0.75 s: frequent enough to catch a phone raised briefly, light enough to run beside the face model.
    this.schedule(750);
  }

  private async checkDevices(): Promise<void> {
    if (!this.running) return;
    const names = await headsetDevices();
    this.headset.update(names.length > 0, performance.now(), names.length > 0 ? { devices: names } : undefined);
  }
}
