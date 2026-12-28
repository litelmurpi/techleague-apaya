"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowDownUp, Ban, Boxes, CircleCheck, Minus, PackageCheck, PackagePlus, Plus, ReceiptText, ShoppingBasket } from "lucide-react";
import { ApiFailure, api } from "@/lib/api";
import { formatQty, formatRupiah, type BaseUnit } from "@/lib/umkm-engine";
import { ErrorText, ServerGate, messageOf, useIdempotentWrite, useServerData, type Session } from "./server-data";
import { Btn, Empty, Field, Panel, PanelHead, StatusBadge, cx, inputCls, numCls, tdCls, thCls } from "./ui";

// Flow adapted from Sandy's Kedai De Santos cashier: menu grid on the left, cart with cash change on the right,
// and a bottom bar that opens the cart on narrow screens.

type MenuItem = {
  id: string;
  name: string;
  isBundle: boolean;
  priceIdr: number | null;
  components: { itemId: string; name: string; qty: number; unit: BaseUnit }[];
  maxQty: number;
  unavailableReason: "NO_PRICE" | "DATA_INCOMPLETE" | "OUT_OF_STOCK" | null;
};
type Receipt = {
  saleId: string;
  status: "COMMITTED" | "VOIDED";
  version: number;
  lines: { name: string; qty: number; priceIdr: number; lineTotalIdr: number }[];
  totalIdr: number;
  promoRef: string | null;
  voidReason: string | null;
  createdAt: string;
};
/** A plan the owner has cleared for sale, at its promo price. */
type Promo = { planId: string; offerId: string; offerName: string; priceIdr: number; targetQty: number; maxQty: number };
type StockRow = { itemId: string; name: string; unit: BaseUnit; available: number | null; asOf: string; unitCostIdr?: number | null };
type Movement = {
  movementId: string;
  name: string;
  unit: BaseUnit;
  kind: "SALE" | "VOID" | "RECEIPT" | "ADJUSTMENT";
  delta: number;
  balanceAfter: number;
  reason: string | null;
  createdAt: string;
};
/** A purchase order that still waits for goods. Only the owner gets the supplier. */
type OpenOrder = {
  poRef: string;
  poNumber: string;
  orderedAt: string;
  supplierName?: string;
  lines: { itemId: string; name: string; unit: BaseUnit; ordered: number; received: number; remaining: number }[];
};
type PosData = { session: Session; orders: OpenOrder[]; menu: MenuItem[]; promos: Promo[]; sales: Receipt[]; stock: StockRow[]; movements: Movement[] };

const REASON_LABEL = { NO_PRICE: "Belum ada harga", DATA_INCOMPLETE: "Data belum lengkap", OUT_OF_STOCK: "Bahan habis" };
const KIND_LABEL = { SALE: "Penjualan", VOID: "Pembatalan", RECEIPT: "Barang masuk", ADJUSTMENT: "Koreksi" };
const TABS = [
  { id: "sell", label: "Kasir", icon: ShoppingBasket },
  { id: "sales", label: "Transaksi", icon: ReceiptText },
  { id: "stock", label: "Stok", icon: Boxes },
] as const;
const QUICK_CASH = [20_000, 50_000, 100_000];
const INPUT_UNITS: Record<BaseUnit, string[]> = { g: ["g", "kg"], ml: ["ml", "L"], pcs: ["pcs"] };

const time = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });
const when = (iso: string) => time.format(new Date(iso));

async function fetchData(session: Session): Promise<PosData> {
  const [menu, promos, sales, stock, movements, orders] = await Promise.all([
    api<{ items: MenuItem[] }>("/api/catalog"),
    api<{ items: Promo[] }>("/api/pos/promos"),
    api<{ items: Receipt[] }>("/api/pos/sales"),
    api<{ items: StockRow[] }>("/api/inventory"),
    api<{ items: Movement[] }>("/api/inventory/movements"),
    api<{ items: OpenOrder[] }>("/api/inventory/receipts"),
  ]);
  return { session, menu: menu.items, promos: promos.items, sales: sales.items, stock: stock.items, movements: movements.items, orders: orders.items };
}

