"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Ban, Check, CircleAlert, FilePen, Lock, RefreshCw, TriangleAlert, Truck, Receipt, Clock } from "lucide-react";
import { formatQty, formatRupiah, formatWib } from "@/lib/umkm-engine";
import { approveDraft, recalculatePlan, rejectDraft, reviseDraft, type ActionResult, type PoDraft, type RevisionInput, type Role } from "@/lib/workspace-model";
import { actions } from "@/lib/workspace-store";
import { ErrorText } from "./server-data";
import { Btn, Field, Meter, StatusBadge, cx, inputCls, numCls, tdCls, thCls, useWorkspace } from "./ui";

export type DraftViewData = Pick<
  PoDraft,
  | "id" | "planVersion" | "offerName" | "supplierName" | "items" | "unsourced" | "totalIdr" | "planTotalIdr" | "spendingLimitIdr"
  | "status" | "blockReasons" | "staleDiff" | "expiresAt" | "decidedAt" | "rejectReason" | "poNumber"
>;
/** What an action did. `error` is shown on the card; the browser simulation reports through its own notice instead. */
type Outcome = { ok: boolean; error?: string };
export type DraftActions = {
  approve: () => Outcome | Promise<Outcome>;
  reject: (reason: string) => Outcome | Promise<Outcome>;
  revise: (revision: RevisionInput) => Outcome | Promise<Outcome>;
  recalculate: () => Outcome | Promise<Outcome>;
};

/** A draft in the browser simulation (Chat HQ, Ringkasan). Persetujuan renders DraftView with server data. */
export function DraftCard({ draftId, compact = false }: { draftId: string; compact?: boolean }) {
  const { ws, role } = useWorkspace();
  const draft = ws.drafts.find((d) => d.id === draftId);
  const plan = draft && ws.plans.find((p) => p.id === draft.planId);
  if (!draft || !plan) return null;
  const done = (result: ActionResult | undefined): Outcome => ({ ok: !!result?.ok });
  return (
    <DraftView
      draft={draft}
      plan={plan}
      role={role}
      compact={compact}
      on={{
        approve: () => done(actions.apply((w, r, now) => approveDraft(w, draftId, { role: r, idempotencyKey: `approve-${draftId}`, now }))),
        reject: (reason) => done(actions.apply((w, r, now) => rejectDraft(w, draftId, { role: r, reason, now }))),
        revise: (revision) => done(actions.apply((w, r, now) => reviseDraft(w, draftId, { role: r, now, revision }))),
        recalculate: () => done(actions.apply((w, r, now) => recalculatePlan(w, draftId, { role: r, now }))),
      }}
    />
  );
}

