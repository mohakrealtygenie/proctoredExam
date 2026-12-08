"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { formatPercent } from "@/lib/format";
import type { AdminExamDetail, ExamSettings, ExamStatus } from "@/lib/exam-types";

import { api, errorMessage } from "../api";
import { DownloadIcon, LinkIcon } from "../icons";
import { Badge, Button, Card, LoadingScreen, Notice, Segmented, Sheet, Spinner, Stat, buttonClasses } from "../ui";
import { AdminPage } from "./admin-shell";
import { ExamSettingsForm, QuestionReview, settingsErrors } from "./exam-form";
import { AccessPanel } from "./grant-access";
import { EXAM_STATUS } from "./labels";
import { ResultsPanel } from "./results-panel";

type Tab = "results" | "questions" | "settings" | "access";

function settingsOf(e: AdminExamDetail): ExamSettings {
  return {
    code: e.code,
    title: e.title,
    subtitle: e.subtitle,
    description: e.description,
    instructions: e.instructions,
    status: e.status,
    durationMinutes: e.durationMinutes,
    maxAttempts: e.maxAttempts,
    passPercent: e.passPercent,
    shuffleQuestions: e.shuffleQuestions,
    shuffleOptions: e.shuffleOptions,
    strictFocus: e.strictFocus,
    opensAt: e.opensAt,
    closesAt: e.closesAt,
  };
}

export function ExamDetail({ id }: { id: string }) {
  const router = useRouter();
  const [exam, setExam] = useState<AdminExamDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("results");
  const [busy, setBusy] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<{ exam: AdminExamDetail }>(`/api/admin/exams/${id}`)
      .then(({ exam: e }) => !cancelled && setExam(e))
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 3500);
    return () => window.clearTimeout(t);
  }, [flash]);

  async function patch(body: Record<string, unknown>, message: string) {
    setBusy(message);
    try {
      const { exam: e } = await api<{ exam: AdminExamDetail }>(`/api/admin/exams/${id}`, { method: "PATCH", json: body });
      setExam(e);
      setFlash(message);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy("delete");
    try {
      await api(`/api/admin/exams/${id}`, { method: "DELETE" });
      router.push("/admin/exams");
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
      setConfirmDelete(false);
    }
  }

  if (!exam) {
    return (
      <AdminPage title="Exam" back={{ href: "/admin/exams", label: "Exams" }}>
        {error ? <Notice>{error}</Notice> : <LoadingScreen />}
      </AdminPage>
    );
  }

  const status = EXAM_STATUS[exam.status];
  const setStatus = (s: ExamStatus, message: string) => void patch({ status: s }, message);
  const link = typeof window === "undefined" ? `/exam/${exam.code}` : `${window.location.origin}/exam/${exam.code}`;

  return (
    <AdminPage
      back={{ href: "/admin/exams", label: "Exams" }}
      title={exam.title}
      subtitle={
        <span className="flex flex-wrap items-center gap-2">
          <Badge tone={status.tone}>{status.label}</Badge>
          <span className="font-mono text-[13px]">{exam.code}</span>
          <span aria-hidden>·</span>
          <span>
            {exam.questionCount} questions · {exam.durationMinutes} min · {exam.maxAttempts} attempt{exam.maxAttempts === 1 ? "" : "s"}
          </span>
        </span>
      }
      actions={
        <>
          <Button
            variant="secondary"
            onClick={() => {
              void navigator.clipboard?.writeText(link).then(() => setFlash("Exam link copied."));
            }}
          >
            <LinkIcon size={16} /> Copy link
          </Button>
          <a href={`/api/admin/exams/${id}/results?format=csv`} className={buttonClasses("secondary")}>
            <DownloadIcon size={16} /> Export CSV
          </a>
          {exam.status === "published" ? (
            <Button variant="secondary" onClick={() => setStatus("closed", "Exam closed to new attempts.")} disabled={busy !== null}>
              Close exam
            </Button>
          ) : exam.status !== "archived" ? (
            <Button onClick={() => setStatus("published", "Exam published.")} disabled={busy !== null || exam.questionCount === 0}>
              {busy === "Exam published." && <Spinner />} Publish
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => setStatus("draft", "Exam restored as a draft.")} disabled={busy !== null}>
              Restore
            </Button>
          )}
        </>
      }
    >
      {error && (
        <Notice className="mb-4">
          {error}{" "}
          <button type="button" className="underline" onClick={() => setError(null)}>
            Dismiss
          </button>
        </Notice>
      )}
      {flash && (
        <Notice tone="ok" className="mb-4">
          {flash}
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Attempts" value={exam.stats.attempts} detail={`${exam.stats.candidates} candidates`} />
        <Stat label="Completed" value={exam.stats.completed} detail={exam.stats.active > 0 ? `${exam.stats.active} in progress` : "None in progress"} />
        <Stat label="Average score" value={formatPercent(exam.stats.averagePercent)} />
        <Stat label="Pass rate" value={exam.passPercent === null ? "—" : formatPercent(exam.stats.passRate)} detail={exam.passPercent === null ? "No pass mark" : `Pass mark ${exam.passPercent}%`} />
        <Stat label="Flagged" value={exam.stats.flagged} tone={exam.stats.flagged > 0 ? "warn" : undefined} detail="Attempts with violations" />
      </div>

      <div className="mt-8 mb-5">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: "results", label: "Results" },
            { value: "questions", label: "Questions" },
            { value: "settings", label: "Settings" },
            { value: "access", label: "Access" },
          ]}
        />
      </div>

      {tab === "results" && <ResultsPanel exam={exam} onGranted={(m) => setFlash(m)} />}
      {tab === "questions" && <QuestionsPanel exam={exam} onSave={(questions) => patch({ questions }, "Answer key updated.")} />}
      {tab === "settings" && (
        <SettingsPanel
          exam={exam}
          busy={busy !== null}
          onSave={(s) => patch({ ...s }, "Settings saved.")}
          onArchive={() => setStatus("archived", "Exam archived.")}
          onDelete={() => setConfirmDelete(true)}
        />
      )}
      {tab === "access" && <AccessPanel exam={exam} onChanged={(m) => setFlash(m)} />}

      <Sheet
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete this exam?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void remove()} disabled={busy === "delete"}>
              {busy === "delete" && <Spinner />} Delete exam
            </Button>
          </>
        }
      >
        <p>
          “{exam.title}” and its {exam.questionCount} questions will be permanently deleted. This can&apos;t be undone. Exams with attempts can only be
          archived.
        </p>
      </Sheet>
    </AdminPage>
  );
}

