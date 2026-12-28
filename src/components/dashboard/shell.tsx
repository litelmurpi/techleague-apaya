"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Building2,
  CalendarClock,
  ChevronsUpDown,
  ClipboardCheck,
  ClipboardList,
  Coffee,
  Database,
  Inbox,
  LayoutDashboard,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  MessagesSquare,
  Plus,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  ShoppingBasket,
  Store,
  TrendingUp,
  UserRound,
  X,
  CircleAlert,
  CircleCheck,
  type LucideIcon,
} from "lucide-react";
import { BUSINESS_TYPE_LABEL, validateCustomWorkspace, type BusinessType, type Workspace } from "@/lib/workspace-model";
import { switchRole } from "@/lib/session-role";
import { formatPct, formatRupiah } from "@/lib/umkm-engine";
import { createBusiness, resetDemoSession, resetText, switchBusiness } from "@/lib/demo-reset";
import { refreshServerDrafts, useOpenDrafts, useServerDrafts } from "@/lib/server-drafts";
import { refreshBadges, useInboxNews, useOpenTasks } from "@/lib/badges";
import { actions, activeWorkspace, useAppState, useAutomationScheduler } from "@/lib/workspace-store";
import { Btn, Field, cx, inputCls } from "./ui";
import { ThemeToggle, useThemeScope } from "./theme-toggle";

type NavItem = { href: string; label: string; icon: LucideIcon; badge?: "drafts" | "tasks" | "inbox"; badgeLabel?: string; forStaff?: boolean; staffLabel?: string };

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "Kerja",
    items: [
      { href: "/dashboard", label: "Ringkasan", icon: LayoutDashboard },
      { href: "/dashboard/inbox", label: "Inbox", icon: Inbox, badge: "inbox", badgeLabel: "kabar belum dibaca" },
      { href: "/dashboard/pos", label: "POS", icon: ShoppingBasket, forStaff: true },
      { href: "/dashboard/tasks", label: "Tugas", icon: ClipboardList, badge: "tasks", badgeLabel: "tugas terbuka", forStaff: true },
      { href: "/dashboard/chat", label: "Chat HQ", icon: MessagesSquare, forStaff: true, staffLabel: "Asisten Staf" },
      {
        href: "/dashboard/approvals",
        label: "Persetujuan",
        icon: ClipboardCheck,
        badge: "drafts",
        badgeLabel: "draf perlu tindakan",
      },
      { href: "/dashboard/promo", label: "Promo & Poster", icon: Megaphone },
      { href: "/dashboard/evaluation", label: "Evaluasi", icon: TrendingUp },
      { href: "/dashboard/automations", label: "Otomasi", icon: CalendarClock },
    ],
  },
  {
    group: "Data",
    items: [
      { href: "/dashboard/data", label: "Data Usaha", icon: Database },
      { href: "/dashboard/audit", label: "Audit Log", icon: ScrollText },
    ],
  },
];

const ALL_ITEMS = NAV.flatMap((g) => g.items);
const BADGE_POLL_MS = 30_000;
const ROLE_SIMULATION = "Peran demo. Inbox, POS, Tugas, Chat HQ, Persetujuan, Evaluasi, Otomasi, Data Usaha, Audit Log dan analitik penjualan diperiksa server; bagian lain masih simulasi di browser.";

function BrandMark() {
  return (
    <span className="grid size-8 place-items-center rounded-[9px] bg-white text-[var(--d-rail)]" aria-hidden="true">
      <svg viewBox="0 0 20 20" className="size-[18px]" fill="currentColor">
        <rect x="2" y="2" width="7" height="7" rx="1.5" />
        <rect x="11" y="2" width="7" height="7" rx="3.5" />
        <rect x="2" y="11" width="7" height="7" rx="1.5" />
        <rect x="11" y="11" width="7" height="7" rx="1.5" opacity="0.45" />
      </svg>
    </span>
  );
}

function WsGlyph({ ws, className }: { ws: Workspace; className: string }) {
  if (ws.businessType === "FNB" || ws.businessType === "BAKERY") return <Coffee className={className} aria-hidden="true" />;
  if (ws.businessType === "RETAIL") return <Store className={className} aria-hidden="true" />;
  return <Building2 className={className} aria-hidden="true" />;
}