export function DraftView({
  draft,
  plan,
  role,
  on,
  compact = false,
}: {
  draft: DraftViewData;
  plan: { targetQty: number; priceIdr: number };
  role: Role;
  on: DraftActions;
  compact?: boolean;
}) {
  const [mode, setMode] = useState<"idle" | "reject" | "revise">("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isOpen = draft.status === "PENDING" || draft.status === "BLOCKED" || draft.status === "STALE";
  const ownerOnly = role !== "OWNER";
  const limit = draft.spendingLimitIdr;

  async function run(action: () => Outcome | Promise<Outcome>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await action();
    setBusy(false);
    setError(res.error ?? null);
    if (res.ok) setMode("idle");
  }

  function reject(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get("reason") ?? "");
    void run(() => on.reject(reason));
  }

  function revise(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const overrides: Record<string, string> = {};
    for (const it of draft.items) {
      const v = f.get(`sup-${it.itemId}`);
      if (v && v !== it.quoteId) overrides[it.itemId] = String(v);
    }
    const price = Number(String(f.get("price") ?? "").replace(/\D/g, ""));
    const target = Number(String(f.get("target") ?? "").replace(/\D/g, ""));
    void run(() =>
      on.revise({
        supplierOverrides: Object.keys(overrides).length ? overrides : undefined,
        priceIdr: price && price !== plan.priceIdr ? price : undefined,
        targetQty: target && target !== plan.targetQty ? target : undefined,
      })
    );
  }

  return (
    <article className="overflow-hidden rounded-[14px] border border-[var(--d-line)] bg-[var(--d-surface)]" aria-label={`Draf PO ${draft.supplierName}`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--d-line)] px-4 py-3">
        <span className="grid size-8 place-items-center rounded-lg bg-[var(--d-soft)]">
          <Truck className="size-4 text-[var(--d-mute)]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-[14.5px] font-semibold">
            {draft.supplierName}
            <StatusBadge status={draft.status} />
          </p>
          <p className="font-mono text-[12px] text-[var(--d-mute)]">
            {draft.id.length > 20 ? draft.id.slice(0, 8) : draft.id} · {draft.offerName} v{draft.planVersion} · {plan.targetQty} paket @ {formatRupiah(plan.priceIdr)}
          </p>
        </div>
        <p className="ml-auto text-right">
          <span className="block text-[12px] text-[var(--d-mute)]">Total draf</span>
          <span className="text-[19px] font-semibold tabular-nums">{formatRupiah(draft.totalIdr)}</span>
        </p>
      </header>

      {draft.items.length > 0 ? (
        <div className="d-scroll overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse">
            <thead className="bg-[var(--d-canvas)]">
              <tr>
                <th className={thCls}>Komponen</th>
                <th className={cx(thCls, "text-right")}>Kurang</th>
                <th className={cx(thCls, "text-right")}>Beli</th>
                <th className={cx(thCls, "text-right")}>Lebih beli</th>
                <th className={cx(thCls, "text-right")}>Harga/kemasan</th>
                <th className={cx(thCls, "text-right")}>Subtotal</th>
              </tr>
            </thead>
            <tbody>
              {draft.items.map((it) => (
                <tr key={it.itemId} className="border-t border-[var(--d-line)]">
                  <td className={tdCls}>
                    <span className="font-medium">{it.itemName}</span>
                    <span className="block text-[12.5px] text-[var(--d-mute)]">
                      MOQ {it.moqPacks} · kirim {it.leadTimeDays} hari
                    </span>
                  </td>
                  <td className={cx(tdCls, numCls)}>{formatQty(it.shortage, it.baseUnit)}</td>
                  <td className={cx(tdCls, numCls)}>
                    {it.packs} × {it.packLabel}
                    <span className="block text-[12.5px] text-[var(--d-mute)]">{formatQty(it.buyQty, it.baseUnit)}</span>
                  </td>
                  <td className={cx(tdCls, numCls)}>{it.excess > 0 ? formatQty(it.excess, it.baseUnit) : "0"}</td>
                  <td className={cx(tdCls, numCls)}>{formatRupiah(it.pricePerPackIdr)}</td>
                  <td className={cx(tdCls, numCls, "font-medium")}>{formatRupiah(it.totalIdr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 px-4 py-3 text-[13.5px]">
        {draft.items.map((it) =>
          it.excess > 0 ? (
            <Note key={`ex-${it.itemId}`} tone={it.isPerishable ? "warn" : "info"} icon={TriangleAlert}>
              Lebih beli {formatQty(it.excess, it.baseUnit)} {it.itemName} karena MOQ/kemasan{it.isPerishable ? "; komponen mudah basi, rencanakan pemakaiannya." : "."}
            </Note>
          ) : null
        )}
        {draft.items.map((it) =>
          it.costVariancePerUnitIdr !== 0 ? (
            <Note key={`cv-${it.itemId}`} tone="info" icon={Receipt}>
              Selisih biaya {it.itemName}: {formatRupiah(it.pricePerPackIdr / it.packSize)}/{it.baseUnit} di supplier vs modal master{" "}
              {formatRupiah(it.pricePerPackIdr / it.packSize - it.costVariancePerUnitIdr)}/{it.baseUnit}. HPP tetap memakai modal master.
            </Note>
          ) : null
        )}
        {draft.unsourced.map((u) => (
          <Note key={u.itemId} tone="danger" icon={Ban}>
            {u.itemName} kurang {formatQty(u.shortage, u.baseUnit)} dan belum ada penawaran supplier aktif.
          </Note>
        ))}
        {draft.status === "BLOCKED"
          ? draft.blockReasons
              .filter((r) => !draft.unsourced.some((u) => r.startsWith(u.itemName)))
              .map((r) => (
                <Note key={r} tone="danger" icon={Ban}>
                  {r} Turunkan target, ganti supplier, atau ubah batas belanja di Data Usaha.
                </Note>
              ))
          : null}
        {draft.status === "STALE" ? (
          <div className="d-glass px-3.5 py-3 [--tone:var(--d-stale)]">
            <p className="flex items-center gap-2 font-medium">
              <CircleAlert className="size-4" aria-hidden="true" />
              409 · Data berubah sejak draf dibuat
            </p>
            <ul className="mt-1.5 list-disc pl-6 tabular-nums">
              {draft.staleDiff.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {draft.status === "EXECUTED" && draft.poNumber ? (
          <Note tone="ok" icon={Check}>
            <span className="font-mono font-semibold">{draft.poNumber}</span> tercatat {draft.decidedAt ? formatWib(draft.decidedAt) : ""}. Stok bertambah saat barang datang dan dicatat di POS, tab Stok.
          </Note>
        ) : null}
        {draft.status === "REJECTED" ? <Note tone="info" icon={Ban}>Ditolak: {draft.rejectReason}</Note> : null}
        {draft.status === "SUPERSEDED" ? <Note tone="info" icon={FilePen}>Diganti versi rencana yang lebih baru.</Note> : null}

        {!compact && draft.items.some((i) => i.alternatives.length) ? (
          <div className="text-[13px] text-[var(--d-mute)]">
            <span className="font-medium text-[var(--d-ink)]">Alternatif supplier: </span>
            {draft.items
              .flatMap((i) => i.alternatives.map((a) => `${a.supplierName} ${a.packs} × ${a.packLabel} = ${formatRupiah(a.totalIdr)} (MOQ ${a.moqPacks}, ${a.leadTimeDays} hari)`))
              .join(" · ")}
          </div>
        ) : null}

        {isOpen && limit !== null ? (
          <div className="flex flex-col gap-1.5 pt-1">
            <p className="flex justify-between text-[12.5px] tabular-nums text-[var(--d-mute)]">
              <span>Total rencana vs batas belanja</span>
              <span>
                {formatRupiah(draft.planTotalIdr)} / {formatRupiah(limit)}
              </span>
            </p>
            <Meter value={draft.planTotalIdr} max={limit} tone={draft.planTotalIdr > limit ? "danger" : "ink"} label="Pemakaian batas belanja" />
          </div>
        ) : null}
        {draft.status === "PENDING" ? (
          <p className="flex items-center gap-1.5 text-[12.5px] text-[var(--d-mute)]">
            <Clock className="size-3.5" aria-hidden="true" />
            Berlaku sampai {formatWib(draft.expiresAt)}
          </p>
        ) : null}
      </div>

      {error ? (
        <div className="px-4 pb-3">
          <ErrorText>{error}</ErrorText>
        </div>
      ) : null}

      {isOpen ? (
        <footer className="flex flex-wrap items-center gap-2 border-t border-[var(--d-line)] bg-[var(--d-canvas)] px-4 py-3">
          {draft.status === "STALE" ? (
            <Btn variant="primary" icon={ownerOnly ? Lock : RefreshCw} onClick={() => run(on.recalculate)} disabled={busy}>
              Hitung ulang
            </Btn>
          ) : (
            <Btn
              variant="primary"
              icon={ownerOnly ? Lock : Check}
              onClick={() => run(on.approve)}
              disabled={draft.status !== "PENDING" || busy}
              title={draft.status === "BLOCKED" ? "Draf BLOCKED tidak dapat disetujui" : undefined}
            >
              Setujui
            </Btn>
          )}
          {compact ? (
            <Link href="/dashboard/chat" className="inline-flex h-10 items-center gap-1.5 rounded-[9px] border border-[var(--d-line-strong)] bg-[var(--d-surface)] px-3.5 text-[14px] font-medium hover:bg-[var(--d-soft)]">
              <FilePen className="size-4" aria-hidden="true" />
              Revisi
            </Link>
          ) : (
            <Btn icon={ownerOnly ? Lock : FilePen} onClick={() => setMode(mode === "revise" ? "idle" : "revise")} aria-expanded={mode === "revise"}>
              Revisi
            </Btn>
          )}
          <Btn variant="danger" icon={ownerOnly ? Lock : Ban} onClick={() => setMode(mode === "reject" ? "idle" : "reject")} aria-expanded={mode === "reject"}>
            Tolak
          </Btn>
          {ownerOnly ? <span className="text-[12.5px] text-[var(--d-mute)]">Hanya Pemilik</span> : null}
        </footer>
      ) : null}

      {mode === "reject" && isOpen ? (
        <form onSubmit={reject} className="d-step-in flex flex-col gap-3 border-t border-[var(--d-line)] px-4 py-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <Field label="Alasan penolakan">
              <input name="reason" required minLength={3} className={inputCls} placeholder="Harga supplier naik minggu depan" autoFocus />
            </Field>
          </div>
          <Btn type="submit" variant="danger" icon={Ban} disabled={busy}>
            Tolak draf
          </Btn>
        </form>
      ) : null}

      {mode === "revise" && isOpen ? (
        <form onSubmit={revise} className="d-step-in grid gap-3 border-t border-[var(--d-line)] px-4 py-3 sm:grid-cols-3">
          {draft.items.map((it) => (
            <Field key={it.itemId} label={`Supplier ${it.itemName}`}>
              <select name={`sup-${it.itemId}`} defaultValue={it.quoteId} className={inputCls}>
                {[it, ...it.alternatives].map((q) => (
                  <option key={q.quoteId} value={q.quoteId}>
                    {q.supplierName} · {formatRupiah(q.totalIdr)}
                  </option>
                ))}
              </select>
            </Field>
          ))}
          <Field label="Harga jual (Rp)">
            <input name="price" inputMode="numeric" defaultValue={plan.priceIdr} className={inputCls} />
          </Field>
          <Field label="Target paket">
            <input name="target" inputMode="numeric" defaultValue={plan.targetQty} className={inputCls} />
          </Field>
          <div className="flex items-end sm:col-span-3">
            <Btn type="submit" variant="primary" icon={FilePen} disabled={busy}>
              Simpan revisi
            </Btn>
          </div>
        </form>
      ) : null}
    </article>
  );
}

function Note({ tone, icon: Icon, children }: { tone: "info" | "warn" | "danger" | "ok"; icon: typeof Check; children: React.ReactNode }) {
  const cls = {
    info: "text-[var(--d-mute)]",
    // Anything the owner must act on or remember gets a glass alert; plain info stays quiet so these stand out.
    warn: "d-glass px-3.5 py-3 font-medium [--tone:var(--d-warn)]",
    danger: "d-glass px-3.5 py-3 font-medium [--tone:var(--d-danger)]",
    ok: "d-glass px-3.5 py-3 font-medium [--tone:var(--d-ok)]",
  }[tone];
  return (
    <p className={cx("flex items-start gap-2", cls)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}