// ── Questions ───────────────────────────────────────────────────────────────

function QuestionsPanel({ exam, onSave }: { exam: AdminExamDetail; onSave: (questions: AdminExamDetail["questions"]) => Promise<boolean> }) {
  const [questions, setQuestions] = useState(exam.questions);
  const [saving, setSaving] = useState(false);
  const dirty = questions.some((q, i) => q.answer !== exam.questions[i]?.answer);

  return (
    <div className="max-w-[860px]">
      {exam.locked ? (
        <Notice tone="neutral" className="mb-4">
          Candidates have taken this exam, so questions and answers are locked to keep results consistent.
        </Notice>
      ) : (
        dirty && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-[14px] bg-accent-soft px-4 py-3">
            <p className="text-[14px] text-accent">You changed the answer key.</p>
            <div className="flex gap-2">
              <Button variant="plain" size="sm" onClick={() => setQuestions(exam.questions)} disabled={saving}>
                Discard
              </Button>
              <Button
                size="sm"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  await onSave(questions);
                  setSaving(false);
                }}
              >
                {saving && <Spinner />} Save answer key
              </Button>
            </div>
          </div>
        )
      )}
      <QuestionReview
        questions={questions}
        editable={!exam.locked}
        onSetAnswer={(index, key) => setQuestions((qs) => qs.map((q, i) => (i === index ? { ...q, answer: key } : q)))}
      />
    </div>
  );
}

// ── Settings ────────────────────────────────────────────────────────────────

function SettingsPanel({
  exam,
  busy,
  onSave,
  onArchive,
  onDelete,
}: {
  exam: AdminExamDetail;
  busy: boolean;
  onSave: (settings: ExamSettings) => Promise<boolean>;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const [value, setValue] = useState<ExamSettings>(() => settingsOf(exam));
  const [tried, setTried] = useState(false);
  const original = settingsOf(exam);
  const dirty = JSON.stringify(value) !== JSON.stringify(original);
  const hasErrors = Object.keys(settingsErrors(value)).length > 0;

  return (
    <div className="max-w-[720px] space-y-4">
      <ExamSettingsForm value={value} onChange={(patch) => setValue((v) => ({ ...v, ...patch }))} codeLocked={exam.locked} showErrors={tried} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={!dirty || busy} onClick={() => setValue(original)}>
          Reset
        </Button>
        <Button
          disabled={!dirty || busy}
          onClick={() => {
            setTried(true);
            if (!hasErrors) void onSave(value);
          }}
        >
          {busy && <Spinner />} Save settings
        </Button>
      </div>
      <Card className="p-5">
        <p className="text-headline">Remove exam</p>
        <p className="mt-1 text-[14px] text-muted">
          Archiving hides the exam from candidates and keeps every result. Deleting is only possible before anyone has started it.
        </p>
        <div className="mt-4 flex gap-2">
          <Button variant="secondary" onClick={onArchive} disabled={busy || exam.status === "archived"}>
            Archive
          </Button>
          <Button variant="danger-plain" onClick={onDelete} disabled={busy || exam.locked}>
            Delete…
          </Button>
        </div>
      </Card>
    </div>
  );
}
