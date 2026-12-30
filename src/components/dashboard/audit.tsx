"use client";

import { useEffect, useState } from "react";
import { Search, ScrollText } from "lucide-react";
import { api } from "@/lib/api";
import { auditActionLabel, auditDetail, auditOutcome, auditTarget, type AuditEntry } from "@/lib/audit-view";
import { useServerDrafts } from "@/lib/server-drafts";
import { formatWib } from "@/lib/umkm-engine";
import { ErrorText, OwnerOnly, ServerGate, messageOf, useServerData, type Session } from "./server-data";
import { Btn, Empty, Panel, StatusBadge, cx, inputCls, tdCls, thCls, useWorkspace } from "./ui";

const LIMIT = 100;
const ACTOR_LABEL: Record<AuditEntry["actorRole"], string> = { OWNER: "Pemilik", STAFF: "Staf", SYSTEM: "Otomatis" };

type Page = { items: AuditEntry[]; nextCursor: string | null };
const readPage = (cursor?: string) => api<Page>(`/api/audit?limit=${LIMIT}${cursor ? `&cursor=${cursor}` : ""}`);

/** null = the session is STAFF, which the server refuses to show the log. */
const fetchAudit = async (session: Session): Promise<Page | null> => (session.actor.role === "OWNER" ? readPage() : null);

export function AuditLog() {
  const source = useServerData(fetchAudit);
  return (
    <ServerGate source={source} label="audit log" signedOut="Audit log dicatat di server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {(latest) => (latest ? <Log latest={latest} refresh={source.refresh} /> : <OwnerOnly>Hanya Pemilik yang dapat melihat audit log.</OwnerOnly>)}
    </ServerGate>
  );
}

async function fetchRecent(session: Session): Promise<AuditEntry[] | null> {
  if (session.actor.role !== "OWNER") return null;
  return (await api<{ items: AuditEntry[] }>("/api/audit?limit=7")).items;
}

/** The newest events, for Ringkasan. Quiet about session problems: the panels above already offer the demo session. */
export function RecentAudit() {
  const { ws } = useWorkspace();
  const { load, poll } = useServerData(fetchRecent);
  // A decision made on this page changes the drafts, and is itself the newest event.
  const { drafts } = useServerDrafts(ws.presetKey);
  useEffect(() => {
    void poll();
  }, [drafts, poll]);
  if (load.state === "loading") return <div className="h-40 d-pulse" aria-busy="true" aria-label="Memuat audit" />;
  const events = load.state === "ready" ? load.data : [];
  if (events === null) return <Empty icon={ScrollText} title="Audit log hanya untuk Pemilik." />;
  if (!events.length) return <Empty icon={ScrollText} title={load.state === "error" ? load.message : "Belum ada kejadian."} />;
  return (
    <ol className="flex flex-col">
      {events.map((e) => (
        <li key={e.id} className="flex flex-col gap-0.5 border-b border-[var(--d-line)] px-4 py-2.5 last:border-b-0">
          <p className="flex items-center gap-2 text-[13px] font-medium">
            {auditActionLabel(e.action)}
            <StatusBadge status={auditOutcome(e.action)} />
          </p>
          <p className="truncate text-[13px] text-[var(--d-mute)]" title={auditDetail(e)}>
            {ACTOR_LABEL[e.actorRole] ?? e.actorRole} · {auditDetail(e) || auditTarget(e)}
          </p>
          <p className="font-mono text-[11.5px] tabular-nums text-[var(--d-faint)]">{formatWib(Date.parse(e.createdAt))}</p>
        </li>
      ))}
    </ol>
  );
}

