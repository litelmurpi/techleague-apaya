import { createHash } from "node:crypto";
import { ApiError } from "./errors";

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function requireIdempotencyKey(key: unknown, field = "idempotencyKey"): string {
  if (typeof key !== "string" || key.trim().length === 0 || key.length > 128) {
    throw new ApiError(400, "INVALID_INPUT", `${field === "idempotencyKey" ? "Kunci idempotensi" : field} wajib diisi (1-128 karakter).`, {
      fieldErrors: { [field]: "Wajib diisi." },
    });
  }
  return key.trim();
}

export function requireReason(reason: unknown): string {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (text.length < 3 || text.length > 300) {
    throw new ApiError(400, "INVALID_INPUT", "Tulis alasan (3-300 karakter).", { fieldErrors: { reason: "3-300 karakter." } });
  }
  return text;
}

/** Fingerprint of a normalized request, so a reused idempotency key with different content is a conflict. */
export const hashRequest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const idempotencyConflict = () =>
  new ApiError(409, "IDEMPOTENCY_CONFLICT", "Kunci yang sama sudah dipakai untuk isi permintaan yang berbeda.");
