"use client";

import Link from "next/link";
import { formatDateTime } from "@/lib/format";

import type { StudentExam } from "@/lib/exam-types";
import type { EngineStatus } from "@/lib/proctor/client/engine";
import type { EndReason } from "@/lib/proctor/protocol";

import { CheckIcon, WarningIcon } from "../icons";
import { buttonClasses, cx } from "../ui";
import { useInsideSeb } from "./seb-steps";

const REASON_COPY: Partial<Record<EndReason, string>> = {
  fullscreen_exit: "Your exam was submitted automatically because you left full screen.",
  tab_hidden: "Your exam was submitted automatically because you switched away from the exam window.",
  page_left: "Your exam was submitted automatically because the exam page was closed or reloaded.",
  time_up: "Time ran out, so your exam was submitted automatically.",
  abandoned: "Your exam was submitted automatically after the connection was lost for too long.",
};

/** Shown after every ending. Never shows a score: results are for administrators. */
export function Finished({
  exam,
  status,
  reason,
  endedAt,
}: {
  exam: StudentExam;
  status: EngineStatus;
  reason: EndReason | null;
  endedAt: number;
}) {
  const terminated = status === "terminated";
  const lost = status === "lost";
  const note = terminated
    ? "Your administrator ended this exam session."
    : lost
      ? "This exam session could not be verified, so it was closed. Your answers up to this point were saved."
      : reason
        ? (REASON_COPY[reason] ?? null)
        : null;

  const warn = terminated || lost;
  const inSeb = useInsideSeb();

  return (
    <main className="flex flex-1 items-start justify-center px-4 pt-16 pb-20 sm:items-center sm:py-16">
      <div className="w-full max-w-[480px]">
        <div className="animate-enter text-center">
          <span
            className={cx(
              "animate-pop mx-auto flex size-16 items-center justify-center rounded-full",
              warn ? "bg-warn-soft text-warn" : "bg-ok text-white shadow-[0_6px_20px_rgba(26,127,55,0.25)]",
            )}
          >
            {warn ? <WarningIcon size={30} /> : <CheckIcon size={32} strokeWidth={2.6} />}
          </span>
          <h1 className="text-title mt-6 text-balance">{terminated ? "Your exam was ended" : "Exam submitted"}</h1>
          <p className="mx-auto mt-2 max-w-sm text-[15px] text-muted text-pretty">
            Your answers have been recorded. Your instructor will share results. You can close this page.
          </p>
        </div>

        <div className="animate-enter mt-8 overflow-hidden rounded-[18px] bg-surface shadow-[var(--shadow-sm)] ring-1 ring-line" style={{ animationDelay: "60ms" }}>
          <dl className="divide-y divide-line text-[14px]">
            <div className="flex items-baseline justify-between gap-4 px-5 py-3">
              <dt className="text-muted">Exam</dt>
              <dd className="min-w-0 truncate text-right font-medium">{exam.title}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 px-5 py-3">
              <dt className="text-muted">{terminated ? "Ended" : "Submitted"}</dt>
              <dd className="text-right font-medium tabular-nums">{formatDateTime(endedAt)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 px-5 py-3">
              <dt className="text-muted">Result</dt>
              <dd className="text-right">Shared by your instructor</dd>
            </div>
          </dl>
          {note && (
            <p className={cx("flex gap-2.5 border-t border-line px-5 py-3.5 text-[13px] text-pretty", warn ? "bg-warn-soft/60 text-warn" : "bg-surface-2/60 text-muted")}>
              <WarningIcon size={16} className="mt-px shrink-0" />
              {note}
            </p>
          )}
        </div>

        <div className="animate-enter mt-8 text-center" style={{ animationDelay: "120ms" }}>
          {inSeb ? (
            // Safe Exam Browser closes itself when it reaches its quit link.
            <a href="/seb/quit" className={buttonClasses("primary", "lg", "min-w-[200px]")}>
              Quit Safe Exam Browser
            </a>
          ) : (
            <Link href="/" className={buttonClasses("primary", "lg", "min-w-[200px]")}>
              Back to my exams
            </Link>
          )}
        </div>
      </div>
    </main>
  );
}
