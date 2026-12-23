"use client";

import Link from "next/link";
import { Bot, ClipboardCheck, Coins, Megaphone, MessagesSquare, Network, ScrollText, Truck, Wallet, ArrowRight, ShieldCheck, TrendingUp } from "lucide-react";
import { formatPct, formatRupiah, formatWib } from "@/lib/umkm-engine";
import type { AgentKey } from "@/lib/workspace-model";
import { DraftCard } from "./draft-card";
import { SalesAnalyticsSection } from "./sales-analytics";
import { AGENT_META, Empty, Meter, PLAN_STATUS_LABEL, Panel, PanelHead, StatusBadge, cx, useWorkspace } from "./ui";

const AGENTS: { key: AgentKey; scope: string; tools: string[] }[] = [
  { key: "FINANCE", scope: "HPP, margin, opsi harga, evaluasi", tools: ["get_offer_cost", "evaluate_margin", "propose_pricing_options", "get_campaign_evaluation"] },
  { key: "OPS", scope: "Stok, multi-supplier, draf PO", tools: ["check_stock", "compare_supplier_quotes", "prepare_po_draft"] },
  { key: "CREATIVE", scope: "Poster PNG & copy WA/IG", tools: ["generate_promo_poster"] },
];

export function Overview() {
  const { ws } = useWorkspace();
  const livePlans = ws.plans.filter((p) => p.status !== "SUPERSEDED");
  const plan = [...livePlans].sort((a, b) => b.createdAt - a.createdAt)[0];
  const pending = ws.drafts.filter((d) => d.status === "PENDING");
  const attention = ws.drafts.filter((d) => d.status === "PENDING" || d.status === "BLOCKED" || d.status === "STALE");
  const pendingTotal = pending.reduce((s, d) => s + d.totalIdr, 0);
  const lastEval = ws.evaluations.at(-1);
  const limit = ws.policy.spendingLimitIdr;
  const poster = plan?.posterId ? ws.posters.find((p) => p.id === plan.posterId) : undefined;
  const busy = (k: AgentKey) =>
    k === "OPS" ? attention.length > 0 : k === "FINANCE" ? ws.plans.some((p) => p.status === "AWAITING_PRICE") : k === "CREATIVE" ? ws.posters.some((p) => p.status === "CURRENT") : false;

  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-5">
      <SalesAnalyticsSection />

      <h2 className="mt-3 text-[16px] font-semibold tracking-[-0.01em]">
        Promo dan tim agen <span className="text-[13px] font-normal text-[var(--d-mute)]">· masih simulasi di browser</span>
      </h2>
      <Panel className="grid grid-cols-2 divide-[var(--d-line)] max-lg:[&>*:nth-child(-n+2)]:border-b max-lg:[&>*:nth-child(odd)]:border-r lg:grid-cols-4 lg:divide-x">
        <Kpi icon={ShieldCheck} label="Margin guardrail" value={formatPct(ws.policy.marginThresholdPct, 0)} sub={plan ? `Rencana terakhir ${formatPct(plan.margin.marginPct)}` : "Belum ada rencana"} tone={plan && !plan.margin.passes ? "danger" : undefined} />
        <Kpi
          icon={Wallet}
          label="Batas belanja"
          value={limit === null ? "Tanpa batas" : formatRupiah(limit)}
          sub={limit === null ? "Pending " + formatRupiah(pendingTotal) : `${formatRupiah(pendingTotal)} pending`}
          meter={limit === null ? undefined : { value: pendingTotal, max: limit }}
        />
        <Kpi icon={ClipboardCheck} label="Draf PO pending" value={String(pending.length)} sub={`${attention.length - pending.length} BLOCKED/STALE · ${ws.purchaseOrders.length} PO tercatat`} />
        <Kpi
          icon={Coins}
          label="Laba kotor promo terakhir"
          value={lastEval ? formatRupiah(lastEval.actualGrossProfitIdr) : "Belum ada"}
          sub={lastEval ? `${lastEval.offerName} · ${lastEval.actualUnitsSold}/${lastEval.targetQty} terjual` : "Catat realisasi di Evaluasi"}
        />
      </Panel>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHead
            icon={Network}
            title="Struktur tim agen"
            action={
              <Link href="/dashboard/chat" className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-[var(--d-ink)] px-3 text-[13px] font-medium text-[var(--d-on-ink)] hover:bg-[var(--d-ink-hover)]">
                <MessagesSquare className="size-4" aria-hidden="true" />
                Buka Chat HQ
              </Link>
            }
          />
          <div className="p-4">
            <div className="mx-auto flex max-w-[360px] items-center gap-3 rounded-[12px] bg-[var(--d-rail)] px-4 py-3 text-white">
              <span className="grid size-9 place-items-center rounded-[9px] bg-white text-[#111211]">
                <Bot className="size-5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[14.5px] font-semibold">HQ Orchestrator</p>
                <p className="text-[12.5px] text-[var(--d-rail-mute)]">get_outlet_context · maks. 8 langkah · 45 dtk</p>
              </div>
              <span className="rounded-md bg-[#232627] px-2 py-0.5 text-[12px]">{ws.plans.length} run</span>
            </div>
            <div className="relative mx-auto mt-0 h-6 w-px bg-[var(--d-line-strong)]" aria-hidden="true" />
            <div className="relative grid gap-3 sm:grid-cols-3">
              <div className="absolute -top-px left-[16.66%] right-[16.66%] hidden h-px bg-[var(--d-line-strong)] sm:block" aria-hidden="true" />
              {AGENTS.map((a) => {
                const m = AGENT_META[a.key];
                const active = busy(a.key);
                return (
                  <div key={a.key} className="relative flex flex-col gap-2 rounded-[12px] border border-[var(--d-line)] p-3 sm:mt-4">
                    <span className="absolute -top-4 left-1/2 hidden h-4 w-px bg-[var(--d-line-strong)] sm:block" aria-hidden="true" />
                    <p className="flex items-center gap-2 text-[14px] font-semibold">
                      <span className="size-2 rounded-full" style={{ background: m.color }} aria-hidden="true" />
                      {m.label} Agent
                    </p>
                    <p className="text-[13px] text-[var(--d-mute)]">{a.scope}</p>
                    <div className="mt-auto flex items-center justify-between text-[12.5px]">
                      <span className="text-[var(--d-mute)]">{a.tools.length} tool</span>
                      <span className={cx("font-medium", active ? "text-[var(--d-warn)]" : "text-[var(--d-ok)]")}>{active ? "Menunggu pemilik" : "Siaga"}</span>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-center text-[12.5px] text-[var(--d-mute)]">Tidak ada agen yang dapat menulis PO atau realisasi penjualan.</p>
          </div>
        </Panel>

        <section className="flex flex-col overflow-hidden rounded-[14px] bg-[var(--d-rail)] text-white">
          <header className="flex items-center gap-2 px-4 pt-4 text-[14px] font-semibold">
            <Megaphone className="size-4 text-[var(--d-rail-mute)]" aria-hidden="true" />
            Rencana promo aktif
          </header>
          {plan ? (
            <div className="flex flex-1 flex-col gap-4 p-4">
              <div>
                <p className="text-[22px] font-semibold tracking-[-0.02em]">{plan.offerName}</p>
                <p className="text-[13px] text-[var(--d-rail-mute)]">
                  v{plan.version} · {formatWib(plan.createdAt)}
                </p>
              </div>
              <dl className="grid grid-cols-3 gap-3">
                <Dark k="Target" v={`${plan.targetQty} paket`} />
                <Dark k="Harga" v={formatRupiah(plan.priceIdr)} />
                <Dark k="Margin" v={formatPct(plan.margin.marginPct)} tone={plan.margin.passes ? "ok" : "danger"} />
              </dl>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={plan.status} label={PLAN_STATUS_LABEL[plan.status]} />
                {poster ? <StatusBadge status={poster.status} label={`Poster ${poster.status}`} /> : null}
              </div>
              <div className="mt-auto flex flex-wrap gap-2">
                <Link href="/dashboard/promo" className="inline-flex h-9 items-center gap-1.5 rounded-[9px] bg-white px-3 text-[13.5px] font-medium text-[#111211] hover:bg-[#e9e9e6]">
                  Ringkasan promo
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
                <Link href="/dashboard/evaluation" className="inline-flex h-9 items-center gap-1.5 rounded-[9px] border border-[#34383a] px-3 text-[13.5px] font-medium hover:bg-[#1c1f20]">
                  <TrendingUp className="size-4" aria-hidden="true" />
                  Evaluasi
                </Link>
              </div>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-start gap-3 p-4">
              <p className="text-[14px] text-[var(--d-rail-mute)]">Belum ada rencana promo di {ws.name}.</p>
              <Link href="/dashboard/chat" className="inline-flex h-9 items-center gap-1.5 rounded-[9px] bg-white px-3 text-[13.5px] font-medium text-[#111211]">
                <MessagesSquare className="size-4" aria-hidden="true" />
                Mulai di Chat HQ
              </Link>
            </div>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHead
            icon={ClipboardCheck}
            title="Antrean persetujuan"
            meta={attention.length ? `${attention.length} perlu tindakan` : undefined}
            action={
              <Link href="/dashboard/approvals" className="text-[13px] font-medium text-[var(--d-agent)] underline underline-offset-4">
                Semua draf
              </Link>
            }
          />
          {attention.length ? (
            <div className="flex flex-col gap-3 p-3">
              {attention.slice(0, 2).map((d) => (
                <DraftCard key={d.id} draftId={d.id} compact />
              ))}
            </div>
          ) : (
            <Empty icon={Truck} title="Tidak ada draf PO yang menunggu." />
          )}
        </Panel>

        <Panel>
          <PanelHead
            icon={ScrollText}
            title="Audit terbaru"
            action={
              <Link href="/dashboard/audit" className="text-[13px] font-medium text-[var(--d-agent)] underline underline-offset-4">
                Audit log
              </Link>
            }
          />
          {ws.audit.length ? (
            <ol className="flex flex-col">
              {[...ws.audit]
                .reverse()
                .slice(0, 7)
                .map((e) => (
                  <li key={e.id} className="flex flex-col gap-0.5 border-b border-[var(--d-line)] px-4 py-2.5 last:border-b-0">
                    <p className="flex items-center gap-2 text-[13px]">
                      <code className="font-mono text-[12px] font-medium">{e.action}</code>
                      <StatusBadge status={e.outcome} />
                    </p>
                    <p className="truncate text-[13px] text-[var(--d-mute)]" title={e.detail}>
                      {e.actor} · {e.target} · {e.detail}
                    </p>
                    <p className="font-mono text-[11.5px] tabular-nums text-[var(--d-faint)]">{formatWib(e.at)}</p>
                  </li>
                ))}
            </ol>
          ) : (
            <Empty icon={ScrollText} title="Belum ada kejadian." />
          )}
        </Panel>
      </div>
    </div>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
  sub,
  tone,
  meter,
}: {
  icon: typeof Wallet;
  label: string;
  value: string;
  sub: string;
  tone?: "danger";
  meter?: { value: number; max: number };
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border-[var(--d-line)] p-4">
      <p className="flex items-center gap-1.5 text-[13px] text-[var(--d-mute)]">
        <Icon className="size-4" aria-hidden="true" />
        {label}
      </p>
      <p className="truncate text-[24px] font-semibold tracking-[-0.02em] tabular-nums">{value}</p>
      {meter ? <Meter value={meter.value} max={meter.max} tone={meter.value > meter.max ? "danger" : "ink"} label={label} /> : null}
      <p className={cx("truncate text-[12.5px] tabular-nums", tone === "danger" ? "text-[var(--d-danger)]" : "text-[var(--d-mute)]")}>{sub}</p>
    </div>
  );
}

function Dark({ k, v, tone }: { k: string; v: string; tone?: "ok" | "danger" }) {
  return (
    <div>
      <dt className="text-[12px] text-[var(--d-rail-mute)]">{k}</dt>
      <dd className={cx("text-[15px] font-semibold tabular-nums", tone === "ok" && "text-[#7fd49b]", tone === "danger" && "text-[#ff9b8f]")}>{v}</dd>
    </div>
  );
}