export function Pos() {
  const source = useServerData(fetchData);
  return (
    <ServerGate source={source} label="POS" signedOut="POS menyimpan transaksi di server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {(data) => <PosTabs data={data} refresh={source.refresh} />}
    </ServerGate>
  );
}

function PosTabs({ data, refresh }: { data: PosData; refresh: () => Promise<void> }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("sell");
  const isOwner = data.session.actor.role === "OWNER";
  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="POS" className="flex gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              id={`pos-tab-${t.id}`}
              role="tab"
              type="button"
              aria-selected={tab === t.id}
              aria-controls={`pos-panel-${t.id}`}
              onClick={() => setTab(t.id)}
              className={cx(
                "inline-flex h-10 items-center gap-2 rounded-lg px-3 text-[13.5px] font-medium transition-colors",
                tab === t.id ? "bg-[var(--d-ink)] text-[var(--d-on-ink)]" : "border border-[var(--d-line)] bg-[var(--d-surface)] hover:bg-[var(--d-soft)]"
              )}
            >
              <t.icon className="size-4" aria-hidden="true" />
              {t.label}
            </button>
          ))}
        </div>
        <p className="text-[13px] text-[var(--d-mute)]">{data.session.outlet.name}</p>
      </div>
      {/* The till stays mounted so switching tabs does not empty the cart. */}
      <div role="tabpanel" id="pos-panel-sell" aria-labelledby="pos-tab-sell" hidden={tab !== "sell"}>
        <Till menu={data.menu} promos={data.promos} onChanged={refresh} />
      </div>
      {tab === "sales" ? (
        <div role="tabpanel" id="pos-panel-sales" aria-labelledby="pos-tab-sales">
          <Sales sales={data.sales} canVoid={isOwner} onChanged={refresh} />
        </div>
      ) : null}
      {tab === "stock" ? (
        <div role="tabpanel" id="pos-panel-stock" aria-labelledby="pos-tab-stock">
          <Stock stock={data.stock} orders={data.orders} movements={data.movements} isOwner={isOwner} onChanged={refresh} />
        </div>
      ) : null}
    </div>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      className="d-dialog w-[min(440px,calc(100vw-24px))] rounded-[16px] border border-[var(--d-line)] bg-[var(--d-surface)] p-0 text-[var(--d-ink)] shadow-[0_24px_60px_rgba(0,0,0,0.2)]"
    >
      {children}
    </dialog>
  );
}

// ---------------------------------------------------------------------------
// Till
// ---------------------------------------------------------------------------

type Cart = Record<string, number>;

