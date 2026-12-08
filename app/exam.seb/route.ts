import type { NextRequest } from "next/server";

import { publicOrigin, sebSettingsFile } from "@/lib/server/seb";

/**
 * The Safe Exam Browser settings file. Students open it through
 * sebs://<host>/exam.seb (or seb:// over plain http), which starts SEB with
 * these settings and loads the exam portal.
 */
export function GET(req: NextRequest): Response {
  const origin = publicOrigin(req.nextUrl.origin);
  return new Response(sebSettingsFile(origin), {
    headers: {
      "content-type": "application/seb",
      "content-disposition": 'attachment; filename="exam.seb"',
      "cache-control": "no-store",
    },
  });
}
