"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { formatDateTime } from "@/lib/format";
import type { StudentExam } from "@/lib/exam-types";

import { CameraIcon, CheckIcon, ChevronLeft, ChevronRight, ClockIcon, ExpandIcon, FlagIcon, LockIcon, WarningIcon } from "../icons";
import { attemptsLeft, availabilityBadge } from "../student/student-home";
import { Button, Dot, Notice, cx } from "../ui";
import { SebSteps, useInsideSeb } from "./seb-steps";
import { ExamSteps } from "./steps";

function Rule({ icon, title, children, critical }: { icon: ReactNode; title: string; children: ReactNode; critical?: boolean }) {
  return (
    <li className="flex gap-3.5 px-5 py-3.5">
      <span aria-hidden className={cx("mt-[3px] shrink-0", critical ? "text-danger" : "text-subtle")}>
        {icon}
      </span>
      <div className="min-w-0">
        <p className={cx("text-[14px] font-semibold", critical && "text-danger")}>{title}</p>
        <p className="mt-0.5 text-[13px] leading-[1.5] text-muted text-pretty">{children}</p>
      </div>
    </li>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-[12px] text-muted">{label}</dt>
      <dd className="mt-0.5 text-[17px] font-semibold tracking-[-0.015em] tabular-nums">{value}</dd>
    </div>
  );
}