function Till({ menu, promos, onChanged }: { menu: MenuItem[]; promos: Promo[]; onChanged: () => Promise<void> }) {
  const [cart, setCart] = useState<Cart>({});
  const [promoId, setPromoId] = useState("");
  const [cash, setCash] = useState("");
  const [cartOpen, setCartOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ receipt: Receipt & { replayed: boolean }; change: number | null } | null>(null);
  const write = useIdempotentWrite();

  // Prices always come from the loaded menu, so a refresh updates the cart too.
  const chosen = promos.find((p) => p.planId === promoId);
  const lines = menu.flatMap((item) => {
    const price = chosen?.offerId === item.id ? chosen.priceIdr : item.priceIdr;
    return cart[item.id] && price !== null ? [{ item, price, qty: cart[item.id] }] : [];
  });
  const promo = chosen && cart[chosen.offerId] ? chosen : undefined; // a promo counts only while its menu is in the cart
  const maxOf = (item: MenuItem) => (chosen?.offerId === item.id ? chosen.maxQty : item.maxQty);
  const total = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const count = lines.reduce((s, l) => s + l.qty, 0);
  const received = Number(cash.replace(/\D/g, "")) || 0;

  const change = (item: MenuItem, delta: number) => {
    setError(null);
    const qty = Math.max(0, Math.min(maxOf(item), (cart[item.id] ?? 0) + delta));
    setCart({ ...cart, [item.id]: qty });
    if (qty === 0 && chosen?.offerId === item.id) setPromoId("");
  };

  const pickPromo = (planId: string) => {
    const next = promos.find((p) => p.planId === planId);
    setError(null);
    setPromoId(planId);
    if (next) setCart((c) => ({ ...c, [next.offerId]: Math.min(next.maxQty, c[next.offerId] || 1) }));
  };
  const empty = () => {
    setCart({});
    setPromoId("");
  };

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const receipt = await write<Receipt & { replayed: boolean }>("/api/pos/sales", {
        cart: lines.map((l) => ({ offerId: l.item.id, qty: l.qty, sellingPriceIdr: l.price })),
        ...(promo ? { promoRef: promo.planId } : {}),
      });
      setDone({ receipt, change: received > 0 ? received - receipt.totalIdr : null });
      empty();
      setCash("");
      setCartOpen(false);
      await onChanged();
    } catch (e) {
      setError(messageOf(e));
      if (e instanceof ApiFailure && e.status === 409) await onChanged();
    } finally {
      setBusy(false);
    }
  }

  const cartPanel = (idPrefix: string) => (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex min-h-8 items-center justify-between">
        <h2 className="text-[16px] font-semibold">Pesanan baru</h2>
        {count > 0 ? (
          <Btn size="sm" variant="ghost" disabled={busy} onClick={empty}>
            Kosongkan
          </Btn>
        ) : null}
      </div>
      {lines.length === 0 ? (
        <p className="rounded-[10px] bg-[var(--d-soft)] px-4 py-8 text-center text-[14px] text-[var(--d-mute)]">Ketuk menu untuk menambahkan.</p>
      ) : (
        <ul className="d-scroll max-h-[38vh] overflow-y-auto">
          {lines.map(({ item, price, qty }) => (
            <li key={item.id} className="flex items-center gap-3 border-b border-[var(--d-line)] py-2.5 last:border-b-0">
              <div className="min-w-0 flex-1">
                <p className="text-[14.5px] font-medium leading-tight">{item.name}</p>
                <p className="text-[13px] tabular-nums text-[var(--d-mute)]">{formatRupiah(price * qty)}
                  {promo?.offerId === item.id ? " · harga promo" : ""}
                </p>
              </div>
              <button type="button" disabled={busy} onClick={() => change(item, -1)} aria-label={`Kurangi ${item.name}`} className="grid size-10 place-items-center rounded-[9px] border border-[var(--d-line-strong)] hover:bg-[var(--d-soft)]">
                <Minus className="size-4" aria-hidden="true" />
              </button>
              <span className="w-7 text-center text-[15px] font-semibold tabular-nums" aria-label={`Jumlah ${item.name}`}>
                {qty}
              </span>
              <button type="button" disabled={busy || qty >= maxOf(item)} onClick={() => change(item, 1)} aria-label={`Tambah ${item.name}`} className="grid size-10 place-items-center rounded-[9px] border border-[var(--d-line-strong)] hover:bg-[var(--d-soft)] disabled:cursor-not-allowed disabled:opacity-40">
                <Plus className="size-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {promos.length > 0 ? (
        <Field label="Promo" hint="Penjualan tercatat sebagai hasil promo ini.">
          <select value={promo?.planId ?? ""} disabled={busy} onChange={(e) => pickPromo(e.target.value)} className={inputCls}>
            <option value="">Tanpa promo</option>
            {promos.map((p) => (
              <option key={p.planId} value={p.planId} disabled={p.maxQty === 0}>
                {`${p.offerName} · ${formatRupiah(p.priceIdr)} · target ${p.targetQty}${p.maxQty === 0 ? " · bahan habis" : ""}`}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <div className="flex items-baseline justify-between">
        <span className="text-[14px] text-[var(--d-mute)]">Total</span>
        <span className="text-[24px] font-semibold tabular-nums">{formatRupiah(total)}</span>
      </div>
      <Field label="Uang diterima (opsional)" hint="Hanya untuk menghitung kembalian.">
        <input id={`${idPrefix}-cash`} inputMode="numeric" value={received ? received.toLocaleString("id-ID") : ""} onChange={(e) => setCash(e.target.value)} placeholder="0" className={inputCls} />
      </Field>
      {count > 0 ? (
        <div className="flex flex-wrap gap-2">
          <Btn size="sm" onClick={() => setCash(String(total))}>Uang pas</Btn>
          {QUICK_CASH.filter((v) => v > total).map((v) => (
            <Btn key={v} size="sm" onClick={() => setCash(String(v))}>
              {formatRupiah(v)}
            </Btn>
          ))}
        </div>
      ) : null}
      {received > 0 && count > 0 ? (
        <p className={cx("flex justify-between rounded-[10px] px-3 py-2.5 text-[15px] font-semibold", received >= total ? "bg-[var(--d-ok-bg)] text-[var(--d-ok)]" : "bg-[var(--d-warn-bg)] text-[var(--d-warn)]")}>
          <span>{received >= total ? "Kembalian" : "Kurang"}</span>
          <span className="tabular-nums">{formatRupiah(Math.abs(received - total))}</span>
        </p>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
      <Btn variant="primary" className="h-12 w-full text-[15px]" disabled={busy || count === 0 || (received > 0 && received < total)} onClick={submit}>
        {busy ? "Menyimpan…" : "Simpan transaksi"}
      </Btn>
    </div>
  );

  return (
    <div className="grid gap-4 pb-20 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start lg:pb-0">
      {menu.length === 0 ? (
        <Panel>
          <Empty icon={ShoppingBasket} title="Belum ada menu aktif di outlet ini." />
        </Panel>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
          {menu.map((item) => {
            const qty = cart[item.id] ?? 0;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={busy || item.unavailableReason !== null || qty >= item.maxQty}
                  onClick={() => change(item, 1)}
                  className="relative flex h-full min-h-32 w-full flex-col items-start gap-1 rounded-[var(--hq-radius-panel)] border border-[var(--d-line)] bg-[var(--d-surface)] p-4 text-left transition-colors hover:border-[var(--d-line-strong)] hover:bg-[var(--d-soft)] disabled:cursor-not-allowed disabled:bg-[var(--d-soft)] disabled:text-[var(--d-mute)]"
                >
                  {qty > 0 ? (
                    <span className="absolute right-3 top-3 grid h-6 min-w-6 place-items-center rounded-md bg-[var(--d-ink)] px-1.5 text-[13px] font-semibold tabular-nums text-[var(--d-on-ink)]">{qty}</span>
                  ) : null}
                  <span className="pr-7 text-[15px] font-semibold leading-snug">{item.name}</span>
                  <span className="text-[15px] tabular-nums">{item.priceIdr === null ? "Tanpa harga" : formatRupiah(item.priceIdr)}</span>
                  <span className={cx("mt-auto text-[12.5px]", item.unavailableReason ? "text-[var(--d-danger)]" : "text-[var(--d-mute)]")}>
                    {item.unavailableReason ? REASON_LABEL[item.unavailableReason] : `Cukup untuk ${item.maxQty}`}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <Panel className="hidden lg:sticky lg:top-[calc(var(--d-header-height)+1rem)] lg:block">{cartPanel("side")}</Panel>

      {count > 0 && !cartOpen ? (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-[var(--d-line)] bg-[var(--d-surface)] p-3 lg:hidden">
          <Btn variant="primary" className="h-12 w-full justify-between text-[15px]" onClick={() => setCartOpen(true)}>
            <span>{count} item</span>
            <span className="tabular-nums">Lihat pesanan · {formatRupiah(total)}</span>
          </Btn>
        </div>
      ) : null}
      {cartOpen ? (
        <Dialog title="Pesanan" onClose={() => setCartOpen(false)}>
          {cartPanel("sheet")}
          <form method="dialog" className="px-4 pb-4">
            <Btn type="submit" className="w-full">Kembali ke menu</Btn>
          </form>
        </Dialog>
      ) : null}

      {done ? (
        <Dialog title="Transaksi tersimpan" onClose={() => setDone(null)}>
          <form method="dialog" className="flex flex-col items-center gap-3 p-6 text-center">
            <CircleCheck className="size-9 text-[var(--d-ok)]" aria-hidden="true" />
            <h2 className="text-[17px] font-semibold">Transaksi tersimpan</h2>
            <p className="text-[14px] text-[var(--d-mute)]">{done.receipt.lines.map((l) => `${l.qty}× ${l.name}`).join(", ")}</p>
            <p className="text-[24px] font-semibold tabular-nums">{formatRupiah(done.receipt.totalIdr)}</p>
            {done.receipt.replayed ? (
              <p className="rounded-[10px] bg-[var(--d-warn-bg)] px-3 py-2.5 text-[13.5px] text-[var(--d-warn)]">
                Sudah tercatat dari percobaan sebelumnya, jadi tidak dicatat lagi. Kalau ini pesanan lain yang sama, catat sekali lagi.
              </p>
            ) : null}
            {done.change !== null ? (
              <p className="w-full rounded-[10px] bg-[var(--d-ok-bg)] px-3 py-2.5 text-[16px] font-semibold tabular-nums text-[var(--d-ok)]">Kembalian {formatRupiah(done.change)}</p>
            ) : null}
            <Btn type="submit" variant="primary" autoFocus className="mt-1 h-11 w-full">
              Pesanan baru
            </Btn>
          </form>
        </Dialog>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sales history and void
// ---------------------------------------------------------------------------

function Sales({ sales, canVoid, onChanged }: { sales: Receipt[]; canVoid: boolean; onChanged: () => Promise<void> }) {
  const [target, setTarget] = useState<Receipt | null>(null);
  return (
    <Panel>
      <PanelHead icon={ReceiptText} title="Transaksi terbaru" meta={canVoid ? undefined : "Pembatalan hanya oleh pemilik"} />
      {sales.length === 0 ? (
        <Empty icon={ReceiptText} title="Belum ada transaksi." />
      ) : (
        <ul>
          {sales.map((s) => (
            <li key={s.saleId} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--d-line)] px-4 py-3 last:border-b-0">
              <div className="min-w-0 flex-1 basis-56">
                <p className={cx("text-[14.5px] font-medium", s.status === "VOIDED" && "text-[var(--d-mute)] line-through")}>{s.lines.map((l) => `${l.qty}× ${l.name}`).join(", ")}</p>
                <p className="text-[13px] text-[var(--d-mute)]">
                  {when(s.createdAt)}
                  {s.promoRef ? " · Promo" : ""}
                  {s.voidReason ? ` · ${s.voidReason}` : ""}
                </p>
              </div>
              <span className="text-[15px] font-semibold tabular-nums">{formatRupiah(s.totalIdr)}</span>
              {s.status === "VOIDED" ? (
                <StatusBadge status="REJECTED" label="Dibatalkan" />
              ) : canVoid ? (
                <Btn size="sm" variant="danger" icon={Ban} onClick={() => setTarget(s)}>
                  Batalkan
                </Btn>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {target ? <VoidDialog sale={target} onClose={() => setTarget(null)} onChanged={onChanged} /> : null}
    </Panel>
  );
}

function VoidDialog({ sale, onClose, onChanged }: { sale: Receipt; onClose: () => void; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = useIdempotentWrite();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get("reason") ?? "");
    setBusy(true);
    setError(null);
    try {
      await write(`/api/pos/sales/${sale.saleId}/void`, { reason, version: sale.version });
      await onChanged();
      onClose();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Batalkan transaksi" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-5">
        <h2 className="text-[16px] font-semibold">Batalkan transaksi {formatRupiah(sale.totalIdr)}?</h2>
        <p className="text-[14px] text-[var(--d-mute)]">Bahan dikembalikan sesuai pemakaian saat transaksi. Catatan transaksi tetap tersimpan.</p>
        <Field label="Alasan">
          <input name="reason" required minLength={3} maxLength={300} autoFocus className={inputCls} placeholder="Salah input pesanan" />
        </Field>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Kembali</Btn>
          <Btn type="submit" variant="danger" icon={Ban} disabled={busy}>
            {busy ? "Membatalkan…" : "Batalkan transaksi"}
          </Btn>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Stock and ledger
// ---------------------------------------------------------------------------

function Stock({ stock, orders, movements, isOwner, onChanged }: { stock: StockRow[]; orders: OpenOrder[]; movements: Movement[]; isOwner: boolean; onChanged: () => Promise<void> }) {
  const [arrived, setArrived] = useState<string | null>(null); // kept here: the list goes when the last order is complete
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px] xl:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        {orders.length > 0 || arrived ? <OpenOrders orders={orders} notice={arrived} onDone={setArrived} onChanged={onChanged} /> : null}
        <Panel>
          <PanelHead icon={Boxes} title="Stok bahan" />
          <div className="d-scroll overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={thCls}>Bahan</th>
                  <th className={cx(thCls, "text-right")}>Tersedia</th>
                  {isOwner ? <th className={cx(thCls, "text-right")}>Biaya per satuan</th> : null}
                  <th className={thCls}>Diperbarui</th>
                </tr>
              </thead>
              <tbody>
                {stock.map((s) => (
                  <tr key={s.itemId} className="border-t border-[var(--d-line)]">
                    <td className={tdCls}>{s.name}</td>
                    <td className={cx(tdCls, numCls, "font-semibold", s.available === 0 && "text-[var(--d-danger)]")}>{s.available === null ? "Belum diisi" : formatQty(s.available, s.unit)}</td>
                    {isOwner ? <td className={cx(tdCls, numCls)}>{s.unitCostIdr == null ? "Belum diisi" : formatRupiah(s.unitCostIdr)}</td> : null}
                    <td className={cx(tdCls, "whitespace-nowrap text-[13px] text-[var(--d-mute)]")}>{when(s.asOf)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel>
          <PanelHead icon={ArrowDownUp} title="Riwayat stok" />
          {movements.length === 0 ? (
            <Empty icon={ArrowDownUp} title="Belum ada perubahan stok." />
          ) : (
            <div className="d-scroll overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={thCls}>Waktu</th>
                    <th className={thCls}>Bahan</th>
                    <th className={thCls}>Jenis</th>
                    <th className={cx(thCls, "text-right")}>Perubahan</th>
                    <th className={cx(thCls, "text-right")}>Sisa</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((m) => (
                    <tr key={m.movementId} className="border-t border-[var(--d-line)]">
                      <td className={cx(tdCls, "whitespace-nowrap text-[13px] text-[var(--d-mute)]")}>{when(m.createdAt)}</td>
                      <td className={tdCls}>{m.name}</td>
                      <td className={tdCls}>
                        {KIND_LABEL[m.kind]}
                        {m.reason ? <span className="block text-[12.5px] text-[var(--d-mute)]">{m.reason}</span> : null}
                      </td>
                      <td className={cx(tdCls, numCls, m.delta > 0 && "text-[var(--d-ok)]")}>
                        {m.delta > 0 ? "+" : "−"}
                        {formatQty(Math.abs(m.delta), m.unit)}
                      </td>
                      <td className={cx(tdCls, numCls, "font-semibold")}>{formatQty(m.balanceAfter, m.unit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
      <StockForm stock={stock} orders={orders} isOwner={isOwner} onChanged={onChanged} />
    </div>
  );
}

/** 10.000 ml is typed as 10 L. */
const bigUnit = (qty: number, unit: BaseUnit) => (unit !== "pcs" && qty >= 1000 ? { unit: INPUT_UNITS[unit][1], factor: 1000 } : { unit: unit as string, factor: 1 });

function OpenOrders({ orders, notice, onDone, onChanged }: { orders: OpenOrder[]; notice: string | null; onDone: (notice: string) => void; onChanged: () => Promise<void> }) {
  const [targetId, setTargetId] = useState("");
  const target = orders.find((o) => o.poRef === targetId);
  return (
    <Panel>
      <PanelHead icon={PackageCheck} title="Menunggu barang datang" meta={orders.length ? `${orders.length} PO` : "Semua PO sudah datang"} />
      {notice ? (
        <p role="status" className="flex items-center gap-2 border-b border-[var(--d-line)] px-4 py-2.5 text-[13.5px] text-[var(--d-ok)] last:border-b-0">
          <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
          {notice}
        </p>
      ) : null}
      <ul className="empty:hidden">
        {orders.map((order) => (
          <li key={order.poRef} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--d-line)] px-4 py-3 last:border-b-0">
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-mono text-[13px] font-medium">{order.poNumber}</p>
              <p className="text-[13px] text-[var(--d-mute)]">
                {order.supplierName ? `${order.supplierName} · ` : ""}
                {when(order.orderedAt)}
              </p>
              <ul className="mt-1 text-[14px] tabular-nums">
                {order.lines.map((l) => (
                  <li key={l.itemId}>
                    {l.name}: {l.remaining > 0 ? `kurang ${formatQty(l.remaining, l.unit)}` : "sudah lengkap"}
                    {l.received > 0 && l.remaining > 0 ? <span className="text-[var(--d-mute)]"> dari {formatQty(l.ordered, l.unit)}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
            <Btn icon={PackagePlus} onClick={() => setTargetId(order.poRef)}>
              Catat barang datang
            </Btn>
          </li>
        ))}
      </ul>
      {target ? <ReceiveDialog order={target} onClose={() => setTargetId("")} onDone={onDone} onChanged={onChanged} /> : null}
    </Panel>
  );
}

function ReceiveDialog({ order, onClose, onDone, onChanged }: { order: OpenOrder; onClose: () => void; onDone: (notice: string) => void; onChanged: () => Promise<void> }) {
  const lines = order.lines.filter((l) => l.remaining > 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = useIdempotentWrite();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const typed = lines.map((l) => ({ itemId: l.itemId, qty: Number(String(f.get(l.itemId) ?? "").trim().replace(",", ".") || "0"), unit: bigUnit(l.remaining, l.unit).unit }));
    if (typed.some((l) => !(l.qty >= 0))) return setError("Jumlah harus berupa angka.");
    const items = typed.filter((l) => l.qty > 0);
    if (items.length === 0) return setError("Isi jumlah minimal satu bahan yang datang.");
    const note = String(f.get("note") ?? "").trim();
    setBusy(true);
    setError(null);
    try {
      const { replayed } = await write<{ replayed: boolean }>("/api/inventory/receipts", { items, poRef: order.poRef, reason: `Barang ${order.poNumber}${note ? `: ${note}` : ""}` });
      onDone(replayed ? `Barang ${order.poNumber} sudah tercatat dari percobaan sebelumnya, jadi stok tidak ditambah lagi.` : `Barang ${order.poNumber} dicatat. Stok sudah bertambah.`);
      await onChanged();
      onClose();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
      if (err instanceof ApiFailure && err.status === 409) await onChanged();
    }
  }

  return (
    <Dialog title="Catat barang datang" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-5">
        <div>
          <h2 className="text-[16px] font-semibold">Barang datang</h2>
          <p className="font-mono text-[13px] text-[var(--d-mute)]">{order.poNumber}</p>
        </div>
        <p className="text-[14px] text-[var(--d-mute)]">Hitung barangnya dulu, lalu isi jumlah yang benar-benar datang. Isi 0 kalau belum datang; sisanya bisa dicatat nanti.</p>
        {lines.map((l) => {
          const { unit, factor } = bigUnit(l.remaining, l.unit);
          return (
            <Field key={l.itemId} label={`${l.name} (${unit})`} hint={`Belum datang: ${formatQty(l.remaining, l.unit)}`}>
              <input name={l.itemId} required inputMode="decimal" defaultValue={String(l.remaining / factor).replace(".", ",")} className={inputCls} />
            </Field>
          );
        })}
        <Field label="Catatan (opsional)">
          <input name="note" maxLength={200} className={inputCls} placeholder="Satu kemasan penyok" />
        </Field>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Kembali</Btn>
          <Btn type="submit" variant="primary" disabled={busy}>
            {busy ? "Menyimpan…" : "Tambah ke stok"}
          </Btn>
        </div>
      </form>
    </Dialog>
  );
}

function StockForm({ stock, orders, isOwner, onChanged }: { stock: StockRow[]; orders: OpenOrder[]; isOwner: boolean; onChanged: () => Promise<void> }) {
  const [mode, setMode] = useState<"in" | "out">("in");
  const [itemId, setItemId] = useState(stock[0]?.itemId ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const write = useIdempotentWrite();
  const item = stock.find((s) => s.itemId === itemId);
  const removing = isOwner && mode === "out";
  const waiting = removing ? undefined : orders.find((o) => o.lines.some((l) => l.itemId === itemId && l.remaining > 0));

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const qty = Number(String(f.get("qty") ?? "").trim().replace(",", "."));
    if (!item || !(qty > 0)) return setResult({ ok: false, text: "Isi jumlah lebih dari 0." });
    const unit = String(f.get("unit"));
    const reason = String(f.get("reason") ?? "");
    setBusy(true);
    setResult(null);
    try {
      const { replayed } = removing
        ? await write<{ replayed: boolean }>("/api/inventory/adjustments", { items: [{ itemId, delta: -qty, unit }], reason })
        : await write<{ replayed: boolean }>("/api/inventory/receipts", { items: [{ itemId, qty, unit }], reason });
      form.reset();
      setResult({ ok: true, text: replayed ? "Sudah tercatat dari percobaan sebelumnya, jadi stok tidak diubah lagi. Kalau ini catatan lain yang sama, simpan sekali lagi." : `Stok ${item.name} diperbarui.` });
      await onChanged();
    } catch (err) {
      setResult({ ok: false, text: messageOf(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel>
      <PanelHead icon={PackagePlus} title="Catat perubahan stok" />
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {isOwner ? (
          <div role="radiogroup" aria-label="Jenis perubahan" className="grid grid-cols-2 gap-1 rounded-[10px] bg-[var(--d-soft)] p-1">
            {(["in", "out"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cx("h-9 rounded-[7px] text-[13.5px] font-medium", mode === m ? "bg-[var(--d-ink)] text-[var(--d-on-ink)]" : "text-[var(--d-mute)]")}>
                {m === "in" ? "Barang masuk" : "Kurangi stok"}
              </button>
            ))}
          </div>
        ) : null}
        <Field label="Bahan">
          <select value={itemId} onChange={(e) => setItemId(e.target.value)} className={inputCls}>
            {stock.map((s) => (
              <option key={s.itemId} value={s.itemId}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        {waiting ? (
          <p className="rounded-[10px] bg-[var(--d-warn-bg)] px-3 py-2 text-[13px] text-[var(--d-warn)]">
            {waiting.poNumber} masih menunggu bahan ini. Kalau barangnya dari PO itu, catat di &ldquo;Menunggu barang datang&rdquo; supaya tidak terhitung dua kali.
          </p>
        ) : null}
        <div className="grid grid-cols-[1fr_96px] gap-2">
          <Field label="Jumlah">
            <input name="qty" required inputMode="decimal" className={inputCls} placeholder="0" />
          </Field>
          <Field label="Satuan">
            <select key={item?.unit} name="unit" className={inputCls}>
              {INPUT_UNITS[item?.unit ?? "pcs"].map((u) => (
                <option key={u}>{u}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={removing ? "Alasan" : "Keterangan"}>
          <input name="reason" required minLength={3} maxLength={300} className={inputCls} placeholder={removing ? "Tumpah, basi, atau hasil hitung fisik" : "Belanja supplier FreshDairy"} />
        </Field>
        {result ? (
          result.ok ? (
            <p role="status" className="flex items-center gap-2 text-[13.5px] text-[var(--d-ok)]">
              <CircleCheck className="size-4" aria-hidden="true" />
              {result.text}
            </p>
          ) : (
            <ErrorText>{result.text}</ErrorText>
          )
        ) : null}
        <Btn type="submit" variant="primary" disabled={busy || !item}>
          {busy ? "Menyimpan…" : "Simpan"}
        </Btn>
      </form>
    </Panel>
  );
}
