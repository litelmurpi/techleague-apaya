/** A failed API call. `status` 0 means the request never got an answer, so the outcome is unknown. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
  }
}

/** Calls an API route and unwraps the `{data}` / `{error}` envelope from docs/api. */
export async function api<T>(path: string, init: { method?: "POST" | "PATCH" | "DELETE"; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const write = init.body !== undefined;
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (write ? "POST" : "GET"),
      headers: {
        ...(write ? { "content-type": "application/json" } : {}),
        ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}),
      },
      body: write ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiFailure(0, "NETWORK", "Server tidak menjawab. Coba lagi; transaksi yang sama tidak akan tercatat dua kali.");
  }
  const json = (await res.json().catch(() => null)) as { data?: T; error?: { code: string; message: string; details?: unknown } } | null;
  if (!res.ok || !json || json.data === undefined) {
    throw new ApiFailure(res.status, json?.error?.code ?? "UNKNOWN", json?.error?.message ?? "Terjadi kesalahan di server.", json?.error?.details);
  }
  return json.data;
}
