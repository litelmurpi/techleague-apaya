"use client";

import { useRef, useState, type FormEvent } from "react";
import { Boxes, Calculator, Lock, Package, Pencil, Plus, Save, Scale, Trash2, Truck, X } from "lucide-react";
import { ApiFailure, api } from "@/lib/api";
import { fetchBusinessData, type BusinessData, type ItemRow, type OfferRow, type QuoteRow } from "@/lib/business-data";
import { exactQty, parseNumber, showNumber } from "@/lib/number-input";
import { loadServerDrafts } from "@/lib/server-drafts";
import type { Session } from "@/lib/session-role";
import { calculateOfferHpp, evaluateMargin, formatPct, formatQty, formatRupiah, normalizeQty, type BaseUnit, type InventoryItem, type ItemKind, type Policy, type SupplierQuote } from "@/lib/umkm-engine";
import { addItem, addOffer, updateItem, updatePolicy, upsertQuote } from "@/lib/workspace-model";
import { actions } from "@/lib/workspace-store";
import { OwnerOnly, ServerGate, messageOf, useServerData } from "./server-data";
import { Btn, Empty, Field, Panel, PanelHead, cx, inputCls, numCls, tdCls, thCls, useWorkspace } from "./ui";

const TABS = [
  { id: "offers", label: "Produk/Paket", icon: Package },
  { id: "items", label: "Komponen & Biaya", icon: Calculator },
  { id: "stock", label: "Stok", icon: Boxes },
  { id: "quotes", label: "Penawaran Supplier", icon: Truck },
  { id: "policy", label: "Kebijakan", icon: Scale },
] as const;
type TabId = (typeof TABS)[number]["id"];

const KIND_LABEL: Record<ItemKind, string> = { RAW_MATERIAL: "Bahan", SKU_PRODUCT: "SKU barang jadi", PACKAGING: "Kemasan" };
const smallInput = cx(inputCls, "h-9 text-[14px]");

// ---------------------------------------------------------------------------
// Where the data lives: the server for the business of the demo session, the browser simulation for any other
// ---------------------------------------------------------------------------

type OfferInput = { name: string; isBundle: boolean; priceIdr: number | null; active: boolean; components: { itemId: string; qty: number }[] };

/** Each write resolves to true when it was saved; the failure is already on screen when it was not. */
type Ops = {
  addItem: (item: Omit<InventoryItem, "id">) => Promise<boolean>;
  updateItem: (row: ItemRow, patch: Pick<InventoryItem, "unitCostIdr" | "isPerishable">) => Promise<boolean>;
  setStock: (row: ItemRow, stock: number | null) => Promise<boolean>;
  saveOffer: (offer: OfferInput, row?: OfferRow) => Promise<boolean>;
  saveQuote: (quote: Omit<SupplierQuote, "id" | "supplierId">, row?: QuoteRow) => Promise<boolean>;
  savePolicy: (policy: Policy) => Promise<boolean>;
};
type Source = { data: BusinessData; ops: Ops; onServer: boolean; busy: boolean };

/** A typo must not be sent: JSON turns NaN into null, which would clear the stored value. */
function readable(...values: (number | null)[]): boolean {
  if (values.every((v) => v === null || Number.isFinite(v))) return true;
  actions.notifyError("Ada angka yang tidak terbaca. Contoh penulisan: 3.800 atau 12,5.");
  return false;
}

export function DataUsaha() {
  const { ws } = useWorkspace();
  return <ServerData key={ws.id} />;
}

type Loaded = { session: Session; data: BusinessData | null };

async function fetchData(session: Session): Promise<Loaded> {
  if (session.actor.role !== "OWNER") return { session, data: null };
  const data = await fetchBusinessData();
  actions.syncBusinessData(session.workspace.presetKey, data);
  return { session, data };
}

function ServerData() {
  const { ws } = useWorkspace();
  const source = useServerData(fetchData);
  return (
    <ServerGate source={source} label="Data Usaha" signedOut="Data usaha disimpan di server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {({ session, data }) =>
        session.workspace.presetKey !== ws.presetKey ? (
          <SimulatedData />
        ) : data ? (
          <StoredData session={session} data={data} poll={source.poll} />
        ) : (
          <OwnerOnly>Data usaha hanya untuk Pemilik. Stok dan barang masuk ada di POS.</OwnerOnly>
        )
      }
    </ServerGate>
  );
}

