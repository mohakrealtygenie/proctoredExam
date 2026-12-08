"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { AdminExamDetail, Allowance, CourseLite, EnrolledStudent, GrantSummary } from "@/lib/exam-types";

import { api, errorMessage } from "../api";
import { Avatar } from "../app-header";
import { CheckIcon, MailIcon, MinusIcon, MoreIcon, PlusIcon, SearchIcon, UsersIcon } from "../icons";
import { Button, Card, EmptyState, Input, LoadingScreen, Notice, Segmented, Select, Sheet, Spinner, cx } from "../ui";

type ExamLite = Pick<AdminExamDetail, "id" | "title" | "status" | "maxAttempts">;

export interface GrantTarget {
  courseIds: string[];
  userIds: string[];
  /** Who is getting access, shown at the top of the dialog. */
  title: string;
  detail?: string;
  /** Preselected extra attempts (1 when adding an attempt for one student). */
  defaultExtra?: number;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function courseLabel(c: Pick<CourseLite, "title" | "batchNumber" | "batchCount">): string {
  return c.batchCount > 1 ? `${c.title} · Batch ${c.batchNumber}` : c.title;
}

/** Describes what a grant did, for the page's confirmation message. */
export function summaryMessage(s: GrantSummary): string {
  const parts = [`${plural(s.students, "student")} updated`];
  if (s.newlyGranted > 0) parts[0] = `${plural(s.newlyGranted, "student")} given access`;
  if (s.newlyGranted > 0 && s.alreadyHadAccess > 0) parts.push(`${s.alreadyHadAccess} already had access`);
  if (s.skipped > 0) parts.push(`${s.skipped} skipped (not enrolled)`);
  if (s.email.requested) {
    if (s.email.sent > 0) parts.push(`${plural(s.email.sent, "email")} sent`);
    if (s.email.withoutAttempts > 0) parts.push(`${s.email.withoutAttempts} not emailed (no attempts left)`);
  } else {
    parts.push("no emails sent");
  }
  return `${parts.join(" · ")}.`;
}

// ── Small pieces ────────────────────────────────────────────────────────────

/** A thin meter for "used n of m". */
export function Meter({ value, max, tone = "accent", className }: { value: number; max: number; tone?: "accent" | "ok" | "neutral"; className?: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <span className={cx("block h-1.5 overflow-hidden rounded-full bg-surface-3", className)} aria-hidden>
      <span
        className={cx("block h-full rounded-full", tone === "ok" ? "bg-ok" : tone === "neutral" ? "bg-subtle" : "bg-accent")}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

function Checkbox({ checked, indeterminate, onChange, label }: { checked: boolean; indeterminate?: boolean; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate) && !checked;
  }, [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={checked}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      className="focus-ring size-[18px] shrink-0 cursor-pointer rounded-[5px] accent-[var(--color-accent)]"
    />
  );
}

/** Overflow menu that grows from its button. Closes on outside press or Escape. */
export function RowMenu({ label, items }: { label: string; items: { label: string; onSelect: () => void; danger?: boolean; hidden?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const shown = items.filter((i) => !i.hidden);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          "pressable focus-ring flex size-8 items-center justify-center rounded-full text-muted hover:bg-black/[0.05] hover:text-foreground",
          open && "bg-black/[0.05] text-foreground",
        )}
      >
        <MoreIcon size={18} />
      </button>
      {open && (
        <div role="menu" className="animate-pop absolute top-full right-0 z-20 mt-1.5 min-w-[210px] origin-top-right rounded-[14px] bg-surface p-1.5 shadow-[var(--shadow-lg)] ring-1 ring-line">
          {shown.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className={cx(
                "focus-ring flex h-9 w-full items-center rounded-[9px] px-3 text-left text-[14px]",
                item.danger ? "text-danger hover:bg-danger-soft" : "text-foreground hover:bg-surface-2",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Grant dialog ────────────────────────────────────────────────────────────

/**
 * Confirms a grant: how many extra attempts, and whether to email the
 * students. The email choice has no default, so the admin always decides.
 */
export function GrantSheet(props: {
  exam: ExamLite;
  target: GrantTarget | null;
  onClose: () => void;
  onDone: (summary: GrantSummary, allowances: Allowance[]) => void;
}) {
  // Mounted only while open, so every grant starts with fresh choices.
  return props.target ? <GrantSheetOpen {...props} target={props.target} /> : null;
}

function GrantSheetOpen({
  exam,
  target,
  onClose,
  onDone,
}: {
  exam: ExamLite;
  target: GrantTarget;
  onClose: () => void;
  onDone: (summary: GrantSummary, allowances: Allowance[]) => void;
}) {
  const [extra, setExtra] = useState(target.defaultExtra ?? 0);
  const [notify, setNotify] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const published = exam.status === "published";
  const total = exam.maxAttempts + extra;

  async function submit() {
    if (notify === null) return;
    setBusy(true);
    setError(null);
    try {
      const d = await api<{ summary: GrantSummary; allowances: Allowance[] }>(`/api/admin/exams/${exam.id}/access`, {
        method: "POST",
        json: { courseIds: target.courseIds, userIds: target.userIds, extraAttempts: extra, notify },
      });
      onDone(d.summary, d.allowances);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={busy ? () => undefined : onClose}
      dismissible={!busy}
      size="md"
      title="Give access"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={busy || notify === null || (notify && !published)}>
            {busy && <Spinner />} {notify ? "Give access & email" : "Give access"}
          </Button>
        </>
      }
    >
      <div className="mt-3 flex items-center gap-3 rounded-[14px] bg-surface-2 px-4 py-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
          <UsersIcon size={19} />
        </span>
        <div className="min-w-0">
          <p className="truncate text-[15px] font-medium text-foreground">{target.title}</p>
          {target.detail && <p className="truncate text-[13px] text-muted">{target.detail}</p>}
        </div>
      </div>

      <div className="mt-6 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[15px] font-medium text-foreground">Extra attempts</p>
          <p className="mt-0.5 text-[13px] text-muted text-pretty">
            {extra === 0
              ? `New students get the exam's ${plural(exam.maxAttempts, "attempt")}.`
              : `New students get ${total} in all. Students who already have access get ${extra} more.`}
          </p>
        </div>
        <div className="flex shrink-0 items-center rounded-full bg-surface-2 p-1 ring-1 ring-line" role="group" aria-label="Extra attempts">
          <button
            type="button"
            aria-label="Fewer extra attempts"
            disabled={extra === 0}
            onClick={() => setExtra((n) => Math.max(0, n - 1))}
            className="pressable focus-ring flex size-8 items-center justify-center rounded-full text-foreground hover:bg-surface disabled:opacity-30"
          >
            <MinusIcon size={16} />
          </button>
          <span className="w-9 text-center text-[17px] font-semibold tabular-nums text-foreground" aria-live="polite">
            {extra}
          </span>
          <button
            type="button"
            aria-label="More extra attempts"
            disabled={extra === 10}
            onClick={() => setExtra((n) => Math.min(10, n + 1))}
            className="pressable focus-ring flex size-8 items-center justify-center rounded-full text-foreground hover:bg-surface disabled:opacity-30"
          >
            <PlusIcon size={16} />
          </button>
        </div>
      </div>

      <fieldset className="mt-6">
        <legend className="text-[15px] font-medium text-foreground">Email the students?</legend>
        <p className="mt-0.5 mb-3 text-[13px] text-muted">Choose one to continue.</p>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {[
            { value: true, title: "Yes, send email", body: "Exam link, attempts and rules, to each student.", icon: <MailIcon size={18} /> },
            { value: false, title: "No email", body: "The exam still appears in their list.", icon: <MinusIcon size={18} /> },
          ].map((o) => {
            const on = notify === o.value;
            return (
              <button
                key={String(o.value)}
                type="button"
                aria-pressed={on}
                onClick={() => setNotify(o.value)}
                className={cx(
                  "pressable focus-ring flex items-start gap-3 rounded-[14px] p-3.5 text-left ring-1",
                  on ? "bg-accent-soft ring-2 ring-accent" : "bg-surface ring-line-strong hover:bg-surface-2",
                )}
              >
                <span className={cx("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", on ? "bg-accent text-white" : "bg-surface-2 text-muted")}>
                  {on ? <CheckIcon size={16} strokeWidth={2.4} /> : o.icon}
                </span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium text-foreground">{o.title}</span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-muted">{o.body}</span>
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {notify && !published && (
        <Notice tone="warn" className="mt-4">
          This exam isn&apos;t published, so the link wouldn&apos;t work yet. Publish it first, or give access without email.
        </Notice>
      )}
      {error && <Notice className="mt-4">{error}</Notice>}
    </Sheet>
  );
}

// ── Access tab ──────────────────────────────────────────────────────────────

type View = "give" | "granted";
type StatusFilter = "all" | "without" | "with";

export function AccessPanel({ exam, onChanged }: { exam: AdminExamDetail; onChanged: (message: string) => void }) {
  const [view, setView] = useState<View>("give");
  const [allowances, setAllowances] = useState<Allowance[] | null>(null);
  const [target, setTarget] = useState<GrantTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    api<{ allowances: Allowance[] }>(`/api/admin/exams/${exam.id}/allowances`)
      .then((d) => setAllowances(d.allowances))
      .catch((e) => setError(errorMessage(e)));
  }, [exam.id]);

  function done(summary: GrantSummary, next: Allowance[]) {
    setAllowances(next);
    setTarget(null);
    setReloadKey((k) => k + 1);
    if (summary.email.requested && summary.email.failed > 0) {
      setError(`Access was given, but ${plural(summary.email.failed, "email")} could not be sent: ${summary.email.error ?? "unknown error"}`);
    }
    onChanged(summaryMessage(summary));
  }

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: "give", label: "Give access" },
            {
              value: "granted",
              label: (
                <span className="flex items-center gap-1.5">
                  Has access
                  <span className="rounded-full bg-black/[0.06] px-1.5 text-[11px] font-semibold tabular-nums">{allowances?.length ?? "–"}</span>
                </span>
              ),
            },
          ]}
        />
        <p className="text-[13px] text-muted">Only students with access can take this exam.</p>
      </div>

      {error && (
        <Notice className="mb-4">
          {error}{" "}
          <button type="button" className="underline" onClick={() => setError(null)}>
            Dismiss
          </button>
        </Notice>
      )}

      {view === "give" ? (
        <GiveAccess exam={exam} reloadKey={reloadKey} dialogOpen={target !== null} onGrant={setTarget} onError={setError} />
      ) : (
        <WithAccess
          exam={exam}
          allowances={allowances}
          onAllowances={(next) => {
            setAllowances(next);
            setReloadKey((k) => k + 1);
          }}
          onGrant={setTarget}
          onChanged={onChanged}
          onError={setError}
          onBrowse={() => setView("give")}
        />
      )}

      <GrantSheet exam={exam} target={target} onClose={() => setTarget(null)} onDone={done} />
    </div>
  );
}

// ── Give access: courses → students ────────────────────────────────────────

function GiveAccess({
  exam,
  reloadKey,
  dialogOpen,
  onGrant,
  onError,
}: {
  exam: AdminExamDetail;
  reloadKey: number;
  /** The grant dialog is up: tuck the selection bar away so it doesn't float over the scrim. */
  dialogOpen: boolean;
  onGrant: (t: GrantTarget) => void;
  onError: (m: string) => void;
}) {
  const [courses, setCourses] = useState<CourseLite[] | null>(null);
  const [courseId, setCourseId] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [students, setStudents] = useState<EnrolledStudent[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Map<string, EnrolledStudent>>(new Map());

  const term = query.trim();
  useEffect(() => {
    let cancelled = false;
    const t = window.setTimeout(
      () => {
        setLoading(true);
        const params = new URLSearchParams();
        if (courseId) params.set("course", courseId);
        if (term) params.set("q", term);
        api<{ courses: CourseLite[]; students: EnrolledStudent[]; total: number }>(`/api/admin/exams/${exam.id}/access?${params}`)
          .then((d) => {
            if (cancelled) return;
            setCourses(d.courses);
            setStudents(d.students);
            setTotal(d.total);
          })
          .catch((e) => !cancelled && onError(errorMessage(e)))
          .finally(() => !cancelled && setLoading(false));
      },
      term ? 250 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [exam.id, courseId, term, reloadKey, onError]);

  // A grant succeeded: start the next selection from scratch.
  const [seenReload, setSeenReload] = useState(reloadKey);
  if (seenReload !== reloadKey) {
    setSeenReload(reloadKey);
    setSelected(new Map());
  }

  const course = courses?.find((c) => c.id === courseId) ?? null;
  const shown = useMemo(
    () => (students ?? []).filter((s) => status === "all" || (status === "with" ? s.hasAccess : !s.hasAccess)),
    [students, status],
  );
  const shownSelected = shown.filter((s) => selected.has(s.id)).length;
  const allShownSelected = shown.length > 0 && shownSelected === shown.length;

  function toggle(s: EnrolledStudent) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(s.id)) next.delete(s.id);
      else next.set(s.id, s);
      return next;
    });
  }

  function toggleAllShown() {
    setSelected((prev) => {
      const next = new Map(prev);
      if (allShownSelected) for (const s of shown) next.delete(s.id);
      else for (const s of shown) next.set(s.id, s);
      return next;
    });
  }

  function grantSelected() {
    const list = [...selected.values()];
    onGrant(
      list.length === 1
        ? { courseIds: [], userIds: [list[0]!.id], title: list[0]!.name, detail: list[0]!.email }
        : { courseIds: [], userIds: list.map((s) => s.id), title: plural(list.length, "selected student"), detail: list.slice(0, 3).map((s) => s.name).join(", ") + (list.length > 3 ? ` and ${list.length - 3} more` : "") },
    );
  }

  const withAccessCount = (students ?? []).filter((s) => s.hasAccess).length;

  return (
    <>
      <Card className="overflow-hidden">
        {/* Filters */}
        <div className="grid gap-2.5 border-b border-line p-4 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <Select aria-label="Course or batch" value={courseId} onChange={(e) => setCourseId(e.target.value)} disabled={!courses}>
            <option value="">All courses</option>
            {courses?.map((c) => (
              <option key={c.id} value={c.id}>
                {courseLabel(c)} — {plural(c.studentCount, "student")}
              </option>
            ))}
          </Select>
          <div className="relative">
            <SearchIcon size={16} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-subtle" />
            <Input className="pl-10" placeholder="Search by name or email" value={query} onChange={(e) => setQuery(e.target.value)} />
            {loading && <Spinner className="absolute top-1/2 right-3.5 -translate-y-1/2 text-subtle" />}
          </div>
        </div>

        {/* The chosen course, with one action for all of it */}
        {course && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-line bg-surface-2/60 px-5 py-4">
            <div className="min-w-0 flex-1">
              <p className="text-eyebrow text-subtle">{course.batchCount > 1 ? `Batch ${course.batchNumber}` : "Course"}</p>
              <p className="mt-1 truncate text-[17px] font-semibold tracking-[-0.015em]">{course.title}</p>
              <div className="mt-2 flex items-center gap-3">
                <Meter value={course.grantedCount} max={course.studentCount} tone="ok" className="w-28" />
                <span className="text-[13px] text-muted tabular-nums">
                  {course.grantedCount} of {plural(course.studentCount, "student")} have access
                </span>
              </div>
            </div>
            <Button
              disabled={course.studentCount === 0}
              onClick={() =>
                onGrant({
                  courseIds: [course.id],
                  userIds: [],
                  title: `Everyone in ${courseLabel(course)}`,
                  detail: `${plural(course.studentCount, "enrolled student")}, including anyone who already has access`,
                })
              }
            >
              <UsersIcon size={16} /> Give all {course.studentCount} access
            </Button>
          </div>
        )}

        {/* List header */}
        {students && students.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-2.5">
            <label className="flex cursor-pointer items-center gap-3 text-[13px] text-muted">
              <Checkbox checked={allShownSelected} indeterminate={shownSelected > 0} onChange={toggleAllShown} label="Select all shown" />
              {shownSelected > 0 ? `${shownSelected} of ${shown.length} selected` : `Select all ${plural(shown.length, "student")}`}
            </label>
            <Segmented
              className="scale-95 origin-right"
              value={status}
              onChange={setStatus}
              options={[
                { value: "all", label: "All" },
                { value: "without", label: `No access · ${students.length - withAccessCount}` },
                { value: "with", label: `Has access · ${withAccessCount}` },
              ]}
            />
          </div>
        )}

        {/* Students */}
        {!students ? (
          <LoadingScreen label="Loading students…" />
        ) : shown.length === 0 ? (
          <EmptyState
            icon={<UsersIcon size={22} />}
            title={term ? "No matches" : students.length === 0 ? "No enrolled students" : "Nobody here"}
            body={
              term
                ? "No enrolled student matches that name or email."
                : students.length === 0
                  ? "Only students actively enrolled in a course are listed."
                  : status === "with"
                    ? "Nobody in this list has access yet."
                    : "Everyone in this list already has access."
            }
          />
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((s) => {
              const on = selected.has(s.id);
              const used = s.attemptsUsed >= s.attemptsAllowed && s.hasAccess;
              return (
                <li
                  key={s.id}
                  onClick={() => toggle(s)}
                  className={cx("group flex cursor-pointer items-center gap-3 px-4 py-3 sm:gap-4 sm:px-5 transition-colors duration-150", on ? "bg-accent-soft/60" : "hover:bg-surface-2/70")}
                >
                  <Checkbox checked={on} onChange={() => toggle(s)} label={`Select ${s.name}`} />
                  <span className="hidden sm:block">
                    <Avatar name={s.name} size={36} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium tracking-[-0.01em]">{s.name}</p>
                    <p className="truncate text-[13px] text-muted">{s.email}</p>
                  </div>
                  {!courseId && s.courses.length > 0 && (
                    <div className="hidden w-[220px] shrink-0 lg:block" title={s.courses.map((c) => c.title).join("\n")}>
                      <p className="truncate text-[13px] text-muted">{s.courses[0]!.title}</p>
                      {s.courses.length > 1 && <p className="text-[12px] text-subtle">+{s.courses.length - 1} more</p>}
                    </div>
                  )}
                  <div className="shrink-0 text-right sm:w-[132px]">
                    {s.hasAccess ? (
                      <>
                        <span className={cx("inline-flex items-center gap-1.5 text-[13px] font-medium", used ? "text-muted" : "text-ok")}>
                          <span className={cx("size-1.5 rounded-full", used ? "bg-subtle" : "bg-ok")} />
                          {used ? "Attempts used" : "Has access"}
                        </span>
                        <p className="text-[12px] text-subtle tabular-nums">
                          {s.attemptsUsed} of {s.attemptsAllowed} used
                        </p>
                      </>
                    ) : (
                      <>
                        <span className="text-[13px] text-subtle group-hover:hidden">No access</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onGrant({ courseIds: [], userIds: [s.id], title: s.name, detail: s.email });
                          }}
                          className="focus-ring hidden rounded-full px-2.5 py-1 text-[13px] font-medium text-accent group-hover:inline-block hover:bg-accent-soft focus-visible:inline-block"
                        >
                          Give access
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {students && shown.length > 0 && students.length < total && (
          <p className="border-t border-line px-5 py-3 text-[12px] text-muted">
            Showing the first {students.length} of {total}. Search or pick a course to narrow the list.
          </p>
        )}
      </Card>

      {/* Floating selection bar: rises from the bottom edge, stays out of the list's way. */}
      {selected.size > 0 && !dialogOpen && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4 md:pl-[248px]">
          <div className="animate-rise material pointer-events-auto flex items-center gap-2 rounded-full py-2 pr-2 pl-5 shadow-[var(--shadow-lg)] ring-1 ring-line">
            <p className="mr-2 text-[14px] whitespace-nowrap">
              <span className="font-semibold tabular-nums">{selected.size}</span> selected
            </p>
            <Button size="sm" variant="plain" onClick={() => setSelected(new Map())}>
              Clear
            </Button>
            <Button size="sm" onClick={grantSelected}>
              Give access
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

// ── Has access ─────────────────────────────────────────────────────────────

function WithAccess({
  exam,
  allowances,
  onAllowances,
  onGrant,
  onChanged,
  onError,
  onBrowse,
}: {
  exam: AdminExamDetail;
  allowances: Allowance[] | null;
  onAllowances: (a: Allowance[]) => void;
  onGrant: (t: GrantTarget) => void;
  onChanged: (m: string) => void;
  onError: (m: string) => void;
  onBrowse: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Allowance | null>(null);

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (allowances ?? []).filter((a) => !q || a.userName.toLowerCase().includes(q) || a.userEmail.toLowerCase().includes(q));
  }, [allowances, filter]);

  async function run(a: Allowance, fn: () => Promise<{ allowances: Allowance[] }>, message: string) {
    setBusy(a.userId);
    try {
      const d = await fn();
      onAllowances(d.allowances);
      onChanged(message);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const reset = (a: Allowance) =>
    run(
      a,
      () => api(`/api/admin/exams/${exam.id}/allowances`, { method: "POST", json: { userId: a.userId, set: 0 } }),
      `Removed extra attempts for ${a.userName}.`,
    );
  const revoke = (a: Allowance) =>
    run(
      a,
      () => api(`/api/admin/exams/${exam.id}/access?userId=${encodeURIComponent(a.userId)}`, { method: "DELETE" }),
      `${a.userName} no longer has access.`,
    );

  if (!allowances) return <Card><LoadingScreen /></Card>;

  if (allowances.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<UsersIcon size={22} />}
          title="Nobody has access yet"
          body="Until you give access, no student can take this exam."
          action={<Button onClick={onBrowse}>Give access</Button>}
        />
      </Card>
    );
  }

  return (
    <>
      {/* No overflow clipping here: row menus must be able to hang below the last row. */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
          <div className="relative w-full sm:max-w-xs">
            <SearchIcon size={16} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-subtle" />
            <Input className="h-10 pl-10 text-[14px]" placeholder="Filter by name or email" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          <p className="text-[13px] text-muted">
            Each has the exam&apos;s {plural(exam.maxAttempts, "attempt")}, plus any extra.
          </p>
        </div>
        {rows.length === 0 ? (
          <EmptyState title="No matches" body="Nobody with access matches that name or email." />
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((a) => {
              const left = Math.max(0, a.attemptsAllowed - a.attemptsUsed);
              return (
                <li key={a.userId} className="flex items-center gap-3 px-4 py-3.5 sm:gap-4 sm:px-5">
                  <span className="hidden sm:block">
                    <Avatar name={a.userName} size={36} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium tracking-[-0.01em]">{a.userName}</p>
                    <p className="truncate text-[13px] text-muted">{a.userEmail}</p>
                  </div>
                  <div className="hidden w-[180px] shrink-0 sm:block">
                    <div className="flex items-baseline justify-between gap-2 text-[13px]">
                      <span className="text-muted tabular-nums">
                        {a.attemptsUsed} of {a.attemptsAllowed} used
                      </span>
                      {a.extraAttempts > 0 && <span className="text-[12px] font-medium text-accent tabular-nums">+{a.extraAttempts} extra</span>}
                    </div>
                    <Meter value={a.attemptsUsed} max={a.attemptsAllowed} tone={left === 0 ? "neutral" : "accent"} className="mt-1.5" />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy !== null}
                      onClick={() => onGrant({ courseIds: [], userIds: [a.userId], title: a.userName, detail: a.userEmail, defaultExtra: 1 })}
                    >
                      {busy === a.userId ? <Spinner /> : <PlusIcon size={14} />} Attempt
                    </Button>
                    <RowMenu
                      label={`More for ${a.userName}`}
                      items={[
                        { label: `Remove ${plural(a.extraAttempts, "extra attempt")}`, onSelect: () => void reset(a), hidden: a.extraAttempts === 0 },
                        { label: "Remove access…", onSelect: () => setConfirm(a), danger: true },
                      ]}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Sheet
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={`Remove access for ${confirm?.userName ?? ""}?`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const a = confirm;
                setConfirm(null);
                if (a) void revoke(a);
              }}
            >
              Remove access
            </Button>
          </>
        }
      >
        <p>They won&apos;t be able to start this exam. Their past attempts and results stay on record, and you can give access again at any time.</p>
      </Sheet>
    </>
  );
}

