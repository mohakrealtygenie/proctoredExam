import "server-only";

import { sebRequired } from "./seb";

/**
 * Exam invitations through Resend (https://resend.com/docs/api-reference/emails/send-batch-emails).
 * Uses the HTTP API directly, so there is no SDK dependency. Each recipient gets
 * their own email (never a shared To/Cc list), sent in batches of up to 100.
 */

const RESEND_BATCH_URL = "https://api.resend.com/emails/batch";
const BATCH_SIZE = 100;
// Resend's default limit is 2 requests per second per team.
const PAUSE_BETWEEN_BATCHES_MS = 600;

export interface InviteExam {
  code: string;
  title: string;
  subtitle: string | null;
  durationMinutes: number;
  questionCount: number;
  strictFocus: boolean;
  opensAt: Date | null;
  closesAt: Date | null;
}

export interface InviteRecipient {
  email: string;
  firstName: string;
  attemptsLeft: number;
}

export interface SendResult {
  sent: number;
  failed: number;
  error: string | null;
}

/** Exposed for previews and tests. */
export function renderExamInvite(exam: InviteExam, to: InviteRecipient, link: string) {
  return render(exam, to, link);
}

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function formatWhen(date: Date): string {
  const timeZone = process.env.PROCTOR_TIMEZONE || "Asia/Kolkata";
  // dateStyle/timeStyle cannot be combined with timeZoneName, so spell the fields out.
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
    timeZoneName: "short",
  }).format(date);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

const SEB_DOWNLOAD = "https://safeexambrowser.org/download_en.html";

function beforeYouStart(): string[] {
  if (!sebRequired()) {
    return [
      "Use a laptop or desktop computer with Google Chrome or Microsoft Edge.",
      "Check that your webcam and microphone work. You will be asked to allow access to both.",
      "Sit alone in a quiet, well-lit room. Keep your phone, notes and books away from your desk.",
      "Use a stable internet connection and keep your charger plugged in.",
    ];
  }
  return [
    `Install Safe Exam Browser (free, Windows or macOS) from ${SEB_DOWNLOAD}. The exam only opens in Safe Exam Browser. Phones, tablets and Chromebooks cannot be used.`,
    "Use a laptop or desktop with a working webcam and its built-in microphone. Disconnect earbuds, headphones and any extra monitors.",
    "Quit every other app before you start, including messaging, music, screen sharing and screen recording apps. Safe Exam Browser will ask you to close them.",
    "Sit alone in a quiet, well-lit room. Keep your phone, books and notes off your desk and out of reach.",
    "Use a stable internet connection and keep your charger plugged in.",
  ];
}

function howToOpen(): string[] {
  return [
    "Open the exam link above. It opens the exam page in your normal browser.",
    "On that page, click “Open in Safe Exam Browser” and allow your browser to open the app.",
    "Safe Exam Browser fills your screen. Sign in with your LMS email and password and open the exam.",
    "Complete the system check (camera, microphone, desk check), then start.",
  ];
}

function duringTheExam(exam: InviteExam): string[] {
  if (!sebRequired()) {
    return [
      exam.strictFocus
        ? "The exam runs in full screen. If you exit full screen, switch tabs or minimise the window, your exam is submitted immediately."
        : "The exam runs in full screen. If you exit full screen or switch tabs, your exam is submitted immediately.",
      "Do not close or refresh the page. Doing so ends your attempt.",
      "Your camera, microphone and screen activity are monitored for the whole exam.",
      "Your answers are saved as you go, and the exam is submitted automatically when time runs out.",
    ];
  }
  return [
    "Safe Exam Browser locks your computer: you cannot switch apps, open tabs, take screenshots, or share or record your screen.",
    "Quitting Safe Exam Browser or closing the exam page submits your exam immediately.",
    "Your camera and microphone stay on. Phones, other screens, books, notes, earbuds and headphones are detected and reported.",
    "Stay in view of the camera and do not talk. Nobody else may be in the room.",
    "Your answers are saved as you go, and the exam is submitted automatically when time runs out.",
  ];
}

/** The display name in EMAIL_FROM ("Vipin Garg <no-reply@…>"), used to sign the email. */
function senderName(): string {
  const match = /^\s*"?([^"<]+?)"?\s*</.exec(process.env.EMAIL_FROM ?? "");
  return match?.[1]?.trim() || "The exam team";
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const TEXT = "#1f2328";
const MUTED = "#6a737d";
const RULE = "#e6e8eb";
const BRAND = "#10225c";

