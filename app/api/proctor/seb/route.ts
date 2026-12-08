import type { NextRequest } from "next/server";

import { requireUser } from "@/lib/server/auth";
import { assertSameOrigin, handler, isRecord, json, readJson } from "@/lib/server/http";
import { parseSebProof, sebRequired, verifySeb } from "@/lib/server/seb";

/** System-check preflight: is this page running in Safe Exam Browser with our settings? */
export const POST = handler(async (req: NextRequest) => {
  assertSameOrigin(req);
  await requireUser(req);
  const body = await readJson(req, 8 * 1024);
  const proof = parseSebProof(isRecord(body) ? body.seb : null);
  const required = sebRequired();
  const verdict = verifySeb(proof, req.headers, req.url, req.headers.get("origin") ?? "");
  return json({ required, ok: verdict.ok, code: verdict.code ?? null, message: verdict.message ?? null });
});