export function Intro({ exam, onContinue }: { exam: StudentExam; onContinue: () => void }) {
  const [consent, setConsent] = useState(false);
  const inSeb = useInsideSeb();
  const needsSeb = exam.requireSeb && !inSeb;
  const left = attemptsLeft(exam);
  const status = availabilityBadge(exam);
  const canStart = exam.availability === "available" || exam.availability === "in_progress";

  let blocked: { title: string; body: string } | null = null;
  if (exam.availability === "no_attempts") {
    blocked = { title: "You've submitted this exam", body: "All your attempts are used. Your instructor will share results. Ask them if you need another attempt." };
  } else if (exam.availability === "no_access") {
    blocked = { title: "You don't have access yet", body: "Your instructor needs to give you access before you can take this exam." };
  } else if (exam.availability === "upcoming") {
    blocked = { title: "Not open yet", body: exam.opensAt ? `This exam opens ${formatDateTime(exam.opensAt)}. Come back then.` : "This exam hasn't opened yet." };
  } else if (exam.availability === "closed") {
    blocked = { title: "This exam is closed", body: "It can no longer be taken. Contact your instructor if you think this is a mistake." };
  }

  const rules: { icon: ReactNode; title: string; body: string; critical?: boolean }[] = [
    ...(exam.requireSeb
      ? [
          {
            icon: <LockIcon size={17} />,
            title: "Safe Exam Browser only",
            body: "The exam runs in Safe Exam Browser, which locks your computer: no other apps, tabs, screenshots or screen sharing.",
            critical: true,
          },
        ]
      : []),
    {
      icon: <ExpandIcon size={17} />,
      title: "Stay in full screen",
      body: "Leaving full screen submits your exam straight away and uses this attempt.",
      critical: true,
    },
    ...(exam.strictFocus
      ? [
          {
            icon: <WarningIcon size={17} />,
            title: "Don't switch windows",
            body: "Switching tabs or apps, reloading, or locking your screen also submits it.",
            critical: true,
          },
        ]
      : []),
    {
      icon: <CameraIcon size={17} />,
      title: "Camera and microphone stay on",
      body: "Keep your face in view and work alone. Nothing is recorded.",
    },
    {
      icon: <CameraIcon size={17} />,
      title: "No phones, earbuds or notes",
      body: "The camera checks for phones, other screens, books and notes. Connected earbuds or headphones are flagged.",
      critical: true,
    },
    { icon: <ClockIcon size={17} />, title: `${exam.durationMinutes} minutes, timed`, body: "Starts when the exam opens. At zero, your answers are submitted." },
    { icon: <CheckIcon size={17} />, title: "Answers save as you go", body: "Change them any time before you submit. Blank answers score zero." },
    { icon: <FlagIcon size={17} />, title: "Results come later", body: "No score at the end. Your instructor releases results." },
  ];

  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-6 pb-20 sm:px-6 sm:pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/" className="focus-ring -ml-1 inline-flex items-center gap-0.5 rounded-full py-1 pr-2 pl-1 text-[14px] text-accent hover:bg-accent-soft">
          <ChevronLeft size={16} /> All exams
        </Link>
        {canStart && <ExamSteps current={1} />}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:grid-rows-[auto_1fr] lg:gap-x-12 lg:gap-y-8">
        {/* Summary: top left */}
        <section className="animate-enter lg:col-start-1 lg:row-start-1">
          <p className={cx("flex items-center gap-2 text-[13px] font-medium", status.tone === "accent" ? "text-accent" : status.tone === "warn" ? "text-warn" : "text-muted")}>
            <Dot tone={status.tone} /> {status.label}
          </p>
          <h1 className="text-display mt-3 text-balance">{exam.title}</h1>
          {exam.subtitle && <p className="mt-2 text-[17px] text-muted text-pretty">{exam.subtitle}</p>}

          <dl className="mt-6 flex flex-wrap gap-x-8 gap-y-3">
            <Fact label="Duration" value={`${exam.durationMinutes} min`} />
            <Fact label="Questions" value={exam.questionCount} />
            <Fact label="Attempts left" value={exam.availability === "no_access" ? "—" : `${left} of ${exam.attemptsAllowed}`} />
            {exam.closesAt && canStart && <Fact label="Closes" value={formatDateTime(exam.closesAt)} />}
          </dl>

          {(exam.description || exam.instructions) && (
            <div className="mt-7 border-t border-line pt-6">
              <h2 className="text-[13px] font-medium text-muted">From your instructor</h2>
              <div className="mt-1.5 space-y-3 text-[15px] leading-relaxed text-pretty">
                {exam.description && <p>{exam.description}</p>}
                {exam.instructions && <p className="whitespace-pre-line text-muted">{exam.instructions}</p>}
              </div>
            </div>
          )}
        </section>

        {/* Rules: right column, spanning both rows */}
        <section
          className="animate-enter self-start overflow-hidden rounded-[18px] bg-surface shadow-[var(--shadow-sm)] ring-1 ring-line lg:col-start-2 lg:row-span-2 lg:row-start-1"
          style={{ animationDelay: "40ms" }}
          aria-labelledby="rules-title"
        >
          <h2 id="rules-title" className="border-b border-line px-5 py-3.5 text-[15px] font-semibold">
            Exam rules
          </h2>
          <ul className="divide-y divide-line">
            {rules.map((r) => (
              <Rule key={r.title} icon={r.icon} title={r.title} critical={r.critical}>
                {r.body}
              </Rule>
            ))}
          </ul>
        </section>

        {/* Action: under the summary on desktop, after the rules on phones */}
        <section className="animate-enter self-start lg:col-start-1 lg:row-start-2" style={{ animationDelay: "80ms" }}>
          {!blocked && needsSeb ? (
            <SebSteps />
          ) : blocked ? (
            <div className="flex gap-3 rounded-[18px] bg-surface p-5 ring-1 ring-line">
              <span className="mt-0.5 shrink-0 text-muted">
                <LockIcon size={18} />
              </span>
              <div>
                <p className="text-[15px] font-medium">{blocked.title}</p>
                <p className="mt-0.5 text-[14px] text-muted text-pretty">{blocked.body}</p>
              </div>
            </div>
          ) : (
            <div className="rounded-[18px] bg-surface p-5 shadow-[var(--shadow-md)] ring-1 ring-line sm:p-6">
              {exam.availability === "in_progress" && (
                <Notice tone="warn" className="mb-4">
                  This exam is open in another window. Continuing here submits that attempt.
                </Notice>
              )}
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  className="mt-0.5 size-[18px] shrink-0 accent-[var(--accent)]"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                <span className="text-[14px] leading-relaxed text-pretty">
                  I&apos;ve read the exam rules and agree to camera, microphone and browser monitoring while I take this exam.
                </span>
              </label>
              <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
                <Button size="lg" className="sm:min-w-[260px]" disabled={!consent || !canStart} onClick={onContinue}>
                  Continue to system check <ChevronRight size={17} />
                </Button>
                <p className="text-[12px] text-muted sm:max-w-[200px]">The timer doesn&apos;t start until you open the exam.</p>
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