function Log({ latest, refresh }: { latest: Page; refresh: () => Promise<void> }) {
  // Older pages follow the page they were read after; a reload starts again from the newest events.
  const [older, setOlder] = useState<{ after: Page; items: AuditEntry[]; nextCursor: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const more = older?.after === latest ? older : { after: latest, items: [], nextCursor: latest.nextCursor };
  const events = [...latest.items, ...more.items];
  const [actor, setActor] = useState<AuditEntry["actorRole"] | "ALL">("ALL");
  const [action, setAction] = useState("ALL");
  const [q, setQ] = useState("");
  const actionsList = [...new Set(events.map((e) => e.action))].sort((a, b) => auditActionLabel(a).localeCompare(auditActionLabel(b)));

  async function loadOlder() {
    if (!more.nextCursor || loading) return;
    setLoading(true);
    setError(null);
    try {
      const page = await readPage(more.nextCursor);
      setOlder({ after: latest, items: [...more.items, ...page.items], nextCursor: page.nextCursor });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setLoading(false);
    }
  }

  const query = q.trim().toLowerCase();
  const rows = events // newest first from the server
    .map((e) => {
      const [day, time] = formatWib(Date.parse(e.createdAt)).split(", ");
      return { ...e, day, time, label: auditActionLabel(e.action), target: auditTarget(e), detail: auditDetail(e) };
    })
    .filter(
      (e) =>
        (actor === "ALL" || e.actorRole === actor) &&
        (action === "ALL" || e.action === action) &&
        (!query || `${e.label} ${e.action} ${e.target} ${e.detail}`.toLowerCase().includes(query))
    );

  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          Aktor
          <select value={actor} onChange={(e) => setActor(e.target.value as AuditEntry["actorRole"] | "ALL")} className={cx(inputCls, "w-40")}>
            <option value="ALL">Semua aktor</option>
            <option value="OWNER">{ACTOR_LABEL.OWNER}</option>
            <option value="STAFF">{ACTOR_LABEL.STAFF}</option>
            <option value="SYSTEM">{ACTOR_LABEL.SYSTEM}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          Aksi
          <select value={action} onChange={(e) => setAction(e.target.value)} className={cx(inputCls, "w-56")}>
            <option value="ALL">Semua aksi</option>
            {actionsList.map((a) => (
              <option key={a} value={a}>
                {auditActionLabel(a)}
              </option>
            ))}
          </select>
        </label>
        <label className="relative flex min-w-[220px] flex-1 flex-col gap-1.5 text-[13px] font-medium sm:max-w-[320px]">
          <span className="sr-only">Cari kejadian</span>
          <Search className="pointer-events-none absolute left-3 top-3 size-4 text-[var(--d-mute)]" aria-hidden="true" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nomor PO, bahan, alasan" className={cx(inputCls, "pl-9")} />
        </label>
        <Btn onClick={refresh}>Muat ulang</Btn>
        <p className="pb-2.5 text-[13px] tabular-nums text-[var(--d-mute)]">
          {rows.length} dari {events.length} kejadian{more.nextCursor ? " yang dimuat" : ""} · terbaru di atas
        </p>
      </div>

      <Panel>
        {rows.length ? (
          <div className="d-scroll overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse">
              <thead className="bg-[var(--d-canvas)]">
                <tr>
                  <th className={thCls}>Waktu</th>
                  <th className={thCls}>Aktor</th>
                  <th className={thCls}>Aksi</th>
                  <th className={thCls}>Detail</th>
                  <th className={thCls}>Hasil</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className="border-t border-[var(--d-line)]">
                    <td className={cx(tdCls, "whitespace-nowrap text-[13px] tabular-nums")}>
                      {e.day}
                      <span className="block text-[12px] text-[var(--d-mute)]">{e.time}</span>
                    </td>
                    <td className={cx(tdCls, "whitespace-nowrap")}>{ACTOR_LABEL[e.actorRole] ?? e.actorRole}</td>
                    <td className={cx(tdCls, "font-medium")}>
                      {e.label}
                      {e.label !== e.action ? <code className="block font-mono text-[11.5px] font-normal text-[var(--d-mute)]">{e.action}</code> : null}
                    </td>
                    <td className={cx(tdCls, "text-[13.5px]")}>
                      {e.detail}
                      <span className="block font-mono text-[11.5px] text-[var(--d-mute)]">{e.target}</span>
                    </td>
                    <td className={tdCls}>
                      <StatusBadge status={auditOutcome(e.action)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            icon={ScrollText}
            title={events.length ? "Tidak ada kejadian yang cocok dengan filter." : "Belum ada kejadian. Penjualan, mutasi stok, rencana, dan keputusan PO tercatat di sini."}
          />
        )}
        {more.nextCursor ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-[var(--d-line)] px-4 py-3">
            <Btn disabled={loading} onClick={loadOlder}>
              {loading ? "Memuat…" : "Muat kejadian lebih lama"}
            </Btn>
            <p className="text-[13px] text-[var(--d-mute)]">Pencarian dan filter berlaku untuk kejadian yang sudah dimuat.</p>
          </div>
        ) : null}
      </Panel>
      {error ? <ErrorText>{error}</ErrorText> : null}
    </div>
  );
}