function StoredData({ session, data, poll }: { session: Session; data: BusinessData; poll: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  /** Saves, then reloads this page and the open drafts, because an edit can turn a draft STALE. */
  async function save(done: string, write: () => Promise<unknown>): Promise<boolean> {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    try {
      await write();
      const [, drafts] = await Promise.all([poll(), loadServerDrafts(session).catch(() => [])]);
      const stale = drafts.filter((d) => d.status === "STALE").length;
      actions.notifyOk(stale ? `${done} ${stale} draf PO berstatus STALE dan perlu dihitung ulang.` : done);
      return true;
    } catch (e) {
      const unknown = e instanceof ApiFailure && e.status === 0;
      actions.notifyError(unknown ? "Server tidak menjawab. Muat ulang halaman untuk melihat apakah perubahan sudah tersimpan." : messageOf(e));
      if (e instanceof ApiFailure && (e.status === 409 || e.status === 401)) await poll();
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const post = (path: string, body: unknown, idempotencyKey?: string) => api(path, { body, idempotencyKey });
  const patch = (path: string, body: unknown) => api(path, { method: "PATCH", body });

  const ops: Ops = {
    addItem: ({ baseUnit, ...item }) => save(`${item.name} ditambahkan.`, () => post("/api/inventory-items", { ...item, unit: baseUnit })),
    updateItem: (row, change) => save(`${row.name} diperbarui.`, () => patch("/api/inventory-items", { id: row.id, version: row.version, ...change })),
    setStock: async (row, stock) => {
      if (stock === null) {
        actions.notifyError("Isi jumlah stok yang dihitung. Tulis 0 bila habis.");
        return false;
      }
      return save(`Stok ${row.name} tercatat.`, () =>
        post("/api/inventory/adjustments", { items: [{ itemId: row.id, counted: stock, unit: row.baseUnit, version: row.stockVersion }], reason: "Hitung stok di Data Usaha" }, crypto.randomUUID())
      );
    },
    saveOffer: (offer, row) =>
      save(`${offer.name} ${row ? "diperbarui" : "ditambahkan ke katalog"}.`, () => (row ? patch("/api/catalog", { id: row.id, version: row.version, ...offer }) : post("/api/catalog", offer))),
    saveQuote: ({ itemId, supplierName, packSize, packLabel, pricePerPackIdr, moqPacks, leadTimeDays, isActive }, row) => {
      const body = { supplierName, packQty: packSize, packLabel, packPriceIdr: pricePerPackIdr, moq: moqPacks, leadTimeDays, active: isActive };
      return save("Penawaran supplier tersimpan.", () => (row ? patch("/api/suppliers", { id: row.id, version: row.version, ...body }) : post("/api/suppliers", { itemId, ...body })));
    },
    savePolicy: (policy) =>
      save("Kebijakan tersimpan.", () => patch("/api/policy", { version: data.policy.version, marginMinPct: policy.marginThresholdPct, spendingLimitIdr: policy.spendingLimitIdr })),
  };
  return <DataTabs data={data} ops={ops} onServer busy={busy} />;
}

function SimulatedData() {
  const { ws } = useWorkspace();
  const apply = async (fn: Parameters<typeof actions.apply>[0]) => actions.apply(fn)?.ok ?? false;
  const ops: Ops = {
    addItem: (item) => apply((w, role, now) => addItem(w, item, { role, now })),
    updateItem: (row, change) => apply((w, role, now) => updateItem(w, row.id, change, { role, now })),
    setStock: (row, stock) => apply((w, role, now) => updateItem(w, row.id, { stock }, { role, now })),
    saveOffer: ({ name, isBundle, components }) => apply((w, role, now) => addOffer(w, { name, isBundle, components }, { role, now })),
    saveQuote: (quote, row) =>
      apply((w, role, now) =>
        upsertQuote(w, { ...quote, id: row?.id, supplierId: row?.supplierId ?? (quote.supplierName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "supplier") }, { role, now })
      ),
    savePolicy: (policy) => apply((w, role, now) => updatePolicy(w, policy, { role, now })),
  };
  return <DataTabs data={ws} ops={ops} onServer={false} busy={false} />;
}

function DataTabs(source: Source) {
  const [tab, setTab] = useState<TabId>(source.data.items.length === 0 ? "items" : "offers"); // recipes need ingredients first
  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-4">
      <div role="tablist" aria-label="Data usaha" className="d-scroll -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            onClick={() => setTab(t.id)}
            className={cx(
              "inline-flex h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-[13.5px] font-medium transition-colors",
              tab === t.id ? "bg-[var(--d-ink)] text-[var(--d-on-ink)]" : "border border-[var(--d-line)] bg-[var(--d-surface)] hover:bg-[var(--d-soft)]"
            )}
          >
            <t.icon className="size-4" aria-hidden="true" />
            {t.label}
          </button>
        ))}
      </div>
      {source.onServer ? null : (
        <p className="text-[13px] text-[var(--d-mute)]">Simulasi browser: data usaha ini belum tersimpan di server dan hilang saat halaman dimuat ulang.</p>
      )}
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="d-step-in" key={tab}>
        {tab === "offers" ? <Offers {...source} /> : tab === "items" ? <Items {...source} /> : tab === "stock" ? <Stock {...source} /> : tab === "quotes" ? <Quotes {...source} /> : <PolicyForm {...source} />}
      </div>
    </div>
  );
}

