"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { History, Lightbulb, Lock, MessagesSquare, Save as SaveIcon, TrendingUp } from "lucide-react";
import { evaluateCampaign, formatPct, formatRupiah, formatWib } from "@/lib/umkm-engine";
import { evaluablePlans, perishableNamesFor, recommendations, recordEvaluation, type PromoPlan } from "@/lib/workspace-model";
import { ApiFailure, api } from "@/lib/api";
import { closeWrite, isRefusal, openWrite } from "@/lib/pending-writes";
import { loadServerDrafts } from "@/lib/server-drafts";
import { actions } from "@/lib/workspace-store";
import { ErrorText, OwnerOnly, ServerGate, messageOf, useServerData, type Session } from "./server-data";
import { Btn, Empty, Field, Meter, PLAN_STATUS_LABEL, Panel, PanelHead, cx, inputCls, numCls, tdCls, thCls, useWorkspace } from "./ui";

type Source = "POS" | "MANUAL";
const SOURCE_LABEL: Record<Source, string> = { POS: "Dari kasir", MANUAL: "Isi manual" };
/** Stores one evaluation. The promise ends when the new figures are on screen; it rejects with a message to show. */
type Save = (plan: PromoPlan, units: number, source: Source) => Promise<void>;

export function Evaluation() {
  const { ws } = useWorkspace();
  return ws.presetKey === "custom" ? <SimulatedEvaluation /> : <ServerEvaluation key={ws.id} />;
}

/** Brings the plans, their till sales and their evaluations into the browser workspace, where this page reads them. */
async function fetchEvaluations(session: Session): Promise<Session> {
  await loadServerDrafts(session);
  return session;
}

function ServerEvaluation() {
  const { ws } = useWorkspace();
  const source = useServerData(fetchEvaluations);
  const { poll } = source;
  const ready = source.load.state === "ready";

  // The till keeps selling while this page is open.
  useEffect(() => {
    if (!ready) return;
    const t = setInterval(poll, 30_000);
    return () => clearInterval(t);
  }, [ready, poll]);

  const save: Save = async (plan, units, from) => {
    const path = `/api/plans/${plan.id}/evaluation`;
    const body = { source: from, actualUnitsSold: units, posRef: plan.posSales?.ref };
    const idempotencyKey = await openWrite(path, body); // repeating this save after a lost answer stores it once
    try {
      await api(path, { body, idempotencyKey });
      closeWrite(idempotencyKey);
    } catch (e) {
      if (isRefusal(e)) closeWrite(idempotencyKey);
      if (e instanceof ApiFailure) await poll(); // the refusal names figures this page may not show yet
      throw e;
    }
    await poll();
  };

  return (
    <ServerGate source={source} label="evaluasi" signedOut="Evaluasi disimpan di server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {(session) =>
        session.workspace.presetKey !== ws.presetKey ? (
          <SimulatedEvaluation />
        ) : session.actor.role !== "OWNER" ? (
          <OwnerOnly>Evaluasi berisi HPP dan laba, jadi hanya untuk Pemilik.</OwnerOnly>
        ) : (
          <PlanPicker plans={evaluablePlans(ws).filter((p) => p.onServer)} isSynthetic={session.isDemo} save={save} />
        )
      }
    </ServerGate>
  );
}

function SimulatedEvaluation() {
  const { ws } = useWorkspace();
  const save: Save = async (plan, units) => {
    actions.apply((w, r, now) => recordEvaluation(w, plan.id, units, { role: r, now }));
  };
  return <PlanPicker plans={evaluablePlans(ws)} isSynthetic save={save} />;
}

function PlanPicker({ plans, isSynthetic, save }: { plans: PromoPlan[]; isSynthetic: boolean; save: Save }) {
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
      <PlanEvaluation key={plan.id} plan={plan} isSynthetic={isSynthetic} save={save} />
    </div>
  );
}