export function DashboardShell({ children }: { children: ReactNode }) {
  const state = useAppState();
  const { linked, known } = useServerDrafts(state ? activeWorkspace(state).presetKey : "");
  useAutomationScheduler(linked || !known);
  useThemeScope();
  const badges = { drafts: useOpenDrafts(), tasks: useOpenTasks().length, inbox: useInboxNews().length };
  const role = state?.role;
  // Every page starts from the role of the session, which this reads along with its drafts; without one the simulated role stays.
  useEffect(() => {
    if (role) void refreshServerDrafts();
  }, [role]);
  const pathname = usePathname();
  const router = useRouter();
  // PRD: the owner starts on the dashboard and staff at the till. Other owner pages stay reachable and say they are locked.
  useEffect(() => {
    if (role === "STAFF" && pathname === "/dashboard") router.replace("/dashboard/pos");
  }, [role, pathname, router]);
  useEffect(() => {
    if (!role) return;
    void refreshBadges();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refreshBadges();
    }, BADGE_POLL_MS);
    return () => clearInterval(timer);
  }, [role, pathname]);
  const [drawer, setDrawer] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const createRef = useRef<HTMLDialogElement>(null);
  const resetRef = useRef<HTMLDialogElement>(null);

  if (!state) {
    return (
      <div className="flex min-h-dvh bg-[var(--d-canvas)]" aria-busy="true">
        <div className="hidden w-[var(--d-rail-width)] shrink-0 bg-[var(--d-rail)] lg:block" />
        <div className="flex-1 p-6">
          <div className="h-8 w-48 rounded-md bg-[var(--d-soft-2)] d-pulse" />
          <div className="mt-6 h-28 rounded-[14px] bg-[var(--d-soft)] d-pulse" />
        </div>
      </div>
    );
  }

  const ws = activeWorkspace(state);
  const current = [...ALL_ITEMS].sort((a, b) => b.href.length - a.href.length).find((i) => pathname === i.href || pathname.startsWith(`${i.href}/`)) ?? ALL_ITEMS[0];
  const isChat = pathname === "/dashboard/chat";
  // Chat HQ is its own full-screen workspace with its own rail (Ringkasan and Antrean, for staff POS and Tugas, and Reset).
  if (isChat) return <>{children}</>;

  const nav = NAV.map((g) => ({ ...g, items: g.items.filter((i) => state.role === "OWNER" || i.forStaff) })).filter((g) => g.items.length > 0);
  const rail = (
    <nav aria-label="Navigasi dashboard" className="flex h-full flex-col gap-1 text-[var(--d-rail-ink)]">
      <div className="flex h-[var(--d-header-height)] items-center gap-2.5 px-4">
        <BrandMark />
        <span className="text-[15px] font-semibold tracking-[-0.01em]">AI Headquarters</span>
        <button
          type="button"
          onClick={() => setDrawer(false)}
          className="ml-auto grid size-9 place-items-center rounded-lg text-[var(--d-rail-mute)] hover:bg-[var(--d-rail-2)] lg:hidden"
          aria-label="Tutup menu"
        >
          <X className="size-5" aria-hidden="true" />
        </button>
      </div>

      <div className="relative px-3">
        <button
          type="button"
          onClick={() => setSwitcher((v) => !v)}
          aria-expanded={switcher}
          aria-controls="ws-switcher"
          className="flex w-full items-center gap-2.5 rounded-[10px] border border-[#26292a] bg-[var(--d-rail-2)] p-2 text-left hover:border-[#383b3c]"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[#262829]">
            <WsGlyph ws={ws} className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-medium">{ws.name}</span>
            <span className="block truncate text-[12px] text-[var(--d-rail-mute)]">
              {BUSINESS_TYPE_LABEL[ws.businessType]} · {ws.outletName}
            </span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-[var(--d-rail-mute)]" aria-hidden="true" />
        </button>
        {switcher ? (
          <>
            <button type="button" aria-label="Tutup pilihan usaha" className="fixed inset-0 z-40 cursor-default" onClick={() => setSwitcher(false)} />
            <div
              id="ws-switcher"
              className="absolute inset-x-3 top-full z-50 mt-1.5 overflow-hidden rounded-[12px] border border-[#2a2d2e] bg-[#151718] p-1 shadow-[0_12px_32px_rgba(0,0,0,0.45)] d-step-in"
              onKeyDown={(e) => e.key === "Escape" && setSwitcher(false)}
            >
              {state.workspaces.map((w) => {
                return (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => {
                      setSwitcher(false);
                      if (w.id !== ws.id) void switchBusiness(w);
                    }}
                    aria-current={w.id === ws.id}
                    className={cx("flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13.5px] hover:bg-[#222526]", w.id === ws.id && "bg-[#222526]")}
                  >
                    <WsGlyph ws={w} className="size-4 text-[var(--d-rail-mute)]" />
                    <span className="min-w-0 flex-1 truncate">{w.name}</span>
                    <span className="text-[11.5px] text-[var(--d-rail-mute)]">{w.presetKey === "custom" ? "Usaha sendiri" : BUSINESS_TYPE_LABEL[w.businessType]}</span>
                  </button>
                );
              })}
              {/* One per visitor, and only the owner makes it. */}
              {state.role === "OWNER" && !state.workspaces.some((w) => w.presetKey === "custom") ? (
                <>
                  <div className="my-1 h-px bg-[#2a2d2e]" />
                  <button
                    type="button"
                    onClick={() => {
                      setSwitcher(false);
                      createRef.current?.showModal();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13.5px] hover:bg-[#222526]"
                  >
                    <Plus className="size-4 text-[var(--d-rail-mute)]" aria-hidden="true" />
                    Buat usaha sendiri
                  </button>
                </>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      <div className="d-rail-scroll mt-3 flex-1 overflow-y-auto px-3">
        {nav.map((g) => (
          <div key={g.group} className="mb-4">
            <p className="px-2 pb-1.5 text-[11.5px] font-medium text-[var(--d-rail-mute)]">{g.group}</p>
            <ul className="flex flex-col gap-0.5">
              {g.items.map((item) => {
                const active = item === current;
                const count = item.badge ? badges[item.badge] : 0;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={() => setDrawer(false)}
                      aria-current={active ? "page" : undefined}
                      className={cx(
                        "flex h-9 items-center gap-2.5 rounded-lg px-2 text-[14px] transition-colors",
                        active ? "bg-[#232627] text-white" : "text-[#c9cbc7] hover:bg-[var(--d-rail-2)] hover:text-white"
                      )}
                    >
                      <item.icon className={cx("size-4", active ? "text-white" : "text-[var(--d-rail-mute)]")} aria-hidden="true" />
                      <span className="flex-1">{(state.role === "STAFF" && item.staffLabel) || item.label}</span>
                      {count > 0 ? (
                        <span className="min-w-5 rounded-md bg-[#2f3233] px-1.5 text-center font-mono text-[11.5px] tabular-nums text-white" aria-label={`${count} ${item.badgeLabel}`}>
                          {count}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-2 border-t border-[#202324] p-3">
        <div role="radiogroup" aria-label="Peran sesi" className="grid grid-cols-2 gap-1 rounded-[10px] bg-[var(--d-rail-2)] p-1">
          {(["OWNER", "STAFF"] as const).map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={state.role === r}
              onClick={() => void switchRole(r)}
              className={cx(
                "flex h-8 items-center justify-center gap-1.5 rounded-[7px] text-[13px] font-medium transition-colors",
                state.role === r ? "bg-white text-[#111211]" : "text-[var(--d-rail-mute)] hover:text-white"
              )}
            >
              {r === "OWNER" ? <ShieldCheck className="size-3.5" aria-hidden="true" /> : <UserRound className="size-3.5" aria-hidden="true" />}
              {r === "OWNER" ? "Pemilik" : "Staf"}
            </button>
          ))}
        </div>
        <p className="hidden px-1 text-[12px] leading-snug text-[var(--d-rail-mute)] lg:block">{ROLE_SIMULATION}</p>
        <div className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={() => resetRef.current?.showModal()}
            className="flex h-9 items-center gap-2 rounded-lg px-2 text-[13px] text-[#c9cbc7] hover:bg-[var(--d-rail-2)] hover:text-white"
          >
            <RotateCcw className="size-4 text-[var(--d-rail-mute)]" aria-hidden="true" />
            Reset demo
          </button>
          <Link href="/login" className="flex h-9 items-center gap-2 rounded-lg px-2 text-[13px] text-[#c9cbc7] hover:bg-[var(--d-rail-2)] hover:text-white">
            <LogOut className="size-4 text-[var(--d-rail-mute)]" aria-hidden="true" />
            Keluar
          </Link>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="d-app flex min-h-dvh bg-[var(--d-canvas)] text-[var(--d-ink)]">
      <aside className="sticky top-0 hidden h-dvh w-[var(--d-rail-width)] shrink-0 bg-[var(--d-rail)] lg:block">{rail}</aside>

      <div
        className={cx("fixed inset-0 z-50 lg:hidden", drawer ? "pointer-events-auto" : "pointer-events-none")}
        aria-hidden={!drawer}
        inert={!drawer}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label="Tutup menu"
          onClick={() => setDrawer(false)}
          className={cx("absolute inset-0 bg-black/45 transition-opacity duration-200", drawer ? "opacity-100" : "opacity-0")}
        />
        <aside className={cx("absolute inset-y-0 left-0 w-[280px] max-w-[86vw] bg-[var(--d-rail)] transition-transform duration-300 ease-[var(--hq-ease)]", drawer ? "translate-x-0" : "-translate-x-full")}>
          {rail}
        </aside>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex min-h-[var(--d-header-height)] shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--d-line)] bg-[var(--d-canvas)]/92 px-4 py-2 backdrop-blur-md sm:px-6 lg:flex-nowrap lg:py-0">
          <button
            type="button"
            onClick={() => setDrawer(true)}
            className="-ml-1 grid size-9 place-items-center rounded-lg hover:bg-[var(--d-soft)] lg:hidden"
            aria-label="Buka menu"
            aria-expanded={drawer}
          >
            <Menu className="size-5" aria-hidden="true" />
          </button>
          <h1 className="flex min-w-0 items-center gap-2 text-[15px] font-semibold">
            <current.icon className="size-4 shrink-0 text-[var(--d-mute)]" aria-hidden="true" />
            <span className="truncate">{current.label}</span>
          </h1>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {state.role === "OWNER" ? (
              <>
                <span className="hidden h-7 items-center gap-1.5 rounded-md border border-[var(--d-line)] bg-[var(--d-surface)] px-2 text-[12.5px] tabular-nums text-[var(--d-mute)] md:inline-flex">
                  Margin min. <b className="font-semibold text-[var(--d-ink)]">{formatPct(ws.policy.marginThresholdPct, Number.isInteger(ws.policy.marginThresholdPct) ? 0 : 2)}</b>
                </span>
                <span className="hidden h-7 items-center gap-1.5 rounded-md border border-[var(--d-line)] bg-[var(--d-surface)] px-2 text-[12.5px] tabular-nums text-[var(--d-mute)] md:inline-flex">
                  Batas belanja{" "}
                  <b className="font-semibold text-[var(--d-ink)]">{ws.policy.spendingLimitIdr === null ? "tanpa batas" : formatRupiah(ws.policy.spendingLimitIdr)}</b>
                </span>
              </>
            ) : null}
            <span className="inline-flex h-7 items-center rounded-md bg-[var(--d-soft-2)] px-2 text-[12px] font-medium text-[var(--d-mute)]">{ws.presetKey === "custom" ? "Sesi demo" : "Data contoh"}</span>
            <ThemeToggle className="h-7 rounded-md border border-[var(--d-line)] bg-[var(--d-surface)] px-2 text-[12.5px] font-medium text-[var(--d-mute)] hover:text-[var(--d-ink)]" showLabel />
            <span
              className={cx(
                "inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium",
                state.role === "OWNER" ? "bg-[var(--d-ink)] text-[var(--d-on-ink)]" : "bg-[var(--d-warn-bg)] text-[var(--d-warn)]"
              )}
            >
              {state.role === "OWNER" ? <ShieldCheck className="size-3.5" aria-hidden="true" /> : <Lock className="size-3.5" aria-hidden="true" />}
              {state.role === "OWNER" ? "Pemilik" : "Staf"}
            </span>
          </div>
          <p className="basis-full text-[12px] leading-snug text-[var(--d-mute)] lg:hidden">{ROLE_SIMULATION}</p>
        </header>

        <NoticeBar />

        <main id="main" className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-6">
          {children}
        </main>
      </div>

      <CreateWorkspaceDialog dialogRef={createRef} />

      <dialog ref={resetRef} className="d-dialog w-[min(420px,calc(100vw-32px))] rounded-[16px] border border-[var(--d-line)] bg-[var(--d-surface)] p-0 text-[var(--d-ink)] shadow-[0_24px_60px_rgba(0,0,0,0.2)]">
        <form method="dialog" className="flex flex-col gap-4 p-5">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold">
            <RotateCcw className="size-4" aria-hidden="true" />
            Reset sesi demo
          </h2>
          <p className="text-[14px] text-[var(--d-mute)]">
            {resetText(ws)}
          </p>
          <div className="flex justify-end gap-2">
            <Btn type="submit" value="cancel">
              Batal
            </Btn>
            <Btn type="submit" variant="danger" icon={RotateCcw} onClick={() => void resetDemoSession()}>
              Reset sesi
            </Btn>
          </div>
        </form>
      </dialog>
    </div>
  );
}

export function NoticeBar() {
  const state = useAppState();
  const notice = state?.notice;
  if (!notice) return <div role="status" aria-live="polite" className="sr-only" />;
  const ok = notice.kind === "ok";
  return (
    <div role="status" aria-live="polite" className="px-4 pt-3 sm:px-6">
      <div
        key={notice.at}
        className={cx(
          "d-step-in flex items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-[14px]",
          ok ? "border-[var(--d-ok-line)] bg-[var(--d-ok-bg)] text-[var(--d-ok-ink)]" : "border-[var(--d-danger-line)] bg-[var(--d-danger-bg)] text-[var(--d-danger-ink)]"
        )}
      >
        {ok ? <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
        <span className="flex-1">{notice.text}</span>
        <button type="button" onClick={() => actions.dismissNotice()} className="-my-1 grid size-7 place-items-center rounded-md hover:bg-black/5" aria-label="Tutup pemberitahuan">
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function CreateWorkspaceDialog({ dialogRef }: { dialogRef: React.RefObject<HTMLDialogElement | null> }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const f = new FormData(form);
    const limitRaw = String(f.get("limit") ?? "").replace(/\D/g, "");
    const input = {
      name: String(f.get("name") ?? ""),
      businessType: String(f.get("type")) as BusinessType,
      marginThresholdPct: Number(String(f.get("margin") ?? "").replace(",", ".")),
      spendingLimitIdr: limitRaw ? Number(limitRaw) : null,
    };
    const err = validateCustomWorkspace(input);
    setError(err);
    if (err) return;
    setBusy(true);
    try {
      await createBusiness(input);
    } catch (e) {
      return setError(e instanceof Error ? e.message : "Usaha belum dibuat. Coba lagi.");
    } finally {
      setBusy(false);
    }
    form.reset();
    dialogRef.current?.close();
    router.push("/dashboard/data"); // empty, so the menu comes first
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="create-ws-title"
      className="d-dialog w-[min(460px,calc(100vw-32px))] rounded-[16px] border border-[var(--d-line)] bg-[var(--d-surface)] p-0 text-[var(--d-ink)] shadow-[0_24px_60px_rgba(0,0,0,0.2)]"
      onClose={() => setError(null)}
    >
      <form onSubmit={submit} className="flex flex-col gap-4 p-5" noValidate>
        <h2 id="create-ws-title" className="flex items-center gap-2 text-[16px] font-semibold">
          <Building2 className="size-4" aria-hidden="true" />
          Buat usaha sendiri
        </h2>
        <p className="-mt-2 text-[13.5px] text-[var(--d-mute)]">Mulai kosong, lalu isi menu, stok dan supplier sendiri. Tersimpan di server selama 24 jam.</p>
        <Field label="Nama usaha">
          <input name="name" required minLength={3} maxLength={60} autoComplete="organization" className={inputCls} placeholder="Kopi Teras Rumah" />
        </Field>
        <Field label="Jenis usaha">
          <select name="type" defaultValue="FNB" className={inputCls}>
            {(Object.keys(BUSINESS_TYPE_LABEL) as BusinessType[]).map((t) => (
              <option key={t} value={t}>
                {BUSINESS_TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Batas margin (%)">
            <input name="margin" inputMode="decimal" defaultValue="35" className={inputCls} />
          </Field>
          <Field label="Batas belanja (Rp)" hint="Kosongkan bila tanpa batas">
            <input name="limit" inputMode="numeric" defaultValue="300000" className={inputCls} />
          </Field>
        </div>
        {error ? (
          <p role="alert" className="flex items-center gap-2 text-[13.5px] text-[var(--d-danger)]">
            <CircleAlert className="size-4" aria-hidden="true" />
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Btn onClick={() => dialogRef.current?.close()}>Batal</Btn>
          <Btn type="submit" variant="primary" icon={Plus} disabled={busy}>
            {busy ? "Membuat…" : "Buat usaha"}
          </Btn>
        </div>
      </form>
    </dialog>
  );
}
