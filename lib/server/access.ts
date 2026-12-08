import "server-only";

import type { CourseLite, EnrolledStudent, GrantSummary } from "@/lib/exam-types";

import { audit } from "./audit";
import type { AuthUser } from "./auth";
import { query, queryOne, tx } from "./db";
import { sendExamInvites, type InviteRecipient } from "./email";
import type { ExamRow } from "./exams";
import { HttpError, isRecord, isUuid } from "./http";

/**
 * Exam access by LMS course. Students are found through their enrollments
 * (public.courses / public.enrollments, read only), so admins only ever see
 * students who are actively enrolled in a course, never every LMS user.
 *
 * Access itself is a row in proctor.attempt_allowances: without one a student
 * cannot start the exam (see attemptCounts in exams.ts).
 */

/** An enrollment that currently gives the student their course. */
const ACTIVE_ENROLLMENT = `
  c.deleted_at IS NULL
  AND en.status = 'active'
  AND (en.expires_at IS NULL OR en.expires_at > now())
  AND u.is_active AND u.deleted_at IS NULL`;

const MAX_STUDENTS_LISTED = 1000;
const MAX_TARGETS = 5000;

export async function listCoursesForExam(examId: string): Promise<CourseLite[]> {
  const rows = await query<{
    id: string;
    title: string;
    batch_number: number;
    batch_count: number;
    status: string;
    students: number;
    granted: number;
  }>(
    `SELECT c.id, c.title, c.batch_number, c.status,
            (SELECT count(*)::int FROM public.courses b WHERE b.batch_group_id = c.batch_group_id AND b.deleted_at IS NULL) AS batch_count,
            count(DISTINCT u.id)::int AS students,
            count(DISTINCT a.user_id)::int AS granted
       FROM public.courses c
       LEFT JOIN public.enrollments en ON en.course_id = c.id
             AND en.status = 'active' AND (en.expires_at IS NULL OR en.expires_at > now())
       LEFT JOIN public.users u ON u.id = en.user_id AND u.is_active AND u.deleted_at IS NULL
       LEFT JOIN proctor.attempt_allowances a ON a.exam_id = $1 AND a.user_id = u.id
      WHERE c.deleted_at IS NULL
      GROUP BY c.id
      ORDER BY (count(DISTINCT u.id) = 0), lower(c.title), c.batch_number`,
    [examId],
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    batchNumber: r.batch_number,
    batchCount: r.batch_count,
    status: r.status,
    studentCount: r.students,
    grantedCount: r.granted,
  }));
}

/** Students enrolled in `courseId` (or in any course), with their access to the exam. */
export async function listEnrolledStudents(
  examId: string,
  opts: { courseId: string | null; q: string },
): Promise<{ students: EnrolledStudent[]; total: number }> {
  const term = opts.q.trim().toLowerCase().slice(0, 100);
  const like = term ? `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : "";
  const rows = await query<{
    id: string;
    first_name: string | null;
    last_name: string | null;
    email: string;
    courses: { id: string; title: string; batchNumber: number }[];
    has_access: boolean;
    allowed: number;
    used: number;
    total: number;
  }>(
    `SELECT u.id, u.first_name, u.last_name, u.email,
            json_agg(DISTINCT jsonb_build_object('id', c.id, 'title', c.title, 'batchNumber', c.batch_number)) AS courses,
            (a.user_id IS NOT NULL) AS has_access,
            CASE WHEN a.user_id IS NULL THEN 0 ELSE ex.max_attempts + a.extra_attempts END::int AS allowed,
            (SELECT count(*)::int FROM proctor.sessions s WHERE s.exam_id = ex.id AND s.user_id = u.id) AS used,
            count(*) OVER ()::int AS total
       FROM proctor.exams ex
       JOIN public.enrollments en ON true
       JOIN public.courses c ON c.id = en.course_id
       JOIN public.users u ON u.id = en.user_id
       LEFT JOIN proctor.attempt_allowances a ON a.exam_id = ex.id AND a.user_id = u.id
      WHERE ex.id = $1
        AND ${ACTIVE_ENROLLMENT}
        AND ($2::uuid IS NULL OR c.id = $2::uuid)
        AND ($3 = '' OR lower(u.email) LIKE $3 OR lower(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) LIKE $3)
      GROUP BY u.id, u.first_name, u.last_name, u.email, a.user_id, a.extra_attempts, ex.id, ex.max_attempts
      ORDER BY lower(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), lower(u.email)
      LIMIT ${MAX_STUDENTS_LISTED}`,
    [examId, opts.courseId, like],
  );
  return {
    total: rows[0]?.total ?? 0,
    students: rows.map((r) => ({
      id: r.id,
      name: `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim() || r.email,
      email: r.email,
      courses: r.courses,
      hasAccess: r.has_access,
      attemptsUsed: r.used,
      attemptsAllowed: r.allowed,
    })),
  };
}

