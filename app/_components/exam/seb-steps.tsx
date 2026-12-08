"use client";

import { useSyncExternalStore } from "react";

import { SEB_DOWNLOAD_URL, insideSeb, sebLaunchUrl } from "@/lib/proctor/client/seb";

import { LockIcon } from "../icons";
import { buttonClasses, cx } from "../ui";

const noop = () => () => undefined;

/** Whether this page runs in Safe Exam Browser. False during server rendering. */
export function useInsideSeb(): boolean {
  return useSyncExternalStore(noop, insideSeb, () => false);
}

/** The link that opens Safe Exam Browser with this portal's settings. Empty during server rendering. */
export function useSebLaunchUrl(): string {
  return useSyncExternalStore(noop, sebLaunchUrl, () => "");
}

export const SEB_STEPS: { title: string; body: string }[] = [
  {
    title: "Install Safe Exam Browser",
    body: "Free, for Windows and macOS. Phones, tablets and Chromebooks can't be used. If it's already installed, skip this.",
  },
  {
    title: "Get your room and computer ready",
    body: "Quit other apps (messaging, music, screen sharing or recording). Disconnect earbuds, headphones and extra monitors. Keep your phone out of reach.",
  },
  {
    title: "Open the exam in Safe Exam Browser",
    body: "Click “Open in Safe Exam Browser”. If your browser asks, allow it to open the app. Safe Exam Browser fills your screen and locks your computer until you finish.",
  },
  {
    title: "Sign in and start",
    body: "Sign in with your learning portal email and password, open the exam, and follow the system check.",
  },
];

/** Explains Safe Exam Browser and offers the buttons to get into it. */
export function SebSteps({ className, compact }: { className?: string; compact?: boolean }) {
  const launch = useSebLaunchUrl();
  return (
    <div className={cx("rounded-[18px] bg-surface shadow-[var(--shadow-md)] ring-1 ring-line", className)}>
      <div className="flex gap-3.5 px-5 pt-5 sm:px-6">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#10225c] text-white">
          <LockIcon size={19} />
        </span>
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.015em]">Take this exam in Safe Exam Browser</h2>
          <p className="mt-0.5 text-[14px] text-muted text-pretty">
            Exams only open in Safe Exam Browser. It blocks other apps, tabs, screenshots and screen sharing while you work.
          </p>
        </div>
      </div>
      {!compact && (
        <ol className="mt-4 space-y-3.5 px-5 sm:px-6">
          {SEB_STEPS.map((step, i) => (
            <li key={step.title} className="flex gap-3">
              <span className="mt-px flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[12px] font-semibold text-muted tabular-nums">
                {i + 1}
              </span>
              <div className="min-w-0">
                <p className="text-[14px] font-medium">{step.title}</p>
                <p className="mt-0.5 text-[13px] leading-[1.5] text-muted text-pretty">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
      <div className="mt-5 flex flex-wrap gap-2.5 border-t border-line px-5 py-4 sm:px-6">
        <a href={launch || undefined} className={buttonClasses("primary", "md")}>
          Open in Safe Exam Browser
        </a>
        <a href={SEB_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className={buttonClasses("secondary", "md")}>
          Download Safe Exam Browser
        </a>
      </div>
    </div>
  );
}
