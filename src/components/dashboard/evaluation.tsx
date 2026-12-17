"use client";

import Link from "next/link";
import { useState } from "react";
import { History, Lightbulb, Lock, MessagesSquare, Save, TrendingUp } from "lucide-react";
import { evaluateCampaign, formatPct, formatRupiah, formatWib } from "@/lib/umkm-engine";
import { evaluablePlans, perishableNamesFor, recommendations, recordEvaluation, type PromoPlan } from "@/lib/workspace-model";
import { actions } from "@/lib/workspace-store";
import { Btn, Empty, Field, Meter, PLAN_STATUS_LABEL, Panel, PanelHead, cx, inputCls, numCls, tdCls, thCls, useWorkspace } from "./ui";

export function Evaluation() {
  const { ws } = useWorkspace();
  const plans = evaluablePlans(ws);
  const [selected, setSelected] = useState<string | null>(null);
  const plan = plans.find((p) => p.id === selected) ?? plans[0];

  if (!plan) {
    return (
      <Panel className="mx-auto max-w-[720px]">
        <Empty
          icon={TrendingUp}
          title="Belum ada rencana promo yang siap jalan atau sudah dieksekusi. Setujui draf PO atau jalankan promo dengan stok cukup dulu."
          action={
            <Link href="/dashboard/chat" className="inline-flex h-9 items-center gap-1.5 rounded-[9px] bg-[var(--d-ink)] px-3 text-[13.5px] font-medium text-[var(--d-on-ink)]">
              <MessagesSquare className="size-4" aria-hidden="true" />
              Buka Chat HQ
            </Link>
          }
        />
      </Panel>
    );
  }

  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-5">
      <label className="flex max-w-[420px] flex-col gap-1.5 text-[13px] font-medium">
        Rencana promo
        <select value={plan.id} onChange={(e) => setSelected(e.target.value)} className={inputCls}>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.offerName} v{p.version} · {p.targetQty} paket @ {formatRupiah(p.priceIdr)} · {PLAN_STATUS_LABEL[p.status]}
            </option>
          ))}
        </select>
      </label>
      <PlanEvaluation key={plan.id} plan={plan} />
    </div>
  );
}

