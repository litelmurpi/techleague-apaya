"use client";

import { useState } from "react";
import { Search, ScrollText } from "lucide-react";
import { formatWib } from "@/lib/umkm-engine";
import type { Actor } from "@/lib/workspace-model";
import { Empty, Panel, StatusBadge, cx, inputCls, tdCls, thCls, useWorkspace } from "./ui";

const ACTOR_LABEL: Record<Actor, string> = { OWNER: "Pemilik", STAFF: "Staf", AGENT: "Agen", SYSTEM: "Sistem" };

export function AuditLog() {
  const { ws } = useWorkspace();
  const [actor, setActor] = useState<Actor | "ALL">("ALL");
  const [action, setAction] = useState("ALL");
  const [q, setQ] = useState("");
  const actionsList = [...new Set(ws.audit.map((e) => e.action))].sort();
  const query = q.trim().toLowerCase();
  const rows = [...ws.audit]
    .reverse()
    .filter((e) => (actor === "ALL" || e.actor === actor) && (action === "ALL" || e.action === action) && (!query || `${e.target} ${e.detail}`.toLowerCase().includes(query)));

  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          Aktor
          <select value={actor} onChange={(e) => setActor(e.target.value as Actor | "ALL")} className={cx(inputCls, "w-40")}>
            <option value="ALL">Semua aktor</option>
            {(Object.keys(ACTOR_LABEL) as Actor[]).map((a) => (
              <option key={a} value={a}>
                {ACTOR_LABEL[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          Aksi
          <select value={action} onChange={(e) => setAction(e.target.value)} className={cx(inputCls, "w-56")}>
            <option value="ALL">Semua aksi</option>
            {actionsList.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label className="relative flex min-w-[220px] flex-1 flex-col gap-1.5 text-[13px] font-medium sm:max-w-[320px]">
          <span className="sr-only">Cari target atau detail</span>
          <Search className="pointer-events-none absolute left-3 top-3 size-4 text-[var(--d-mute)]" aria-hidden="true" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari target atau detail" className={cx(inputCls, "pl-9")} />
        </label>
        <p className="pb-2.5 text-[13px] tabular-nums text-[var(--d-mute)]">
          {rows.length} dari {ws.audit.length} kejadian · terbaru di atas
        </p>
      </div>

      <Panel>
        {rows.length ? (
          <div className="d-scroll overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse">
              <thead className="bg-[var(--d-canvas)]">
                <tr>
                  <th className={thCls}>Waktu (WIB)</th>
                  <th className={thCls}>Aktor</th>
                  <th className={thCls}>Aksi</th>
                  <th className={thCls}>Target</th>
                  <th className={thCls}>Detail</th>
                  <th className={thCls}>Hasil</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className="border-t border-[var(--d-line)]">
                    <td className={cx(tdCls, "whitespace-nowrap font-mono text-[12.5px] tabular-nums")}>{formatWib(e.at)}</td>
                    <td className={cx(tdCls, "whitespace-nowrap")}>{ACTOR_LABEL[e.actor]}</td>
                    <td className={tdCls}>
                      <code className="font-mono text-[12.5px] font-medium">{e.action}</code>
                    </td>
                    <td className={cx(tdCls, "font-mono text-[12.5px]")}>{e.target}</td>
                    <td className={cx(tdCls, "text-[13.5px] text-[var(--d-mute)]")}>{e.detail}</td>
                    <td className={tdCls}>
                      <StatusBadge status={e.outcome} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={ScrollText} title={ws.audit.length ? "Tidak ada kejadian yang cocok dengan filter." : "Belum ada kejadian. Setiap draf, keputusan dan perubahan data tercatat di sini."} />
        )}
      </Panel>
    </div>
  );
}
