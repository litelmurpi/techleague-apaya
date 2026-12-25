/** A failure that maps to an HTTP status and the contract's `{error:{code,message,...}}` envelope. */
export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 503,
    readonly code: string,
    message: string,
    readonly extra: { fieldErrors?: Record<string, string>; currentVersion?: number; retryAt?: string; details?: unknown } = {}
  ) {
    super(message);
  }
}

export const unauthenticated = () => new ApiError(401, "UNAUTHENTICATED", "Sesi tidak ditemukan atau sudah berakhir.");
export const forbidden = (message = "Peran Anda tidak memiliki izin untuk aksi ini.") =>
  new ApiError(403, "FORBIDDEN", message);
export const notFound = (what = "Data") => new ApiError(404, "NOT_FOUND", `${what} tidak ditemukan.`);
