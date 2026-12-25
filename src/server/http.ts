import { randomUUID } from "node:crypto";
import { ApiError } from "./errors";

const MAX_BODY_BYTES = 16 * 1024;

type Json = Record<string, unknown>;

export function requestId(request: Request): string {
  const incoming = request.headers.get("x-request-id");
  return incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
}

/** Success envelope: `{data, requestId}`. */
export function ok(data: unknown, rid: string, init: { status?: number; headers?: HeadersInit } = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify({ data, requestId: rid }), { status: init.status ?? 200, headers });
}

/** Error envelope: `{error:{code,message,fieldErrors?,currentVersion?,retryAt?,details?},requestId}`. */
export function fail(error: unknown, rid: string): Response {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  if (error instanceof ApiError) {
    const body = {
      error: {
        code: error.code,
        message: error.message,
        ...(error.extra.fieldErrors ? { fieldErrors: error.extra.fieldErrors } : {}),
        ...(error.extra.currentVersion !== undefined ? { currentVersion: error.extra.currentVersion } : {}),
        ...(error.extra.retryAt ? { retryAt: error.extra.retryAt } : {}),
        ...(error.extra.details !== undefined ? { details: error.extra.details } : {}),
      },
      requestId: rid,
    };
    return new Response(JSON.stringify(body), { status: error.status, headers });
  }
  // Unknown failures are logged server-side and never echoed to the client.
  console.error(`[${rid}]`, error);
  const body = { error: { code: "INTERNAL", message: "Terjadi kesalahan di server." }, requestId: rid };
  return new Response(JSON.stringify(body), { status: 500, headers });
}

/**
 * CSRF defence for cookie-authenticated writes. Browsers always attach `Origin` to cross-site POSTs, so a
 * present Origin must match this host; requests with no Origin come from non-browser clients and carry no ambient cookie risk.
 */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (origin === null) return;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new ApiError(403, "BAD_ORIGIN", "Origin permintaan tidak valid.");
  }
  if (originHost !== host) throw new ApiError(403, "BAD_ORIGIN", "Permintaan lintas situs ditolak.");
}

export async function readJson(request: Request): Promise<Json> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new ApiError(400, "INVALID_INPUT", "Isi permintaan terlalu besar.");
  if (text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(400, "INVALID_INPUT", "Isi permintaan bukan JSON yang valid.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ApiError(400, "INVALID_INPUT", "Isi permintaan harus berupa objek JSON.");
  }
  return parsed as Json;
}

/** Contract decision: the `Idempotency-Key` header wins; an `idempotencyKey` body field is accepted as a fallback. */
export function idempotencyKeyOf(request: Request, body: Json): unknown {
  return request.headers.get("idempotency-key") ?? body.idempotencyKey;
}
