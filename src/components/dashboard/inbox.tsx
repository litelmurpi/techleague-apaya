"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, Bell, CalendarClock, CircleCheck, ClipboardCheck, ClipboardList, FileText, Inbox, PackageSearch, type LucideIcon } from "lucide-react";
import { api } from "@/lib/api";
import { refreshInboxNews, useInboxNews } from "@/lib/badges";
import type { InboxItem } from "@/lib/inbox-view";
import { formatWib } from "@/lib/umkm-engine";
import { OwnerOnly, ServerGate, useServerData, type Session } from "./server-data";
import { Empty, Panel, PanelHead } from "./ui";

const KIND: Record<InboxItem["kind"], { icon: LucideIcon; href: string; action: string }> = {
  STOCK: { icon: PackageSearch, href: "/dashboard/automations", action: "Lihat pantauan stok" },
  PO_DRAFT: { icon: ClipboardCheck, href: "/dashboard/approvals", action: "Buka Persetujuan" },
  REPORT: { icon: FileText, href: "/dashboard/automations", action: "Lihat laporan" },
  TASK: { icon: ClipboardList, href: "/dashboard/tasks", action: "Lihat tugas" },
  AUTOMATION: { icon: CalendarClock, href: "/dashboard/automations", action: "Buka Otomasi" },
};

/** Opening the page marks everything on it as read. What was new stays marked "Baru" until the owner leaves. */
function createFetcher() {
  const fresh = new Set<string>();
  return async (session: Session): Promise<InboxItem[] | null> => {
    if (session.actor.role !== "OWNER") return null;
    const { items } = await api<{ items: InboxItem[] }>("/api/inbox");
    const unread = items.filter((i) => i.isNew);
    unread.forEach((i) => fresh.add(i.id));
    // Newest first, so the first one covers the rest. If this fails they are simply still unread next time.
    if (unread.length) void api("/api/inbox/seen", { body: { seenAt: unread[0].createdAt } }).then(refreshInboxNews, () => {});
    return items.map((i) => ({ ...i, isNew: fresh.has(i.id) }));
  };
}

export function OwnerInbox() {
  const source = useServerData(useState(createFetcher)[0]);
  const { poll } = source;
  // The sidebar keeps asking for news; when it finds some, this page reads it.
  const news = useInboxNews();
  useEffect(() => {
    if (news.length) void poll();
  }, [news, poll]);
  return (
    <ServerGate source={source} label="Inbox" signedOut="Inbox dibaca dari server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {(items) => (items ? <Lists items={items} /> : <OwnerOnly>Inbox berisi omzet dan belanja, jadi hanya untuk Pemilik.</OwnerOnly>)}
    </ServerGate>
  );
}

function Lists({ items }: { items: InboxItem[] }) {
  const open = items.filter((i) => i.status === "OPEN");
  const info = items.filter((i) => i.status === "INFO");
  return (
    <div className="mx-auto grid max-w-[1320px] items-start gap-4 lg:grid-cols-2">
      <Panel className="min-w-0">
        <PanelHead icon={Bell} title="Perlu tindakan" meta={open.length ? String(open.length) : undefined} />
        {open.length ? <Entries items={open} /> : <Empty icon={CircleCheck} title="Tidak ada yang menunggu keputusanmu." />}
      </Panel>
      <Panel className="min-w-0">
        <PanelHead icon={Inbox} title="Kabar terbaru" />
        {info.length ? <Entries items={info} /> : <Empty icon={Inbox} title="Laporan dan hasil tugas staf akan muncul di sini." />}
      </Panel>
    </div>
  );
}

function Entries({ items }: { items: InboxItem[] }) {
  return (
    <ul>
      {items.map((i) => {
        const { icon: Icon, href, action } = KIND[i.kind];
        return (
          <li key={i.id} className="flex gap-3 border-t border-[var(--d-line)] p-4 first:border-t-0">
            <Icon className="mt-0.5 size-4 shrink-0 text-[var(--d-mute)]" aria-hidden="true" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h3 className="text-[15px] font-semibold wrap-anywhere">
                {i.title}{" "}
                {i.isNew ? <span className="ml-1 inline-block rounded-md bg-[var(--d-ink)] px-1.5 py-0.5 align-middle text-[11.5px] font-medium text-[var(--d-on-ink)]">Baru</span> : null}
              </h3>
              <p className="text-[14px] tabular-nums wrap-anywhere">{i.detail}</p>
              {i.aiSummary ? <p className="text-[13.5px] wrap-anywhere">Ringkasan AI: {i.aiSummary}</p> : null}
              <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px] text-[var(--d-mute)]">
                {formatWib(Date.parse(i.createdAt))}
                <Link href={href} className="inline-flex items-center gap-1 font-medium text-[var(--d-ink)] hover:underline">
                  {action} <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
