import type { NextRequest } from "next/server";

import { grantAccess, listCoursesForExam, listEnrolledStudents, revokeAccess } from "@/lib/server/access";
import { requireAdmin } from "@/lib/server/auth";
import { assertSameOrigin, clientIp, handler, isUuid, json, readJson, requireUuid } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/rate-limit";
import { listAllowances } from "@/lib/server/results";

/** Courses (batches) and their actively enrolled students, with each student's access to this exam. */
export const GET = handler(async (req: NextRequest, ctx: RouteContext<"/api/admin/exams/[id]/access">) => {
  const admin = await requireAdmin(req);
  rateLimit(`admin-search:${admin.id}`, 3, 15);
  const id = requireUuid((await ctx.params).id, "exam");
  const params = req.nextUrl.searchParams;
  const course = params.get("course");
  const courseId = course && isUuid(course) ? course.toLowerCase() : null;
  const [courses, { students, total }] = await Promise.all([
    listCoursesForExam(id),
    listEnrolledStudents(id, { courseId, q: params.get("q") ?? "" }),
  ]);
  return json({ courses, students, total });
});

/** Give access: { courseIds, userIds, extraAttempts, notify }. */
export const POST = handler(async (req: NextRequest, ctx: RouteContext<"/api/admin/exams/[id]/access">) => {
  assertSameOrigin(req);
  const admin = await requireAdmin(req);
  rateLimit(`admin-write:${admin.id}`, 1, 20);
  const id = requireUuid((await ctx.params).id, "exam");
  // assertSameOrigin has checked this Origin; it is the address students reach the app on.
  const origin = req.headers.get("origin") ?? req.nextUrl.origin;
  const summary = await grantAccess(admin, id, await readJson(req, 256 * 1024), { ip: clientIp(req), origin });
  return json({ summary, allowances: await listAllowances(id) });
});

/** Take access away: ?userId=… */
export const DELETE = handler(async (req: NextRequest, ctx: RouteContext<"/api/admin/exams/[id]/access">) => {
  assertSameOrigin(req);
  const admin = await requireAdmin(req);
  rateLimit(`admin-write:${admin.id}`, 1, 20);
  const id = requireUuid((await ctx.params).id, "exam");
  const userId = requireUuid(req.nextUrl.searchParams.get("userId"), "student");
  await revokeAccess(admin, id, userId, clientIp(req));
  return json({ allowances: await listAllowances(id) });
});
