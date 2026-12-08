"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { formatDateTime } from "@/lib/format";
import type { StudentExam } from "@/lib/exam-types";

import { api, errorMessage, useSessionUser } from "../api";
import { AppHeader } from "../app-header";
import { SebSteps, useInsideSeb } from "../exam/seb-steps";
import { CameraIcon, CheckIcon, ChevronRight, ClockIcon, DocIcon, MonitorIcon, ShieldIcon } from "../icons";
import { Dot, Notice, Spinner, cx, type Tone } from "../ui";

export function attemptsLeft(exam: StudentExam): number {
  return Math.max(0, exam.attemptsAllowed - exam.attemptsUsed);
}

export function availabilityBadge(exam: StudentExam): { tone: Tone; label: string } {
  switch (exam.availability) {
    case "available":
      return { tone: "accent", label: exam.attemptsUsed > 0 ? "Another attempt available" : "Ready to start" };
    case "upcoming":
      return { tone: "neutral", label: exam.opensAt ? `Opens ${formatDateTime(exam.opensAt)}` : "Not open yet" };
    case "closed":
      return { tone: "neutral", label: "Closed" };
    case "in_progress":
      return { tone: "warn", label: "Open in another window" };
    case "no_attempts":
      return { tone: "ok", label: "Submitted" };
    case "no_access":
      return { tone: "neutral", label: "No access" };
  }
}

type Group = "ready" | "upcoming" | "past";

const GROUPS: { id: Group; title: string }[] = [
  { id: "ready", title: "Ready to take" },
  { id: "upcoming", title: "Upcoming" },
  { id: "past", title: "Past exams" },
];