function PlanEvaluation({ plan, isSynthetic, save }: { plan: PromoPlan; isSynthetic: boolean; save: Save }) {
  const { ws, role } = useWorkspace();
  const [raw, setRaw] = useState("");
  const [picked, setPicked] = useState<Source | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const sold = plan.posSales?.units ?? 0;
  const source: Source = sold === 0 ? "MANUAL" : (picked ?? "POS");
  const exampleUnits = Math.round(plan.targetQty * 0.8);
  const units = source === "POS" ? sold : Number(raw);
  const isNumber = source === "POS" || (raw !== "" && Number.isSafeInteger(units * plan.priceIdr));
  const valid = isNumber && units >= sold;
  const ev = valid ? evaluateCampaign(plan.targetQty, units, plan.priceIdr, plan.hppIdr, plan.posSales) : null;
  const recs = ev ? recommendations(ev, ws.policy.marginThresholdPct, perishableNamesFor(ws, plan.offerId)) : [];
  const history = ws.evaluations.filter((e) => e.planId === plan.id).reverse();
  const last = history[0];
  const isSaved = !!ev && !!last && last.actualUnitsSold === units && (last.source ?? "MANUAL") === source && last.actualCogsIdr === ev.actualCogsIdr;

  // A manual total may be higher than the till, never lower.
  const isOutdated = !!last && (last.source === "POS" ? sold !== last.actualUnitsSold : sold > last.actualUnitsSold);

  async function submit() {
    if (!valid || isSaved || running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await save(plan, units, source);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
      <Panel className="h-fit">
        <PanelHead icon={TrendingUp} title="Realisasi" action={isSynthetic ? <span className="rounded-md bg-[var(--d-soft-2)] px-2 py-0.5 text-[12px] font-medium text-[var(--d-mute)]">Data uji sintetis</span> : null} />
        <form
          className="flex flex-col gap-4 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {sold > 0 ? (
            <div role="radiogroup" aria-label="Sumber realisasi" className="grid grid-cols-2 gap-1 rounded-[10px] bg-[var(--d-soft)] p-1">
              {(["POS", "MANUAL"] as const).map((s) => (
                <button key={s} type="button" role="radio" aria-checked={source === s} onClick={() => { setPicked(s); setError(null); }} className={cx("h-9 rounded-[7px] text-[13.5px] font-medium", source === s ? "bg-[var(--d-ink)] text-[var(--d-on-ink)]" : "text-[var(--d-mute)]")}>
                  {SOURCE_LABEL[s]}
                </button>
              ))}
            </div>
          ) : null}
          {source === "POS" ? (
            <div>
              <p className="text-[13px] text-[var(--d-mute)]">Terjual lewat kasir</p>
              <p className="text-[24px] font-semibold tabular-nums">
                {sold} <span className="text-[14px] font-normal text-[var(--d-mute)]">dari {plan.targetQty} paket</span>
              </p>
            </div>
          ) : (
            <Field label={`Total terjual dari ${plan.targetQty} paket`} hint={sold > 0 ? `Hitung semuanya, termasuk ${sold} paket dari kasir.` : `Contoh ${exampleUnits} paket (simulasi / asumsi 80%)`}>
              <input
                value={raw}
                onChange={(e) => { setRaw(e.target.value.replace(/[^\d]/g, "")); setError(null); }}
                inputMode="numeric"
                aria-invalid={raw !== "" && !valid}
                className={cx(inputCls, "text-[18px] font-semibold")}
              />
            </Field>
          )}
          {raw !== "" && !valid ? <p className="text-[13px] text-[var(--d-danger)]">{isNumber ? `Kasir sudah mencatat ${sold} paket, jadi totalnya tidak bisa lebih kecil.` : "Angkanya terlalu besar."}</p> : null}
          {ev && source === "MANUAL" && sold > 0 && units > sold ? (
            <p className="text-[13px] text-[var(--d-mute)]">
              HPP {formatRupiah(ev.actualCogsIdr)} = {sold} paket dari kasir {formatRupiah(ev.actualCogsIdr - (units - sold) * plan.hppIdr)} + {units - sold} paket perkiraan {formatRupiah((units - sold) * plan.hppIdr)} memakai HPP rencana.
            </p>
          ) : null}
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
          {error && !isSaved ? <ErrorText>{error}</ErrorText> : null}
          <Btn type="submit" variant="primary" icon={role === "OWNER" ? SaveIcon : Lock} disabled={!valid || isSaved || busy}>
            {busy ? "Menyimpan..." : isSaved ? "Sudah tersimpan" : "Simpan realisasi"}
          </Btn>
          <p className="text-[12.5px] text-[var(--d-mute)]">
            {source === "POS"
              ? "Diambil dari transaksi POS yang memakai promo ini. Transaksi yang dibatalkan tidak dihitung."
              : `Asumsi: harga sesuai rencana, tanpa retur atau diskon tambahan.${plan.onServer && sold === 0 ? " Belum ada transaksi POS yang memakai promo ini." : ""}`}
          </p>
        </form>
      </Panel>

      <div className="flex min-w-0 flex-col gap-5">
        {ev ? (
          <>
            <Panel className="grid grid-cols-2 xl:grid-cols-3">
              <Metric k="Unit" target={`${ev.targetQty}`} actual={`${ev.actualUnitsSold}`} diff={`${ev.unitVariance > 0 ? "+" : ev.unitVariance < 0 ? "−" : ""}${Math.abs(ev.unitVariance)} paket`} neg={ev.unitVariance < 0} />
              <Metric k="Omzet" target={formatRupiah(ev.targetRevenueIdr)} actual={formatRupiah(ev.actualRevenueIdr)} diff={formatRupiah(ev.revenueVarianceIdr)} neg={ev.revenueVarianceIdr < 0} />
              <Metric k={units === sold ? "HPP riil" : sold ? "HPP (sebagian perkiraan)" : "HPP (perkiraan)"} target={formatRupiah(ev.targetQty * ev.hppIdr)} actual={formatRupiah(ev.actualCogsIdr)} />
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
          {isOutdated ? (
            <p className="border-b border-[var(--d-line)] px-4 py-2.5 text-[13px] text-[var(--d-warn)]">
              Kasir sekarang mencatat {sold} paket, sedangkan realisasi terakhir {last.actualUnitsSold} paket. Simpan lagi supaya sesuai.
            </p>
          ) : null}
          {history.length ? (
            <div className="d-scroll overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse">
                <thead className="bg-[var(--d-canvas)]">
                  <tr>
                    <th className={thCls}>Waktu</th>
                    <th className={thCls}>Sumber</th>
                    <th className={cx(thCls, "text-right")}>Terjual</th>
                    <th className={cx(thCls, "text-right")}>Omzet</th>
                    <th className={cx(thCls, "text-right")}>Laba kotor</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} className="border-t border-[var(--d-line)]">
                      <td className={cx(tdCls, "font-mono text-[12.5px]")}>{formatWib(h.createdAt)}</td>
                      <td className={tdCls}>
                        {SOURCE_LABEL[h.source ?? "MANUAL"]}
                        {h.source === "MANUAL" && h.posUnits ? <span className="block text-[12.5px] text-[var(--d-mute)]">{h.posUnits} dari kasir, {h.actualUnitsSold - h.posUnits} perkiraan</span> : null}
                      </td>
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
    <div className="flex flex-col gap-1 border-b border-r border-[var(--d-line)] p-4 [&:nth-child(2n)]:max-xl:border-r-0 [&:nth-child(3n)]:xl:border-r-0">
      <p className="text-[13px] text-[var(--d-mute)]">{k}</p>
      <p className="text-[21px] font-semibold tracking-[-0.01em] tabular-nums">{actual}</p>
      <p className="text-[12.5px] tabular-nums text-[var(--d-mute)]">Target {target}</p>
      {diff ? <p className={cx("text-[13px] font-medium tabular-nums", neg ? "text-[var(--d-danger)]" : "text-[var(--d-ok)]")}>{diff}</p> : null}
    </div>
  );
}