function render(exam: InviteExam, to: InviteRecipient, link: string): { subject: string; html: string; text: string } {
  const e = escapeHtml;
  const signer = senderName();
  const subject = `${exam.title}: your exam link`;
  const greeting = to.firstName ? `Hi ${to.firstName},` : "Hello,";
  const intro = `You can now take the ${exam.title} exam. It is a proctored exam, so please read the instructions below before you start.`;
  const attemptsLine =
    to.attemptsLeft === 1
      ? "You have one attempt. Once you start, it cannot be paused or restarted."
      : `You have ${to.attemptsLeft} attempts. Each attempt counts as soon as you start it, and none can be paused or restarted.`;

  const details: [string, string][] = [
    ["Exam", exam.title],
    ["Duration", plural(exam.durationMinutes, "minute")],
    ["Questions", String(exam.questionCount)],
    ["Attempts", String(to.attemptsLeft)],
  ];
  if (exam.opensAt) details.push(["Opens", formatWhen(exam.opensAt)]);
  if (exam.closesAt) details.push(["Closes", formatWhen(exam.closesAt)]);
  const before = beforeYouStart();
  const during = duringTheExam(exam);
  const seb = sebRequired();
  const open = seb ? howToOpen() : [];

  const text = [
    greeting,
    "",
    intro,
    "",
    ...details.map(([k, v]) => `${k}: ${v}`),
    "",
    `Open the exam: ${link}`,
    "Sign in with your LMS email and password.",
    "",
    "Before you start",
    ...before.map((r, i) => `${i + 1}. ${r}`),
    "",
    ...(seb ? ["How to open the exam", ...open.map((r, i) => `${i + 1}. ${r}`), ""] : []),
    "During the exam",
    ...during.map((r, i) => `${i + 1}. ${r}`),
    "",
    attemptsLine,
    "",
    "Best regards,",
    signer,
    "",
    "You received this email because you were given access to this exam. If you were not expecting it, please contact your instructor.",
  ].join("\n");

  const p = (html: string, extra = "") => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${TEXT};${extra}">${html}</p>`;
  const heading = (t: string) => `<p style="margin:28px 0 8px;font-size:15px;line-height:1.4;font-weight:600;color:${TEXT}">${e(t)}</p>`;
  const list = (items: string[]) =>
    `<ol style="margin:0;padding:0 0 0 20px;font-size:15px;line-height:1.6;color:${TEXT}">${items.map((r) => `<li style="margin:0 0 6px;padding-left:4px">${e(r)}</li>`).join("")}</ol>`;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:${FONT};color:${TEXT}">
<div style="display:none;max-height:0;overflow:hidden">${e(`${exam.durationMinutes} minutes, ${exam.questionCount} questions. Please read the instructions before you start.`)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff">
<tr><td align="center" style="padding:40px 20px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding:0 0 20px;border-bottom:1px solid ${RULE}">
<span style="font-size:16px;font-weight:700;color:${BRAND}">Vipin Garg</span>
<span style="font-size:14px;color:${MUTED}">&nbsp;&middot;&nbsp;Proctored Exams</span>
</td></tr>
<tr><td style="padding:28px 0 0">
${p(e(greeting))}
${p(e(intro))}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 24px;font-size:15px;line-height:1.6">
${details.map(([k, v]) => `<tr><td style="padding:2px 24px 2px 0;color:${MUTED};white-space:nowrap;vertical-align:top">${e(k)}</td><td style="padding:2px 0;color:${TEXT}">${e(v)}</td></tr>`).join("\n")}
</table>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 12px"><tr><td style="border-radius:6px;background:${BRAND}">
<a href="${e(link)}" style="display:inline-block;padding:11px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px">${seb ? "Open the exam" : "Start the exam"}</a>
</td></tr></table>
${p("Sign in with your LMS email and password.", `font-size:14px;color:${MUTED}`)}
${seb ? p(`This exam must be taken in <strong>Safe Exam Browser</strong>. <a href="${SEB_DOWNLOAD}" style="color:${BRAND}">Download it here</a> before exam day.`, "margin-top:20px") : ""}
${heading("Before you start")}
${list(before)}
${seb ? heading("How to open the exam") + list(open) : ""}
${heading("During the exam")}
${list(during)}
<p style="margin:24px 0 0;font-size:15px;line-height:1.6;color:${TEXT}"><strong>${e(attemptsLine)}</strong></p>
<p style="margin:28px 0 0;font-size:15px;line-height:1.6;color:${TEXT}">Best regards,<br>${e(signer)}</p>
</td></tr>
<tr><td style="padding:32px 0 0">
<p style="margin:0 0 8px;padding-top:20px;border-top:1px solid ${RULE};font-size:12px;line-height:1.6;color:${MUTED}">If the button does not work, copy this link into your browser:<br><a href="${e(link)}" style="color:${MUTED};word-break:break-all">${e(link)}</a></p>
<p style="margin:0;font-size:12px;line-height:1.6;color:${MUTED}">You received this email because you were given access to this exam. If you were not expecting it, please contact your instructor.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;

  return { subject, html, text };
}

/** Sends one personal invitation per recipient. Never throws; reports what was sent. */
export async function sendExamInvites(exam: InviteExam, recipients: InviteRecipient[], link: string): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    return { sent: 0, failed: recipients.length, error: "Email is not set up: RESEND_API_KEY and EMAIL_FROM are missing." };
  }
  let sent = 0;
  let failed = 0;
  let error: string | null = null;
  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    if (i > 0) await new Promise((r) => setTimeout(r, PAUSE_BETWEEN_BATCHES_MS));
    const batch = recipients.slice(i, i + BATCH_SIZE);
    const payload = batch.map((to) => {
      const { subject, html, text } = render(exam, to, link);
      // A unique X-Entity-Ref-ID stops Gmail from collapsing repeat invites into one thread.
      return { from, to: [to.email], subject, html, text, headers: { "X-Entity-Ref-ID": crypto.randomUUID() } };
    });
    try {
      const res = await fetch(RESEND_BATCH_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        sent += batch.length;
      } else {
        failed += batch.length;
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        error = body?.message ?? `Resend returned ${res.status}.`;
        console.error("[proctor] Resend batch failed", res.status, error);
      }
    } catch (e) {
      failed += batch.length;
      error = "Could not reach the email service.";
      console.error("[proctor] Resend request failed", e);
    }
  }
  return { sent, failed, error };
}