function groupOf(exam: StudentExam): Group {
  if (exam.availability === "available" || exam.availability === "in_progress") return "ready";
  if (exam.availability === "upcoming") return "upcoming";
  return "past";
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function ExamGlyph({ exam }: { exam: StudentExam }) {
  const group = groupOf(exam);
  const submitted = exam.availability === "no_attempts";
  return (
    <span
      aria-hidden
      className={cx(
        "flex size-11 shrink-0 items-center justify-center rounded-[12px]",
        group === "ready" && "bg-accent-soft text-accent",
        group === "upcoming" && "bg-surface-2 text-muted",
        group === "past" && (submitted ? "bg-ok-soft text-ok" : "bg-surface-2 text-subtle"),
      )}
    >
      {group === "upcoming" ? <ClockIcon size={21} /> : submitted ? <CheckIcon size={21} strokeWidth={2.2} /> : <DocIcon size={21} />}
    </span>
  );
}

function ExamRow({ exam }: { exam: StudentExam }) {
  const status = availabilityBadge(exam);
  const left = attemptsLeft(exam);
  const group = groupOf(exam);
  const meta = [
    `${exam.durationMinutes} min`,
    `${exam.questionCount} question${exam.questionCount === 1 ? "" : "s"}`,
    group === "ready" ? `${left} attempt${left === 1 ? "" : "s"} left` : null,
    group === "ready" && exam.closesAt ? `Closes ${formatDateTime(exam.closesAt)}` : null,
  ].filter(Boolean);

  return (
    <li>
      <Link
        href={`/exam/${encodeURIComponent(exam.code)}`}
        className="focus-ring group flex items-center gap-4 px-4 py-4 transition-colors hover:bg-surface-2/70 sm:px-6 sm:py-5"
      >
        <ExamGlyph exam={exam} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-semibold tracking-[-0.015em]">{exam.title}</p>
          {exam.subtitle && <p className="truncate text-[14px] text-muted">{exam.subtitle}</p>}
          {/* Non-breaking space keeps each separator on the line before it when the row wraps. */}
          <p className="mt-1.5 text-[13px] text-muted tabular-nums">{meta.map((m) => (m ?? "").replace(/ /g, "\u00a0")).join("\u00a0· ")}</p>
          {/* On small screens the status sits under the details instead of at the end of the row. */}
          {group !== "ready" && (
            <p className={cx("mt-1 flex items-center gap-1.5 text-[13px] sm:hidden", status.tone === "ok" ? "text-ok" : "text-muted")}>
              <Dot tone={status.tone} /> {status.label}
            </p>
          )}
        </div>

        {group === "ready" ? (
          exam.availability === "in_progress" ? (
            <span className="hidden shrink-0 items-center gap-1.5 text-[13px] font-medium text-warn sm:inline-flex">
              <Dot tone="warn" /> Open elsewhere
            </span>
          ) : (
            <span className="inline-flex h-8 shrink-0 items-center rounded-full bg-accent px-4 text-[13px] font-medium text-white transition-colors group-hover:bg-accent-hover">
              {exam.attemptsUsed > 0 ? "Retake" : "Start"}
            </span>
          )
        ) : (
          <span className={cx("hidden shrink-0 items-center gap-1.5 text-[13px] sm:inline-flex", status.tone === "ok" ? "text-ok" : "text-muted")}>
            <Dot tone={status.tone} /> {status.label}
          </span>
        )}
        {(group !== "ready" || exam.availability === "in_progress") && (
          <ChevronRight size={17} className="shrink-0 text-subtle transition-transform duration-200 group-hover:translate-x-0.5" />
        )}
      </Link>
    </li>
  );
}

function Prep({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 bg-surface px-5 py-4">
      <span className="mt-0.5 shrink-0 text-muted">{icon}</span>
      <div className="min-w-0">
        <p className="text-[14px] font-medium">{title}</p>
        <p className="mt-0.5 text-[13px] text-muted text-pretty">{children}</p>
      </div>
    </div>
  );
}

export function StudentHome() {
  const { user } = useSessionUser();
  const [exams, setExams] = useState<StudentExam[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    api<{ exams: StudentExam[] }>("/api/exams")
      .then((d) => setExams(d.exams))
      .catch((e) => setError(errorMessage(e)));
  }, [user]);

  const firstName = user?.name.split(" ")[0];
  const inSeb = useInsideSeb();
  const showSeb = !inSeb && !!exams?.some((e) => e.requireSeb && (e.availability === "available" || e.availability === "upcoming"));
  const grouped = useMemo(() => {
    const out: Record<Group, StudentExam[]> = { ready: [], upcoming: [], past: [] };
    for (const exam of exams ?? []) out[groupOf(exam)].push(exam);
    return out;
  }, [exams]);

  const summary = exams
    ? exams.length === 0
      ? "Nothing scheduled yet."
      : grouped.ready.length > 0
        ? `${grouped.ready.length} exam${grouped.ready.length === 1 ? " is" : "s are"} ready for you.`
        : grouped.upcoming.length > 0
          ? "Nothing to take right now. Upcoming exams are listed below."
          : "You're all caught up."
    : null;

  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-10 pb-20 sm:px-6 sm:pt-14">
        <div className="animate-enter">
          <p className="min-h-[22px] text-[15px] text-muted">{firstName ? `${greeting()}, ${firstName}` : ""}</p>
          <h1 className="text-display mt-1">Your exams</h1>
          <p className="mt-2 min-h-[24px] text-[17px] text-muted">{summary}</p>
        </div>

        {error && <Notice className="mt-8">{error}</Notice>}
        {!exams && !error && (
          <div className="mt-10 flex items-center gap-3 text-[14px] text-muted" role="status">
            <Spinner /> Loading your exams…
          </div>
        )}

        {exams && exams.length === 0 && (
          <div className="animate-enter mt-10 rounded-[18px] bg-surface px-6 py-14 text-center ring-1 ring-line">
            <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-surface-2 text-subtle">
              <DocIcon size={22} />
            </span>
            <p className="mt-4 text-[17px] font-semibold tracking-[-0.015em]">No exams yet</p>
            <p className="mx-auto mt-1 max-w-sm text-[14px] text-muted text-pretty">
              When your instructor gives you access to an exam, it appears here. You may also get an email with the link.
            </p>
          </div>
        )}

        {exams &&
          GROUPS.filter((g) => grouped[g.id].length > 0).map((g, gi) => (
            <section key={g.id} className="animate-enter mt-10" style={{ animationDelay: `${gi * 50}ms` }} aria-labelledby={`group-${g.id}`}>
              <h2 id={`group-${g.id}`} className="mb-2.5 px-1 text-[13px] font-medium text-muted">
                {g.title}
                <span className="ml-1.5 text-subtle tabular-nums">{grouped[g.id].length}</span>
              </h2>
              <ul className="divide-y divide-line overflow-hidden rounded-[18px] bg-surface shadow-[var(--shadow-sm)] ring-1 ring-line">
                {grouped[g.id].map((exam) => (
                  <ExamRow key={exam.code} exam={exam} />
                ))}
              </ul>
            </section>
          ))}

        {showSeb && (
          <section className="animate-enter mt-10" style={{ animationDelay: "100ms" }} aria-label="Safe Exam Browser">
            <SebSteps />
          </section>
        )}

        {exams && exams.length > 0 && !showSeb && (
          <section className="animate-enter mt-12" style={{ animationDelay: "150ms" }} aria-labelledby="prep">
            <h2 id="prep" className="mb-2.5 px-1 text-[13px] font-medium text-muted">
              Before you start an exam
            </h2>
            <div className="grid gap-px overflow-hidden rounded-[18px] bg-line ring-1 ring-line sm:grid-cols-3">
              <Prep icon={<MonitorIcon size={19} />} title="Use a computer">
                A laptop or desktop with a webcam and one screen.
              </Prep>
              <Prep icon={<CameraIcon size={19} />} title="Camera and microphone">
                Both stay on for the whole exam. Nothing is recorded.
              </Prep>
              <Prep icon={<ShieldIcon size={19} />} title="Full screen, alone">
                Sit in a quiet, well-lit room. Leaving full screen submits.
              </Prep>
            </div>
          </section>
        )}
      </main>
    </>
  );
}
