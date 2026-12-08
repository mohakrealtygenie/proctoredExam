"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import { formatDateTime, formatDuration } from "@/lib/format";
import type { AdminExamDetail, ResultRow } from "@/lib/exam-types";

import { Avatar } from "../app-header";
import { usePoll } from "../hooks/use-poll";
import { ChevronRight, SearchIcon, UsersIcon } from "../icons";
import { Card, Dot, EmptyState, Input, LoadingScreen, Notice, Segmented, cx, type Tone } from "../ui";
import { GrantSheet, RowMenu, summaryMessage, type GrantTarget } from "./grant-access";
import { END_REASON, riskLabel } from "./labels";

type Sort = "latest" | "score" | "flags";

interface Candidate {
  userId: string;
  userName: string;
  userEmail: string;
  /** Newest first. */
  attempts: ResultRow[];
  latest: ResultRow;
  bestPercent: number | null;
  maxFlags: number;
  maxRisk: number;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function formatPct(p: number | null): string {
  if (p === null) return "—";
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
}

const RISK_TEXT: Record<Tone, string> = {
  neutral: "text-muted",
  ok: "text-muted",
  accent: "text-accent",
  warn: "text-warn",
  danger: "text-danger",
};

/** Columns shared by the header and every row, so everything lines up. */
const GRID = "lg:grid lg:grid-cols-[minmax(0,1.5fr)_96px_minmax(0,1fr)_120px_150px_132px] lg:items-center lg:gap-6";

export function ResultsPanel({ exam, onGranted }: { exam: AdminExamDetail; onGranted: (message: string) => void }) {
  const { data, error, reload } = usePoll<{ results: ResultRow[]; serverTime: number }>(`/api/admin/exams/${exam.id}/results`, 15_000);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("latest");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [grantTarget, setGrantTarget] = useState<GrantTarget | null>(null);

  const candidates = useMemo(() => {
    const byUser = new Map<string, ResultRow[]>();
    for (const r of data?.results ?? []) {
      const list = byUser.get(r.userId) ?? [];
      list.push(r);
      byUser.set(r.userId, list);
    }
    const all: Candidate[] = [...byUser.values()].map((rows) => {
      const attempts = [...rows].sort((a, b) => b.startedAt - a.startedAt);
      const latest = attempts[0]!;
      const pcts = attempts.map((a) => a.percent).filter((p): p is number => p !== null);
      return {
        userId: latest.userId,
        userName: latest.userName,
        userEmail: latest.userEmail,
        attempts,
        latest,
        bestPercent: pcts.length ? Math.max(...pcts) : null,
        maxFlags: Math.max(...attempts.map((a) => a.flagCount)),
        maxRisk: Math.max(...attempts.map((a) => a.riskScore)),
      };
    });
    const q = query.trim().toLowerCase();
    const list = all.filter((c) => !q || c.userName.toLowerCase().includes(q) || c.userEmail.toLowerCase().includes(q));
    if (sort === "latest") list.sort((a, b) => b.latest.startedAt - a.latest.startedAt);
    if (sort === "score") list.sort((a, b) => (b.bestPercent ?? -1) - (a.bestPercent ?? -1));
    if (sort === "flags") list.sort((a, b) => b.maxRisk - a.maxRisk || b.maxFlags - a.maxFlags);
    return list;
  }, [data, query, sort]);

  function toggle(userId: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  if (!data) return error ? <Notice>{error}</Notice> : <LoadingScreen />;

  const totalAttempts = data.results.length;
  const totalCandidates = new Set(data.results.map((r) => r.userId)).size;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-x-4 gap-y-2 sm:basis-auto">
          <div className="relative w-full sm:w-72">
            <SearchIcon size={16} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-subtle" />
            <Input className="h-10 pl-10 text-[14px]" placeholder="Search students" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <p className="text-[13px] text-muted tabular-nums">
            {plural(totalCandidates, "student")} · {plural(totalAttempts, "attempt")}
          </p>
        </div>
        <Segmented
          value={sort}
          onChange={setSort}
          options={[
            { value: "latest", label: "Latest" },
            { value: "score", label: "Score" },
            { value: "flags", label: "Risk" },
          ]}
        />
      </div>
      {error && <Notice className="mb-3">{error}</Notice>}

      {/* No overflow clipping: row menus hang below the last row. */}
      <Card>
        {candidates.length === 0 ? (
          <EmptyState
            icon={<UsersIcon size={22} />}
            title={totalAttempts ? "No matches" : "No attempts yet"}
            body={totalAttempts ? "No student matches that name or email." : "Results appear here as soon as students finish."}
          />
        ) : (
          <>
            <div className={cx("hidden border-b border-line px-5 py-2.5 text-[12px] font-medium text-muted", GRID)}>
              <span>Student</span>
              <span className="text-right">Score</span>
              <span>Answers</span>
              <span>Integrity</span>
              <span>Finished</span>
              <span className="sr-only">Actions</span>
            </div>
            <ul className="divide-y divide-line">
              {candidates.map((c) => {
                const expanded = open.has(c.userId);
                const more = c.attempts.length - 1;
                return (
                  <li key={c.userId}>
                    <AttemptRow
                      row={c.latest}
                      exam={exam}
                      lead={
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="hidden sm:block">
                            <Avatar name={c.userName} size={36} />
                          </span>
                          <div className="min-w-0">
                            <Link
                              href={`/admin/attempts/${c.latest.sessionId}`}
                              className="focus-ring block truncate rounded text-[15px] font-medium tracking-[-0.01em] text-foreground after:absolute after:inset-0 after:content-['']"
                            >
                              {c.userName}
                            </Link>
                            <p className="truncate text-[13px] text-muted">{c.userEmail}</p>
                          </div>
                        </div>
                      }
                      actions={
                        <>
                          {more > 0 ? (
                            <button
                              type="button"
                              aria-expanded={expanded}
                              aria-label={expanded ? "Hide earlier attempts" : `Show ${plural(more, "earlier attempt")}`}
                              onClick={() => toggle(c.userId)}
                              className="pressable focus-ring relative z-10 flex h-8 items-center gap-1 rounded-full px-2.5 whitespace-nowrap text-[12px] font-medium text-muted tabular-nums hover:bg-black/[0.05] hover:text-foreground"
                            >
                              {c.attempts.length} attempts
                              <ChevronRight size={14} className={cx("transition-transform duration-200 ease-[var(--ease-out)]", expanded && "rotate-90")} />
                            </button>
                          ) : (
                            <span className="hidden text-[12px] text-subtle lg:inline">1 attempt</span>
                          )}
                          <div className="relative z-10">
                            <RowMenu
                              label={`Actions for ${c.userName}`}
                              items={[
                                { label: "Allow another attempt…", onSelect: () => setGrantTarget({ courseIds: [], userIds: [c.userId], title: c.userName, detail: c.userEmail, defaultExtra: 1 }) },
                              ]}
                            />
                          </div>
                        </>
                      }
                    />
                    {expanded &&
                      c.attempts.slice(1).map((a) => (
                        <AttemptRow
                          key={a.sessionId}
                          row={a}
                          exam={exam}
                          nested
                          lead={
                            <Link
                              href={`/admin/attempts/${a.sessionId}`}
                              className="focus-ring block rounded pl-0 text-[14px] text-muted after:absolute after:inset-0 after:content-[''] sm:pl-12"
                            >
                              Attempt {a.attemptNo}
                            </Link>
                          }
                        />
                      ))}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>

      <GrantSheet
        exam={exam}
        target={grantTarget}
        onClose={() => setGrantTarget(null)}
        onDone={(summary) => {
          setGrantTarget(null);
          onGranted(summaryMessage(summary));
          reload();
        }}
      />
    </div>
  );
}

function AttemptRow({
  row,
  exam,
  lead,
  actions,
  nested,
}: {
  row: ResultRow;
  exam: AdminExamDetail;
  lead: React.ReactNode;
  actions?: React.ReactNode;
  nested?: boolean;
}) {
  const live = row.status === "active";
  const risk = riskLabel(row.riskScore);
  const passed = exam.passPercent !== null && row.percent !== null ? row.percent >= exam.passPercent : null;
  const answered = (row.correct ?? 0) + (row.incorrect ?? 0) + (row.unanswered ?? 0);
  const unusualEnd = row.endReason && row.endReason !== "submitted" && row.endReason !== "time_up" && !live;

  return (
    <div className={cx("relative flex flex-wrap items-center gap-x-4 gap-y-2 px-5 transition-colors duration-150 hover:bg-surface-2/70", nested ? "bg-surface-2/40 py-2.5" : "py-3.5", GRID)}>
      {/* Student */}
      <div className="min-w-0 flex-1 basis-full pr-28 lg:basis-auto lg:pr-0">{lead}</div>

      {/* Score */}
      <div className="lg:text-right">
        {live ? (
          <span className="text-[14px] text-subtle">—</span>
        ) : (
          <>
            <p className="text-[17px] font-semibold tracking-[-0.02em] tabular-nums">{formatPct(row.percent)}</p>
            <p className={cx("text-[12px] tabular-nums", passed === null ? "text-subtle" : passed ? "text-ok" : "text-danger")}>
              {passed === null ? `${row.score ?? 0} / ${row.maxScore ?? 0}` : passed ? "Passed" : "Below pass mark"}
            </p>
          </>
        )}
      </div>

      {/* Answers */}
      <div className="hidden min-w-0 lg:block">
        {live || answered === 0 ? (
          <span className="text-[13px] text-subtle">—</span>
        ) : (
          <>
            <span className="flex h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
              <span className="bg-ok" style={{ width: `${((row.correct ?? 0) / answered) * 100}%` }} />
              <span className="bg-[#e5484d]/70" style={{ width: `${((row.incorrect ?? 0) / answered) * 100}%` }} />
            </span>
            <p className="mt-1.5 truncate text-[12px] text-muted tabular-nums">
              {row.correct} right · {row.incorrect} wrong · {row.unanswered} blank
            </p>
          </>
        )}
      </div>

      {/* Integrity */}
      <div className="flex items-center gap-2 lg:block">
        <span className={cx("inline-flex items-center gap-1.5 text-[13px] font-medium", RISK_TEXT[risk.tone])}>
          <Dot tone={risk.tone === "ok" ? "neutral" : risk.tone} />
          {risk.label} risk
        </span>
        <p className="text-[12px] text-subtle tabular-nums lg:mt-0.5">{plural(row.flagCount, "flag")}</p>
      </div>

      {/* Finished */}
      <div className="min-w-0">
        {live ? (
          <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-accent">
            <Dot tone="accent" pulse /> In progress
          </span>
        ) : (
          <>
            <p className="text-[13px] whitespace-nowrap tabular-nums">{row.endedAt ? formatDateTime(row.endedAt) : "—"}</p>
            <p className={cx("truncate text-[12px] tabular-nums", unusualEnd ? "text-warn" : "text-subtle")}>
              {unusualEnd ? END_REASON[row.endReason!] : row.durationMs === null ? "" : `Took ${formatDuration(row.durationMs)}`}
            </p>
          </>
        )}
      </div>

      {/* Actions */}
      <div className="absolute top-2.5 right-3 z-10 flex items-center justify-end gap-0.5 lg:static lg:top-auto lg:right-auto">{actions}</div>
    </div>
  );
}
