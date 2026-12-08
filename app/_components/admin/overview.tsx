"use client";

import Link from "next/link";

import { formatCountdown, formatPercent, formatRelative } from "@/lib/format";
import type { AdminExamSummary, ResultRow } from "@/lib/exam-types";

import { Avatar } from "../app-header";
import { usePoll } from "../hooks/use-poll";
import { ChevronRight, DocIcon, PlusIcon } from "../icons";
import { Card, Dot, EmptyState, LoadingScreen, Notice, buttonClasses, cx, type Tone } from "../ui";
import { AdminPage } from "./admin-shell";
import { END_REASON, EXAM_STATUS, riskLabel } from "./labels";

type Live = ResultRow & { examTitle: string; examCode: string; endsAt: number; lastSeenAt: number };
type Recent = ResultRow & { examTitle: string; examId: string };

interface Overview {
  exams: AdminExamSummary[];
  live: Live[];
  recent: Recent[];
  serverTime: number;
}

export function Th({ children, className }: { children?: React.ReactNode; className?: string }) {
  return <th className={cx("px-4 py-2.5 text-left text-[12px] font-medium whitespace-nowrap text-muted first:pl-5 last:pr-5", className)}>{children}</th>;
}

export function Td({ children, className }: { children?: React.ReactNode; className?: string }) {
  return <td className={cx("px-4 py-3 text-[14px] first:pl-5 last:pr-5", className)}>{children}</td>;
}

export function RowLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <Link href={href} className={cx("focus-ring rounded font-medium text-foreground hover:text-accent", className)}>
      {children}
    </Link>
  );
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** Text colour for a risk level: only medium and high draw the eye. */
const RISK_TEXT: Record<Tone, string> = { neutral: "text-subtle", ok: "text-subtle", accent: "text-accent", warn: "text-warn", danger: "text-danger" };

/** A full-row link that keeps the row's own buttons clickable (they sit above it with z-10). */
function RowCover({ href, label }: { href: string; label: string }) {
  return <Link href={href} aria-label={label} className="focus-ring absolute inset-0 rounded-[inherit]" />;
}

function SectionTitle({ title, detail, action }: { title: string; detail?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-4 px-1">
      <div className="flex min-w-0 items-baseline gap-3">
        <h2 className="text-[17px] font-semibold tracking-[-0.015em]">{title}</h2>
        {detail && <span className="truncate text-[13px] text-muted">{detail}</span>}
      </div>
      {action}
    </div>
  );
}

function Metric({ label, value, detail, tone, live }: { label: string; value: React.ReactNode; detail: React.ReactNode; tone?: "warn" | "accent"; live?: boolean }) {
  return (
    <div className="bg-surface px-5 py-5 sm:px-6">
      <p className="flex items-center gap-2 text-[13px] text-muted">
        {live && <Dot tone="accent" pulse />}
        {label}
      </p>
      <p className={cx("mt-2 text-[32px] font-semibold leading-none tracking-[-0.03em] tabular-nums", tone === "warn" ? "text-warn" : tone === "accent" ? "text-accent" : "text-foreground")}>
        {value}
      </p>
      <p className="mt-2 text-[12px] text-subtle">{detail}</p>
    </div>
  );
}