function uuidList(value: unknown, what: string, max: number): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max || !value.every(isUuid)) {
    throw new HttpError(400, "invalid_body", `${what} must be a list of at most ${max} ids.`);
  }
  return [...new Set(value.map((v) => (v as string).toLowerCase()))];
}

/**
 * Gives every active student of `courseIds`, plus each of `userIds`, access to
 * the exam, adding `extraAttempts` on top. With `notify`, each student who has
 * an attempt left is emailed the exam link and rules (after the grant commits).
 */
export async function grantAccess(
  admin: AuthUser,
  examId: string,
  body: unknown,
  meta: { ip: string; origin: string },
): Promise<GrantSummary> {
  if (!isRecord(body)) throw new HttpError(400, "invalid_body", "Expected an object.");
  const courseIds = uuidList(body.courseIds, "courseIds", 200);
  const userIds = uuidList(body.userIds, "userIds", MAX_TARGETS);
  const extra = body.extraAttempts ?? 0;
  if (typeof extra !== "number" || !Number.isInteger(extra) || extra < 0 || extra > 10) {
    throw new HttpError(400, "invalid_body", "Extra attempts must be between 0 and 10.");
  }
  if (typeof body.notify !== "boolean") throw new HttpError(400, "invalid_body", "Choose whether to email the students.");
  const notify = body.notify;
  if (courseIds.length === 0 && userIds.length === 0) throw new HttpError(400, "invalid_body", "Choose a course or at least one student.");

  const result = await tx(async (db) => {
    const exam = await queryOne<ExamRow>("SELECT * FROM proctor.exams WHERE id = $1 FOR UPDATE", [examId], db);
    if (!exam) throw new HttpError(404, "not_found", "Exam not found.");
    if (exam.status === "archived") throw new HttpError(409, "exam_archived", "This exam is archived.");
    if (notify && exam.status !== "published") {
      throw new HttpError(409, "exam_not_published", "Publish the exam before emailing students, or grant access without email.");
    }

    // Students the admin may target: actively enrolled in a course, or (for one-by-one grants)
    // already holding access or attempts on this exam.
    const targets = await query<{ id: string; email: string; first_name: string | null }>(
      `SELECT DISTINCT u.id, u.email, u.first_name
         FROM public.users u
        WHERE u.is_active AND u.deleted_at IS NULL
          AND (
            EXISTS (SELECT 1 FROM public.enrollments en JOIN public.courses c ON c.id = en.course_id
                     WHERE en.user_id = u.id AND ${ACTIVE_ENROLLMENT}
                       AND (c.id = ANY($1::uuid[]) OR u.id = ANY($2::uuid[])))
            OR (u.id = ANY($2::uuid[]) AND (
                  EXISTS (SELECT 1 FROM proctor.attempt_allowances a WHERE a.exam_id = $3 AND a.user_id = u.id)
                  OR EXISTS (SELECT 1 FROM proctor.sessions s WHERE s.exam_id = $3 AND s.user_id = u.id)))
          )
        LIMIT ${MAX_TARGETS + 1}`,
      [courseIds, userIds, examId],
      db,
    );
    if (targets.length > MAX_TARGETS) throw new HttpError(400, "too_many", `Grant access to at most ${MAX_TARGETS} students at a time.`);
    if (targets.length === 0) throw new HttpError(400, "no_students", "None of the chosen students are actively enrolled in a course.");
    const targetIds = targets.map((t) => t.id);
    const skipped = userIds.filter((id) => !targetIds.includes(id)).length;

    const upserted = await query<{ user_id: string; inserted: boolean }>(
      `INSERT INTO proctor.attempt_allowances (exam_id, user_id, extra_attempts, note, updated_by, updated_at)
       SELECT $1, uid, $3, $4, $5, now() FROM unnest($2::uuid[]) AS uid
       ON CONFLICT (exam_id, user_id) DO UPDATE SET
         extra_attempts = LEAST(50, proctor.attempt_allowances.extra_attempts + $3),
         updated_by = $5, updated_at = now()
       RETURNING user_id, (xmax = 0) AS inserted`,
      [examId, targetIds, extra, courseIds.length > 0 ? "Granted by course" : null, admin.id],
      db,
    );
    const newlyGranted = upserted.filter((r) => r.inserted).length;

    const counts = await query<{ user_id: string; left: number }>(
      `SELECT a.user_id,
              (e.max_attempts + a.extra_attempts - (SELECT count(*) FROM proctor.sessions s WHERE s.exam_id = a.exam_id AND s.user_id = a.user_id))::int AS left
         FROM proctor.attempt_allowances a JOIN proctor.exams e ON e.id = a.exam_id
        WHERE a.exam_id = $1 AND a.user_id = ANY($2::uuid[])`,
      [examId, targetIds],
      db,
    );
    const left = new Map(counts.map((c) => [c.user_id, c.left]));

    await audit(
      admin,
      "access.grant",
      { type: "exam", id: examId },
      { courseIds, userCount: userIds.length, students: targets.length, newlyGranted, extraAttempts: extra, notify },
      meta.ip,
      db,
    );
    return { exam, targets, left, newlyGranted, skipped };
  });

  const { exam, targets, left, newlyGranted, skipped } = result;
  const recipients: InviteRecipient[] = targets
    .filter((t) => (left.get(t.id) ?? 0) > 0)
    .map((t) => ({ email: t.email, firstName: t.first_name?.trim() ?? "", attemptsLeft: left.get(t.id)! }));

  const summary: GrantSummary = {
    students: targets.length,
    newlyGranted,
    alreadyHadAccess: targets.length - newlyGranted,
    skipped,
    email: { requested: notify, sent: 0, failed: 0, withoutAttempts: targets.length - recipients.length, error: null },
  };

  if (notify && recipients.length > 0) {
    const base = (process.env.PROCTOR_PUBLIC_URL || meta.origin).replace(/\/+$/, "");
    const link = `${base}/exam/${encodeURIComponent(exam.code)}`;
    const sent = await sendExamInvites(
      {
        code: exam.code,
        title: exam.title,
        subtitle: exam.subtitle,
        durationMinutes: exam.duration_minutes,
        questionCount: exam.question_count,
        strictFocus: exam.strict_focus,
        opensAt: exam.opens_at,
        closesAt: exam.closes_at,
      },
      recipients,
      link,
    );
    summary.email.sent = sent.sent;
    summary.email.failed = sent.failed;
    summary.email.error = sent.error;
    await audit(admin, "access.notify", { type: "exam", id: examId }, { sent: sent.sent, failed: sent.failed, error: sent.error }, meta.ip);
  }
  return summary;
}

/** Takes a student's access away (their past attempts stay on record). */
export async function revokeAccess(admin: AuthUser, examId: string, userId: string, ip: string): Promise<void> {
  await tx(async (db) => {
    const row = await queryOne<{ user_id: string }>(
      "DELETE FROM proctor.attempt_allowances WHERE exam_id = $1 AND user_id = $2 RETURNING user_id",
      [examId, userId],
      db,
    );
    if (!row) throw new HttpError(404, "not_found", "That student does not have access.");
    await audit(admin, "access.revoke", { type: "exam", id: examId }, { userId }, ip, db);
  });
}
