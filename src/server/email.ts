import { z } from "zod";

export type Email = { to: string; subject: string; text: string; html: string; idempotencyKey: string };
/** Resolves with the provider's id. A `EmailRejected` was certainly not sent; any other error leaves that open. */
export type SendEmail = (email: Email) => Promise<string>;

export class EmailRejected extends Error {}

/** Resend over HTTPS. Null without both settings, so the app says that email is off instead of pretending to send. */
export function createEmailSender(env: Record<string, string | undefined> = process.env, request: typeof fetch = fetch): SendEmail | null {
  const apiKey = env.RESEND_API_KEY?.trim(), from = env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) {
    if (env.NODE_ENV === "production" || env.EMAIL_LOG !== "1") return null;
    return async ({ to, subject, text }) => {
      console.log(`[EMAIL_LOG] to ${to}\n${subject}\n${text}`);
      return "logged";
    };
  }
  return async ({ to, subject, text, html, idempotencyKey }) => {
    const response = await request("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    // 409 means the same key is still being handled: that one may well arrive.
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 409) throw new EmailRejected(`Resend refused the email (${response.status}).`);
    if (!response.ok) throw new Error(`Resend did not confirm the email (${response.status}).`);
    return z.object({ id: z.string().min(1) }).parse(await response.json()).id;
  };
}