function OwnerHint() {
  const { role } = useWorkspace();
  return role === "OWNER" ? null : (
    <span className="inline-flex items-center gap-1 text-[12.5px] text-[var(--d-warn)]">
      <Lock className="size-3.5" aria-hidden="true" />
      Hanya Pemilik
    </span>
  );
}

function Offers({ data, ops, onServer, busy }: Source) {
  const [editing, setEditing] = useState<OfferRow | null>(null);
  const formRef = useRef<HTMLElement>(null);
  // After a save or a conflict the row has a new version; the form then restarts from the stored values.
  const current = editing ? data.offers.find((o) => o.id === editing.id) : undefined;

  function edit(offer: OfferRow) {
    setEditing(offer);
    formRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
      <Panel>
        <PanelHead icon={Package} title="Katalog" meta={`${data.offers.length} produk/paket`} />
        {data.offers.length ? (
          <ul className="flex flex-col">
            {data.offers.map((o) => {
              const hpp = calculateOfferHpp(o, data.items);
              const margin = hpp.ok && o.priceIdr ? evaluateMargin(o.priceIdr, hpp.hppIdr, data.policy.marginThresholdPct) : null;
              return (
                <li key={o.id} className={cx("flex flex-col gap-2 border-b border-[var(--d-line)] px-4 py-3 last:border-b-0", current?.id === o.id && "bg-[var(--d-soft)]")}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold">{o.name}</span>
                    <span className="text-[12.5px] text-[var(--d-mute)]">{o.isBundle ? "Paket" : "Produk"}</span>
                    {o.active === false ? <span className="text-[12.5px] font-medium text-[var(--d-warn)]">Nonaktif</span> : null}
                    <span className={cx("ml-auto text-[14px] font-semibold tabular-nums", !hpp.ok && "text-[var(--d-danger)]")}>
                      {hpp.ok ? `HPP ${formatRupiah(hpp.hppIdr)}` : "HPP belum bisa dihitung"}
                    </span>
                    {onServer ? (
                      <Btn size="sm" icon={Pencil} onClick={() => edit(o)} aria-label={`Ubah ${o.name}`}>
                        Ubah
                      </Btn>
                    ) : null}
                  </div>
                  {onServer ? (
                    <p className="text-[13.5px] tabular-nums">
                      {o.priceIdr ? `Harga jual ${formatRupiah(o.priceIdr)}` : "Belum ada harga jual, jadi belum bisa dijual di POS"}
                      {margin ? <span className={margin.passes ? "text-[var(--d-mute)]" : "text-[var(--d-danger)]"}>{` · margin ${formatPct(margin.marginPct)}`}</span> : null}
                    </p>
                  ) : null}
                  <p className="text-[13.5px] text-[var(--d-mute)]">
                    {o.components
                      .map((c) => {
                        const it = data.items.find((i) => i.id === c.itemId);
                        return it ? `${it.name} ${exactQty(c.qty * (c.unit === "L" || c.unit === "kg" ? 1000 : 1), it.baseUnit)}` : c.itemId;
                      })
                      .join(" · ")}
                  </p>
                  {!hpp.ok ? (
                    <p className="text-[13px] text-[var(--d-danger)]">{hpp.issues.map((i) => `${i.name}: ${i.reason === "MISSING_COST" ? "biaya satuan kosong" : "data tidak valid"}`).join(" · ")}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty icon={Package} title="Katalog masih kosong. Tambahkan komponen dulu, lalu susun produk/paket." />
        )}
      </Panel>

      <section ref={formRef} className="h-fit scroll-mt-24">
        <OfferForm key={current ? `${current.id}-${current.version}` : "new"} data={data} ops={ops} onServer={onServer} busy={busy} offer={current} onClose={() => setEditing(null)} />
      </section>
    </div>
  );
}

function OfferForm({ data, ops, onServer, busy, offer, onClose }: Source & { offer?: OfferRow; onClose: () => void }) {
  const [rows, setRows] = useState(() =>
    offer
      ? offer.components.map((c) => {
          const base = data.items.find((i) => i.id === c.itemId)?.baseUnit;
          const qty = base && c.unit ? normalizeQty(c.qty, c.unit, base) : null;
          return { itemId: c.itemId, qty: showNumber(qty?.ok ? qty.qty : c.qty) };
        })
      : [{ itemId: "", qty: "" }]
  );

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const priceIdr = parseNumber(f.get("price"));
    const components = rows.filter((r) => r.itemId).map((r) => ({ itemId: r.itemId, qty: parseNumber(r.qty) ?? 0 }));
    if (!readable(priceIdr, ...components.map((c) => c.qty))) return;
    const saved = await ops.saveOffer(
      { name: String(f.get("name") ?? "").trim(), isBundle: f.get("bundle") === "on", priceIdr, active: offer ? f.get("active") === "on" : true, components },
      offer
    );
    if (!saved) return;
    onClose();
    form.reset();
    setRows([{ itemId: "", qty: "" }]);
  }

  return (
    <Panel>
      <PanelHead icon={offer ? Pencil : Plus} title={offer ? `Ubah ${offer.name}` : "Tambah produk/paket"} action={<OwnerHint />} />
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        <Field label="Nama">
          <input name="name" required defaultValue={offer?.name} className={inputCls} placeholder="Paket Sarapan" />
        </Field>
        {onServer ? (
          <Field label="Harga jual (Rp)" hint="Kosongkan bila belum dijual di POS.">
            <input name="price" inputMode="numeric" defaultValue={showNumber(offer?.priceIdr)} className={inputCls} placeholder="22.000" />
          </Field>
        ) : null}
        <label className="flex items-center gap-2 text-[14px]">
          <input type="checkbox" name="bundle" defaultChecked={offer?.isBundle} className="size-4 accent-[var(--d-ink)]" />
          Paket (bundling beberapa komponen)
        </label>
        {offer ? (
          <label className="flex items-center gap-2 text-[14px]">
            <input type="checkbox" name="active" defaultChecked={offer.active !== false} className="size-4 accent-[var(--d-ink)]" />
            Aktif di POS dan Chat HQ
          </label>
        ) : null}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-[13px] font-medium">Komposisi per paket (satuan dasar)</legend>
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_92px_auto] gap-2">
              <select
                aria-label={`Komponen ${i + 1}`}
                value={r.itemId}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)))}
                className={smallInput}
              >
                <option value="">Pilih komponen</option>
                {data.items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} ({it.baseUnit})
                  </option>
                ))}
              </select>
              <input aria-label={`Takaran komponen ${i + 1}`} inputMode="decimal" value={r.qty} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} className={smallInput} placeholder="Qty" />
              <button type="button" aria-label={`Hapus komponen ${i + 1}`} onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : rows)} className="grid size-9 place-items-center rounded-lg text-[var(--d-mute)] hover:bg-[var(--d-soft)]">
                <Trash2 className="size-4" aria-hidden="true" />
              </button>
            </div>
          ))}
          <Btn size="sm" variant="ghost" icon={Plus} onClick={() => setRows([...rows, { itemId: "", qty: "" }])} className="self-start">
            Tambah baris
          </Btn>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Btn type="submit" variant="primary" icon={Save} disabled={busy || data.items.length === 0}>
            {offer ? "Simpan perubahan" : "Simpan produk"}
          </Btn>
          {offer ? (
            <Btn icon={X} disabled={busy} onClick={onClose}>
              Batal
            </Btn>
          ) : null}
        </div>
      </form>
    </Panel>
  );
}