export function AdminOverview() {
  const { data, error } = usePoll<Overview>("/api/admin/overview", 10_000);

  const actions = (
    <Link href="/admin/exams/new" className={buttonClasses("primary")}>
      <PlusIcon size={17} /> New exam
    </Link>
  );

  if (!data) {
    return (
      <AdminPage title="Overview" actions={actions}>
        {error ? <Notice>{error}</Notice> : <LoadingScreen />}
      </AdminPage>
    );
  }

  const published = data.exams.filter((e) => e.status === "published").length;
  const attempts = data.exams.reduce((n, e) => n + e.stats.attempts, 0);
  const flagged = data.exams.reduce((n, e) => n + e.stats.flagged, 0);
  const completed = data.exams.reduce((n, e) => n + e.stats.completed, 0);
  const weighted = data.exams.reduce((n, e) => n + (e.stats.averagePercent ?? 0) * e.stats.completed, 0);
  const live = data.live.length;

  return (
    <AdminPage title="Overview" subtitle={`${greeting()}. Here's how your exams are going.`} actions={actions}>
      {error && <Notice className="mb-4">{error}</Notice>}

      {/* Key numbers: one surface, divided by hairlines, so they read as one summary. */}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[18px] bg-line shadow-[var(--shadow-sm)] ring-1 ring-line lg:grid-cols-4">
        <Metric label="Published exams" value={published} detail={`${data.exams.length} in total`} />
        <Metric label="Live now" value={live} tone={live > 0 ? "accent" : undefined} live={live > 0} detail={live > 0 ? "Taking an exam right now" : "Nobody right now"} />
        <Metric label="Average score" value={completed > 0 ? formatPercent(weighted / completed) : "—"} detail={`Across ${plural(completed, "completed attempt")}`} />
        <Metric label="Flagged attempts" value={flagged} tone={flagged > 0 ? "warn" : undefined} detail={attempts > 0 ? `${Math.round((flagged / attempts) * 100)}% of ${plural(attempts, "attempt")}` : "No attempts yet"} />
      </div>

      {/* Live now: a quiet line when empty, a list when not. */}
      <section className="mt-10">
        <SectionTitle title="Live now" detail="Updates every 10 seconds" />
        {live === 0 ? (
          <div className="flex items-center gap-3 rounded-[14px] bg-surface/60 px-5 py-4 ring-1 ring-line">
            <Dot tone="neutral" />
            <p className="text-[14px] text-muted">No one is taking an exam right now. Live attempts appear here as they start.</p>
          </div>
        ) : (
          <Card>
            <ul className="divide-y divide-line">
              {data.live.map((r) => {
                const risk = riskLabel(r.riskScore);
                const silent = data.serverTime - r.lastSeenAt > 20_000;
                const left = r.endsAt - data.serverTime;
                return (
                  <li key={r.sessionId} className="relative flex items-center gap-4 px-5 py-3.5 transition-colors duration-150 hover:bg-surface-2/70">
                    <RowCover href={`/admin/attempts/${r.sessionId}`} label={`Open ${r.userName}'s attempt`} />
                    <Dot tone={silent ? "warn" : "ok"} pulse={!silent} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-medium tracking-[-0.01em]">{r.userName}</p>
                      <p className="truncate text-[13px] text-muted">
                        {r.examTitle} · started {formatRelative(r.startedAt, data.serverTime)}
                        {silent && <span className="text-warn"> · connection quiet</span>}
                      </p>
                    </div>
                    <div className="hidden text-right sm:block">
                      <p className={cx("text-[13px] font-medium", RISK_TEXT[risk.tone])}>{risk.label} risk</p>
                      <p className="text-[12px] text-subtle tabular-nums">{plural(r.flagCount, "flag")}</p>
                    </div>
                    <div className="w-20 text-right">
                      <p className={cx("font-mono text-[17px] font-medium tabular-nums", left < 5 * 60_000 ? "text-warn" : "text-foreground")}>{formatCountdown(left)}</p>
                      <p className="text-[12px] text-subtle">left</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </section>

      <div className="mt-10 grid gap-10 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] xl:gap-8">
        {/* Recent submissions */}
        <section className="min-w-0">
          <SectionTitle title="Recent submissions" />
          <Card>
            {data.recent.length === 0 ? (
              <EmptyState title="No submissions yet" body="Finished attempts and their scores appear here." />
            ) : (
              <ul className="divide-y divide-line">
                {data.recent.map((r) => {
                  const risk = riskLabel(r.riskScore);
                  const unusual = r.endReason && r.endReason !== "submitted" && r.endReason !== "time_up";
                  return (
                    <li key={r.sessionId} className="relative flex items-center gap-4 px-5 py-3 transition-colors duration-150 hover:bg-surface-2/70">
                      <RowCover href={`/admin/attempts/${r.sessionId}`} label={`Open ${r.userName}'s attempt`} />
                      <span className="hidden sm:block">
                        <Avatar name={r.userName} size={34} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-medium tracking-[-0.01em]">{r.userName}</p>
                        <p className="truncate text-[13px] text-muted">
                          {r.examTitle} · {r.endedAt ? formatRelative(r.endedAt, data.serverTime) : ""}
                          {unusual && <span className="text-warn"> · {END_REASON[r.endReason!]}</span>}
                        </p>
                      </div>
                      <div className="hidden w-24 text-right sm:block">
                        <p className={cx("inline-flex items-center gap-1.5 text-[13px]", RISK_TEXT[risk.tone])}>
                          {risk.tone !== "ok" && <Dot tone={risk.tone} />}
                          {plural(r.flagCount, "flag")}
                        </p>
                      </div>
                      <div className="w-14 text-right">
                        <p className={cx("text-[16px] font-semibold tracking-[-0.02em] tabular-nums", r.passed === false && "text-danger")}>{formatPercent(r.percent)}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </section>

        {/* Exams */}
        <section className="min-w-0">
          <SectionTitle
            title="Exams"
            action={
              <Link href="/admin/exams" className="focus-ring rounded text-[14px] text-accent hover:underline">
                See all
              </Link>
            }
          />
          <Card>
            {data.exams.length === 0 ? (
              <EmptyState
                icon={<DocIcon size={22} />}
                title="No exams yet"
                body="Upload a question paper and its answer key to create one."
                action={
                  <Link href="/admin/exams/new" className={buttonClasses("primary", "sm")}>
                    Create exam
                  </Link>
                }
              />
            ) : (
              <ul className="divide-y divide-line">
                {data.exams.slice(0, 8).map((e) => {
                  const status = EXAM_STATUS[e.status];
                  return (
                    <li key={e.id} className="relative flex items-center gap-3 px-5 py-3.5 transition-colors duration-150 hover:bg-surface-2/70">
                      <RowCover href={`/admin/exams/${e.id}`} label={`Open ${e.title}`} />
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-surface-2 text-muted">
                        <DocIcon size={17} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-medium tracking-[-0.01em]">{e.title}</p>
                        <p className="flex items-center gap-1.5 truncate text-[13px] text-muted">
                          <Dot tone={status.tone} pulse={e.stats.active > 0} />
                          {status.label}
                          <span aria-hidden>·</span>
                          {e.stats.active > 0 ? `${e.stats.active} live` : `${plural(e.stats.completed, "attempt")}`}
                          {e.stats.completed > 0 && (
                            <>
                              <span aria-hidden>·</span> avg {formatPercent(e.stats.averagePercent)}
                            </>
                          )}
                        </p>
                      </div>
                      <ChevronRight size={16} className="shrink-0 text-subtle" />
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </section>
      </div>
    </AdminPage>
  );
}