function PlanEvaluation({ plan }: { plan: PromoPlan }) {
  const { ws, role } = useWorkspace();
  const [raw, setRaw] = useState("");
  const exampleUnits = Math.round(plan.targetQty * 0.8);
  const units = Number(raw);
  const valid = raw.trim() !== "" && Number.isInteger(units) && units >= 0;
  const ev = valid ? evaluateCampaign(plan.targetQty, units, plan.priceIdr, plan.hppIdr) : null;
  const recs = ev ? recommendations(ev, ws.policy.marginThresholdPct, perishableNamesFor(ws, plan.offerId)) : [];
  const history = ws.evaluations.filter((e) => e.planId === plan.id).reverse();

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
      <Panel className="h-fit">
        <PanelHead icon={TrendingUp} title="Realisasi" action={<span className="rounded-md bg-[var(--d-soft-2)] px-2 py-0.5 text-[12px] font-medium text-[var(--d-mute)]">Data uji sintetis</span>} />
        <form
          className="flex flex-col gap-4 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) actions.apply((w, r, now) => recordEvaluation(w, plan.id, units, { role: r, now }));
          }}
        >
          <Field label={`Unit terjual dari ${plan.targetQty} paket`} hint={`Contoh ${exampleUnits} paket (simulasi / asumsi 80%)`}>
            <input
              value={raw}
              onChange={(e) => setRaw(e.target.value.replace(/[^\d]/g, ""))}
              inputMode="numeric"
              aria-invalid={raw !== "" && !valid}
              className={cx(inputCls, "text-[18px] font-semibold")}
            />
          </Field>
          {raw !== "" && !valid ? <p className="text-[13px] text-[var(--d-danger)]">Isi bilangan bulat 0 atau lebih.</p> : null}
          <dl className="grid grid-cols-2 gap-3 text-[13px]">
            <div>
              <dt className="text-[var(--d-mute)]">Harga</dt>
              <dd className="font-medium tabular-nums">{formatRupiah(plan.priceIdr)}</dd>
            </div>
            <div>
              <dt className="text-[var(--d-mute)]">HPP/paket</dt>
              <dd className="font-medium tabular-nums">{formatRupiah(plan.hppIdr)}</dd>
            </div>
          </dl>
          <Btn type="submit" variant="primary" icon={role === "OWNER" ? Save : Lock} disabled={!valid}>
            Simpan realisasi
          </Btn>
          <p className="text-[12.5px] text-[var(--d-mute)]">Asumsi: harga sesuai rencana, tanpa retur atau diskon tambahan.</p>
        </form>
      </Panel>

      <div className="flex min-w-0 flex-col gap-5">
        {ev ? (
          <>
            <Panel className="grid grid-cols-2 sm:grid-cols-3">
              <Metric k="Unit" target={`${ev.targetQty}`} actual={`${ev.actualUnitsSold}`} diff={`${ev.unitVariance > 0 ? "+" : ev.unitVariance < 0 ? "−" : ""}${Math.abs(ev.unitVariance)} paket`} neg={ev.unitVariance < 0} />
              <Metric k="Omzet" target={formatRupiah(ev.targetRevenueIdr)} actual={formatRupiah(ev.actualRevenueIdr)} diff={formatRupiah(ev.revenueVarianceIdr)} neg={ev.revenueVarianceIdr < 0} />
              <Metric k="HPP riil" target={formatRupiah(ev.targetQty * ev.hppIdr)} actual={formatRupiah(ev.actualCogsIdr)} />
              <Metric k="Laba kotor" target={formatRupiah(ev.targetGrossProfitIdr)} actual={formatRupiah(ev.actualGrossProfitIdr)} diff={formatRupiah(ev.actualGrossProfitIdr - ev.targetGrossProfitIdr)} neg={ev.actualGrossProfitIdr < ev.targetGrossProfitIdr} />
              <div className="col-span-2 flex flex-col justify-center gap-2 border-t border-[var(--d-line)] p-4">
                <p className="flex items-baseline justify-between text-[13px] text-[var(--d-mute)]">
                  Pencapaian
                  <span className="text-[24px] font-semibold tabular-nums text-[var(--d-ink)]">{formatPct(ev.achievementPct, 0)}</span>
                </p>
                <Meter value={Math.min(ev.achievementPct, 100)} max={100} tone={ev.achievementPct >= 100 ? "ok" : ev.achievementPct >= 80 ? "ink" : "warn"} label="Pencapaian target" />
              </div>
            </Panel>
            <Panel>
              <PanelHead icon={Lightbulb} title="Rekomendasi siklus berikutnya" />
              <ol className="flex flex-col gap-2.5 p-4 text-[14.5px] leading-6">
                {recs.map((r, i) => (
                  <li key={r} className="flex gap-3">
                    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-[var(--d-soft)] font-mono text-[12px]">{i + 1}</span>
                    <span>{r}</span>
                  </li>
                ))}
              </ol>
            </Panel>
          </>
        ) : null}

        <Panel>
          <PanelHead icon={History} title="Realisasi tersimpan" meta={history.length ? `${history.length} catatan` : undefined} />
          {history.length ? (
            <div className="d-scroll overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse">
                <thead className="bg-[var(--d-canvas)]">
                  <tr>
                    <th className={thCls}>Waktu</th>
                    <th className={cx(thCls, "text-right")}>Terjual</th>
                    <th className={cx(thCls, "text-right")}>Omzet</th>
                    <th className={cx(thCls, "text-right")}>Laba kotor</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} className="border-t border-[var(--d-line)]">
                      <td className={cx(tdCls, "font-mono text-[12.5px]")}>{formatWib(h.createdAt)}</td>
                      <td className={cx(tdCls, numCls)}>
                        {h.actualUnitsSold}/{h.targetQty}
                      </td>
                      <td className={cx(tdCls, numCls)}>{formatRupiah(h.actualRevenueIdr)}</td>
                      <td className={cx(tdCls, numCls)}>{formatRupiah(h.actualGrossProfitIdr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon={History} title="Belum ada realisasi tersimpan untuk rencana ini." />
          )}
        </Panel>
      </div>
    </div>
  );
}

function Metric({ k, target, actual, diff, neg }: { k: string; target: string; actual: string; diff?: string; neg?: boolean }) {
  return (
    <div className="flex flex-col gap-1 border-b border-r border-[var(--d-line)] p-4 [&:nth-child(2n)]:max-sm:border-r-0 [&:nth-child(3n)]:sm:border-r-0">
      <p className="text-[13px] text-[var(--d-mute)]">{k}</p>
      <p className="text-[21px] font-semibold tracking-[-0.01em] tabular-nums">{actual}</p>
      <p className="text-[12.5px] tabular-nums text-[var(--d-mute)]">Target {target}</p>
      {diff ? <p className={cx("text-[13px] font-medium tabular-nums", neg ? "text-[var(--d-danger)]" : "text-[var(--d-ok)]")}>{diff}</p> : null}
    </div>
  );
}