function Items({ data, ops, busy }: Source) {
  function save(e: FormEvent<HTMLFormElement>, item: ItemRow) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const unitCostIdr = parseNumber(f.get("cost"));
    if (readable(unitCostIdr)) void ops.updateItem(item, { unitCostIdr, isPerishable: f.get("perishable") === "on" });
  }
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const unitCostIdr = parseNumber(f.get("cost"));
    const stock = parseNumber(f.get("stock"));
    if (!readable(unitCostIdr, stock)) return;
    const saved = await ops.addItem({
      name: String(f.get("name") ?? "").trim(),
      kind: String(f.get("kind")) as ItemKind,
      baseUnit: String(f.get("unit")) as BaseUnit,
      unitCostIdr,
      stock,
      isPerishable: f.get("perishable") === "on",
    });
    if (saved) form.reset();
  }
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Panel>
        <PanelHead icon={Calculator} title="Komponen/SKU & biaya master" action={<OwnerHint />} />
        {data.items.length ? (
          <div className="d-scroll overflow-x-auto">
            <table className="w-full min-w-[620px] border-collapse">
              <thead className="bg-[var(--d-canvas)]">
                <tr>
                  <th className={thCls}>Komponen</th>
                  <th className={thCls}>Jenis</th>
                  <th className={thCls}>Biaya / satuan dasar</th>
                  <th className={thCls}>Mudah basi</th>
                  <th className={thCls} />
                </tr>
              </thead>
              <tbody>
                {data.items.map((it) => (
                  <tr key={`${it.id}-${it.version}-${it.unitCostIdr}-${it.isPerishable}`} className="border-t border-[var(--d-line)]">
                    <td className={tdCls}>
                      <span className="font-medium">{it.name}</span>
                      {it.unitCostIdr === null ? <span className="block text-[12.5px] text-[var(--d-danger)]">Biaya kosong</span> : null}
                    </td>
                    <td className={cx(tdCls, "text-[13.5px] text-[var(--d-mute)]")}>{KIND_LABEL[it.kind]}</td>
                    <td className={tdCls} colSpan={3}>
                      <form onSubmit={(e) => save(e, it)} className="grid grid-cols-[minmax(120px,1fr)_auto_auto] items-center gap-3">
                        <span className="flex items-center gap-1.5">
                          <input name="cost" aria-label={`Biaya ${it.name} per ${it.baseUnit}`} inputMode="decimal" defaultValue={showNumber(it.unitCostIdr)} placeholder="kosong" className={smallInput} />
                          <span className="text-[13px] text-[var(--d-mute)]">/{it.baseUnit}</span>
                        </span>
                        <input type="checkbox" name="perishable" aria-label={`${it.name} mudah basi`} defaultChecked={it.isPerishable} className="size-4 accent-[var(--d-ink)]" />
                        <Btn type="submit" size="sm" icon={Save} disabled={busy}>
                          Simpan
                        </Btn>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={Calculator} title="Belum ada komponen." />
        )}
      </Panel>
      <Panel className="h-fit">
        <PanelHead icon={Plus} title="Tambah komponen" action={<OwnerHint />} />
        <form onSubmit={add} className="flex flex-col gap-3 p-4">
          <Field label="Nama">
            <input name="name" required className={inputCls} placeholder="Tepung Terigu" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Jenis">
              <select name="kind" className={inputCls} defaultValue="RAW_MATERIAL">
                {(Object.keys(KIND_LABEL) as ItemKind[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Satuan dasar">
              <select name="unit" className={inputCls} defaultValue="g">
                <option value="g">g (massa)</option>
                <option value="ml">ml (volume)</option>
                <option value="pcs">pcs (hitungan)</option>
              </select>
            </Field>
            <Field label="Biaya/satuan (Rp)">
              <input name="cost" inputMode="decimal" className={inputCls} />
            </Field>
            <Field label="Stok">
              <input name="stock" inputMode="decimal" className={inputCls} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-[14px]">
            <input type="checkbox" name="perishable" className="size-4 accent-[var(--d-ink)]" />
            Mudah basi
          </label>
          <Btn type="submit" variant="primary" icon={Save} disabled={busy}>
            Simpan komponen
          </Btn>
        </form>
      </Panel>
    </div>
  );
}

function Stock({ data, ops, onServer, busy }: Source) {
  function save(e: FormEvent<HTMLFormElement>, item: ItemRow) {
    e.preventDefault();
    const stock = parseNumber(new FormData(e.currentTarget).get("stock"));
    if (readable(stock)) void ops.setStock(item, stock);
  }
  return (
    <Panel>
      <PanelHead icon={Boxes} title="Stok tersedia" meta={onServer ? "Isi hasil hitung fisik; selisihnya tercatat di riwayat stok POS" : "Pemilik dan Staf dapat memperbarui"} />
      {data.items.length ? (
        <div className="d-scroll overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse">
            <thead className="bg-[var(--d-canvas)]">
              <tr>
                <th className={thCls}>Komponen</th>
                <th className={cx(thCls, "text-right")}>Tercatat</th>
                <th className={thCls}>Stok baru (satuan dasar)</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((it) => (
                <tr key={`${it.id}-${it.stockVersion}-${it.stock}`} className="border-t border-[var(--d-line)]">
                  <td className={tdCls}>
                    <span className="font-medium">{it.name}</span>
                    {it.isPerishable ? <span className="ml-1.5 text-[12px] text-[var(--d-warn)]">mudah basi</span> : null}
                  </td>
                  <td className={cx(tdCls, numCls)}>{it.stock === null ? <span className="text-[var(--d-danger)]">kosong</span> : formatQty(it.stock, it.baseUnit)}</td>
                  <td className={tdCls}>
                    <form onSubmit={(e) => save(e, it)} className="flex items-center gap-2">
                      <input name="stock" aria-label={`Stok ${it.name}`} inputMode="decimal" defaultValue={showNumber(it.stock)} className={cx(smallInput, "max-w-[160px]")} />
                      <span className="text-[13px] text-[var(--d-mute)]">{it.baseUnit}</span>
                      <Btn type="submit" size="sm" icon={Save} disabled={busy}>
                        Simpan
                      </Btn>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty icon={Boxes} title="Belum ada komponen." />
      )}
    </Panel>
  );
}

function Quotes({ data, ops, busy }: Source) {
  async function submit(e: FormEvent<HTMLFormElement>, row?: QuoteRow) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const [packSize, pricePerPackIdr, moqPacks, leadTimeDays] = ["pack", "price", "moq", "lead"].map((name) => parseNumber(f.get(name)) ?? 0);
    if (!readable(packSize, pricePerPackIdr, moqPacks, leadTimeDays)) return;
    const saved = await ops.saveQuote(
      {
        supplierName: String(f.get("supplier") ?? "").trim(),
        itemId: row?.itemId ?? String(f.get("item") ?? ""),
        packSize,
        packLabel: String(f.get("label") ?? "").trim() || "Kemasan",
        pricePerPackIdr,
        moqPacks,
        leadTimeDays,
        isActive: f.get("active") === "on",
      },
      row
    );
    if (saved && !row) form.reset();
  }
  return (
    <div className="flex flex-col gap-5">
      <Panel>
        <PanelHead icon={Truck} title="Penawaran supplier" action={<OwnerHint />} />
        {data.quotes.length ? (
          <div className="d-scroll overflow-x-auto">
            <table className="w-full min-w-[900px] border-collapse">
              <thead className="bg-[var(--d-canvas)]">
                <tr>
                  {["Supplier · komponen", "Isi kemasan", "Label", "Harga/kemasan", "MOQ", "Kirim (hari)", "Aktif", ""].map((h) => (
                    <th key={h} className={thCls}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.quotes.map((q) => {
                  const it = data.items.find((i) => i.id === q.itemId);
                  const formId = `quote-${q.id}`;
                  return (
                    <tr key={`${q.id}-${JSON.stringify(q)}`} className="border-t border-[var(--d-line)]">
                      <td className={tdCls}>
                        <form id={formId} onSubmit={(e) => submit(e, q)} />
                        <input form={formId} name="supplier" aria-label="Nama supplier" defaultValue={q.supplierName} className={smallInput} />
                        <span className="mt-1 block text-[12.5px] text-[var(--d-mute)]">{it?.name ?? q.itemId}</span>
                      </td>
                      <td className={tdCls}>
                        <span className="flex items-center gap-1">
                          <input form={formId} name="pack" aria-label={`Isi kemasan ${q.supplierName}`} inputMode="decimal" defaultValue={showNumber(q.packSize)} className={cx(smallInput, "w-24")} />
                          <span className="text-[12.5px] text-[var(--d-mute)]">{it?.baseUnit}</span>
                        </span>
                      </td>
                      <td className={tdCls}>
                        <input form={formId} name="label" aria-label={`Label kemasan ${q.supplierName}`} defaultValue={q.packLabel} className={cx(smallInput, "w-32")} />
                      </td>
                      <td className={tdCls}>
                        <input form={formId} name="price" aria-label={`Harga per kemasan ${q.supplierName}`} inputMode="numeric" defaultValue={showNumber(q.pricePerPackIdr)} className={cx(smallInput, "w-28")} />
                      </td>
                      <td className={tdCls}>
                        <input form={formId} name="moq" aria-label={`MOQ ${q.supplierName}`} inputMode="numeric" defaultValue={showNumber(q.moqPacks)} className={cx(smallInput, "w-16")} />
                      </td>
                      <td className={tdCls}>
                        <input form={formId} name="lead" aria-label={`Lead time ${q.supplierName}`} inputMode="numeric" defaultValue={showNumber(q.leadTimeDays)} className={cx(smallInput, "w-16")} />
                      </td>
                      <td className={tdCls}>
                        <input form={formId} type="checkbox" name="active" aria-label={`${q.supplierName} aktif`} defaultChecked={q.isActive} className="mt-2.5 size-4 accent-[var(--d-ink)]" />
                      </td>
                      <td className={tdCls}>
                        <Btn form={formId} type="submit" size="sm" icon={Save} disabled={busy}>
                          Simpan
                        </Btn>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={Truck} title="Belum ada penawaran supplier." />
        )}
      </Panel>

      <Panel>
        <PanelHead icon={Plus} title="Tambah penawaran" action={<OwnerHint />} />
        <form onSubmit={(e) => submit(e)} className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Supplier">
            <input name="supplier" required className={inputCls} />
          </Field>
          <Field label="Komponen">
            <select name="item" className={inputCls} required>
              {data.items.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.name} ({it.baseUnit})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Isi kemasan (satuan dasar)">
            <input name="pack" inputMode="decimal" className={inputCls} />
          </Field>
          <Field label="Label kemasan">
            <input name="label" className={inputCls} placeholder="Botol 1 L" />
          </Field>
          <Field label="Harga/kemasan (Rp)">
            <input name="price" inputMode="numeric" className={inputCls} />
          </Field>
          <Field label="MOQ (kemasan)">
            <input name="moq" inputMode="numeric" defaultValue="1" className={inputCls} />
          </Field>
          <Field label="Lead time (hari)">
            <input name="lead" inputMode="numeric" defaultValue="1" className={inputCls} />
          </Field>
          <div className="flex items-end gap-4">
            <label className="flex h-10 items-center gap-2 text-[14px]">
              <input type="checkbox" name="active" defaultChecked className="size-4 accent-[var(--d-ink)]" />
              Aktif
            </label>
            <Btn type="submit" variant="primary" icon={Save} disabled={busy || data.items.length === 0}>
              Simpan
            </Btn>
          </div>
        </form>
      </Panel>
    </div>
  );
}

function PolicyForm({ data, ops, busy }: Source) {
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const margin = parseNumber(f.get("margin"));
    const spendingLimitIdr = parseNumber(f.get("limit"));
    if (margin === null) return actions.notifyError("Isi batas margin. Tulis 0 bila tanpa batas.");
    if (readable(margin, spendingLimitIdr)) void ops.savePolicy({ marginThresholdPct: margin, spendingLimitIdr });
  }
  return (
    <Panel className="max-w-[560px]">
      <PanelHead icon={Scale} title="Kebijakan outlet" action={<OwnerHint />} />
      <form key={JSON.stringify(data.policy)} onSubmit={submit} className="flex flex-col gap-4 p-4">
        <Field label="Batas margin kotor (%)" hint={`Saat ini ${formatPct(data.policy.marginThresholdPct)}`}>
          <input name="margin" inputMode="decimal" defaultValue={showNumber(data.policy.marginThresholdPct)} className={inputCls} />
        </Field>
        <Field label="Batas belanja per rencana (Rp)" hint="Kosongkan bila tanpa batas. Agen tidak dapat mengubah nilai ini.">
          <input name="limit" inputMode="numeric" defaultValue={showNumber(data.policy.spendingLimitIdr)} className={inputCls} />
        </Field>
        <p className="text-[13px] text-[var(--d-mute)]">Mengubah kebijakan membuat draf PENDING yang memakai nilai lama menjadi STALE.</p>
        <Btn type="submit" variant="primary" icon={Save} className="self-start" disabled={busy}>
          Simpan kebijakan
        </Btn>
      </form>
    </Panel>
  );
}
