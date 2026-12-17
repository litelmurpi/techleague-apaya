"use client";

import { useState, type FormEvent } from "react";
import { Boxes, Calculator, Lock, Package, Plus, Save, Scale, Trash2, Truck } from "lucide-react";
import { calculateOfferHpp, formatPct, formatQty, formatRupiah, type BaseUnit, type ItemKind } from "@/lib/umkm-engine";
import { addItem, addOffer, updateItem, updatePolicy, upsertQuote } from "@/lib/workspace-model";
import { actions } from "@/lib/workspace-store";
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
const num = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").trim().replace(",", ".");
  return s === "" ? null : Number(s);
};
const smallInput = cx(inputCls, "h-9 text-[14px]");

export function DataUsaha() {
  const [tab, setTab] = useState<TabId>("offers");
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
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="d-step-in" key={tab}>
        {tab === "offers" ? <Offers /> : tab === "items" ? <Items /> : tab === "stock" ? <Stock /> : tab === "quotes" ? <Quotes /> : <Policy />}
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

function Offers() {
  const { ws } = useWorkspace();
  const [rows, setRows] = useState([{ itemId: "", qty: "" }]);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const components = rows.filter((r) => r.itemId).map((r) => ({ itemId: r.itemId, qty: Number(r.qty.replace(",", ".")) }));
    const res = actions.apply((w, role, now) => addOffer(w, { name: String(f.get("name") ?? ""), isBundle: f.get("bundle") === "on", components }, { role, now }));
    if (res?.ok) {
      e.currentTarget.reset();
      setRows([{ itemId: "", qty: "" }]);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
      <Panel>
        <PanelHead icon={Package} title="Katalog" meta={`${ws.offers.length} produk/paket`} />
        {ws.offers.length ? (
          <ul className="flex flex-col">
            {ws.offers.map((o) => {
              const hpp = calculateOfferHpp(o, ws.items);
              return (
                <li key={o.id} className="flex flex-col gap-2 border-b border-[var(--d-line)] px-4 py-3 last:border-b-0">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold">{o.name}</span>
                    <span className="text-[12.5px] text-[var(--d-mute)]">{o.isBundle ? "Paket" : "Produk"}</span>
                    <span className={cx("ml-auto text-[14px] font-semibold tabular-nums", !hpp.ok && "text-[var(--d-danger)]")}>
                      {hpp.ok ? `HPP ${formatRupiah(hpp.hppIdr)}` : "HPP belum bisa dihitung"}
                    </span>
                  </p>
                  <p className="text-[13.5px] text-[var(--d-mute)]">
                    {o.components
                      .map((c) => {
                        const it = ws.items.find((i) => i.id === c.itemId);
                        return it ? `${it.name} ${formatQty(c.qty * (c.unit === "L" || c.unit === "kg" ? 1000 : 1), it.baseUnit)}` : c.itemId;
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

      <Panel className="h-fit">
        <PanelHead icon={Plus} title="Tambah produk/paket" action={<OwnerHint />} />
        <form onSubmit={submit} className="flex flex-col gap-3 p-4">
          <Field label="Nama">
            <input name="name" required className={inputCls} placeholder="Paket Sarapan" />
          </Field>
          <label className="flex items-center gap-2 text-[14px]">
            <input type="checkbox" name="bundle" className="size-4 accent-[var(--d-ink)]" />
            Paket (bundling beberapa komponen)
          </label>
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
                  {ws.items.map((it) => (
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
          <Btn type="submit" variant="primary" icon={Save} disabled={ws.items.length === 0}>
            Simpan produk
          </Btn>
        </form>
      </Panel>
    </div>
  );
}

function Items() {
  const { ws } = useWorkspace();
  function save(e: FormEvent<HTMLFormElement>, itemId: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    actions.apply((w, role, now) => updateItem(w, itemId, { unitCostIdr: num(f.get("cost")), isPerishable: f.get("perishable") === "on" }, { role, now }));
  }
  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const res = actions.apply((w, role, now) =>
      addItem(
        w,
        {
          name: String(f.get("name") ?? ""),
          kind: String(f.get("kind")) as ItemKind,
          baseUnit: String(f.get("unit")) as BaseUnit,
          unitCostIdr: num(f.get("cost")),
          stock: num(f.get("stock")),
          isPerishable: f.get("perishable") === "on",
        },
        { role, now }
      )
    );
    if (res?.ok) e.currentTarget.reset();
  }
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Panel>
        <PanelHead icon={Calculator} title="Komponen/SKU & biaya master" action={<OwnerHint />} />
        {ws.items.length ? (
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
                {ws.items.map((it) => (
                  <tr key={`${it.id}-${it.unitCostIdr}-${it.isPerishable}`} className="border-t border-[var(--d-line)]">
                    <td className={tdCls}>
                      <span className="font-medium">{it.name}</span>
                      {it.unitCostIdr === null ? <span className="block text-[12.5px] text-[var(--d-danger)]">Biaya kosong</span> : null}
                    </td>
                    <td className={cx(tdCls, "text-[13.5px] text-[var(--d-mute)]")}>{KIND_LABEL[it.kind]}</td>
                    <td className={tdCls} colSpan={3}>
                      <form onSubmit={(e) => save(e, it.id)} className="grid grid-cols-[minmax(120px,1fr)_auto_auto] items-center gap-3">
                        <span className="flex items-center gap-1.5">
                          <input name="cost" aria-label={`Biaya ${it.name} per ${it.baseUnit}`} inputMode="decimal" defaultValue={it.unitCostIdr ?? ""} placeholder="kosong" className={smallInput} />
                          <span className="text-[13px] text-[var(--d-mute)]">/{it.baseUnit}</span>
                        </span>
                        <input type="checkbox" name="perishable" aria-label={`${it.name} mudah basi`} defaultChecked={it.isPerishable} className="size-4 accent-[var(--d-ink)]" />
                        <Btn type="submit" size="sm" icon={Save}>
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
          <Btn type="submit" variant="primary" icon={Save}>
            Simpan komponen
          </Btn>
        </form>
      </Panel>
    </div>
  );
}

function Stock() {
  const { ws } = useWorkspace();
  function save(e: FormEvent<HTMLFormElement>, itemId: string) {
    e.preventDefault();
    actions.apply((w, role, now) => updateItem(w, itemId, { stock: num(new FormData(e.currentTarget).get("stock")) }, { role, now }));
  }
  return (
    <Panel>
      <PanelHead icon={Boxes} title="Stok tersedia" meta="Pemilik dan Staf dapat memperbarui" />
      {ws.items.length ? (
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
              {ws.items.map((it) => (
                <tr key={`${it.id}-${it.stock}`} className="border-t border-[var(--d-line)]">
                  <td className={tdCls}>
                    <span className="font-medium">{it.name}</span>
                    {it.isPerishable ? <span className="ml-1.5 text-[12px] text-[var(--d-warn)]">mudah basi</span> : null}
                  </td>
                  <td className={cx(tdCls, numCls)}>{it.stock === null ? <span className="text-[var(--d-danger)]">kosong</span> : formatQty(it.stock, it.baseUnit)}</td>
                  <td className={tdCls}>
                    <form onSubmit={(e) => save(e, it.id)} className="flex items-center gap-2">
                      <input name="stock" aria-label={`Stok ${it.name}`} inputMode="decimal" defaultValue={it.stock ?? ""} className={cx(smallInput, "max-w-[160px]")} />
                      <span className="text-[13px] text-[var(--d-mute)]">{it.baseUnit}</span>
                      <Btn type="submit" size="sm" icon={Save}>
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

function Quotes() {
  const { ws } = useWorkspace();
  function submit(e: FormEvent<HTMLFormElement>, id?: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const supplierName = String(f.get("supplier") ?? "").trim();
    const existing = id ? ws.quotes.find((q) => q.id === id) : undefined;
    const res = actions.apply((w, role, now) =>
      upsertQuote(
        w,
        {
          id,
          supplierId: existing?.supplierId ?? (supplierName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "supplier"),
          supplierName,
          itemId: String(f.get("item") ?? existing?.itemId ?? ""),
          packSize: num(f.get("pack")) ?? 0,
          packLabel: String(f.get("label") ?? "").trim() || "Kemasan",
          pricePerPackIdr: num(f.get("price")) ?? 0,
          moqPacks: num(f.get("moq")) ?? 0,
          leadTimeDays: num(f.get("lead")) ?? 0,
          isActive: f.get("active") === "on",
        },
        { role, now }
      )
    );
    if (res?.ok && !id) e.currentTarget.reset();
  }
  return (
    <div className="flex flex-col gap-5">
      <Panel>
        <PanelHead icon={Truck} title="Penawaran supplier" action={<OwnerHint />} />
        {ws.quotes.length ? (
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
                {ws.quotes.map((q) => {
                  const it = ws.items.find((i) => i.id === q.itemId);
                  const formId = `quote-${q.id}`;
                  return (
                    <tr key={`${q.id}-${JSON.stringify(q)}`} className="border-t border-[var(--d-line)]">
                      <td className={tdCls}>
                        <form id={formId} onSubmit={(e) => submit(e, q.id)} />
                        <input form={formId} name="supplier" aria-label="Nama supplier" defaultValue={q.supplierName} className={smallInput} />
                        <span className="mt-1 block text-[12.5px] text-[var(--d-mute)]">{it?.name ?? q.itemId}</span>
                      </td>
                      <td className={tdCls}>
                        <span className="flex items-center gap-1">
                          <input form={formId} name="pack" aria-label={`Isi kemasan ${q.supplierName}`} inputMode="decimal" defaultValue={q.packSize} className={cx(smallInput, "w-24")} />
                          <span className="text-[12.5px] text-[var(--d-mute)]">{it?.baseUnit}</span>
                        </span>
                      </td>
                      <td className={tdCls}>
                        <input form={formId} name="label" aria-label={`Label kemasan ${q.supplierName}`} defaultValue={q.packLabel} className={cx(smallInput, "w-32")} />
                      </td>
                      <td className={tdCls}>
                        <input form={formId} name="price" aria-label={`Harga per kemasan ${q.supplierName}`} inputMode="numeric" defaultValue={q.pricePerPackIdr} className={cx(smallInput, "w-28")} />
                      </td>
                      <td className={tdCls}>
                        <input form={formId} name="moq" aria-label={`MOQ ${q.supplierName}`} inputMode="numeric" defaultValue={q.moqPacks} className={cx(smallInput, "w-16")} />
                      </td>
                      <td className={tdCls}>
                        <input form={formId} name="lead" aria-label={`Lead time ${q.supplierName}`} inputMode="numeric" defaultValue={q.leadTimeDays} className={cx(smallInput, "w-16")} />
                      </td>
                      <td className={tdCls}>
                        <input form={formId} type="checkbox" name="active" aria-label={`${q.supplierName} aktif`} defaultChecked={q.isActive} className="mt-2.5 size-4 accent-[var(--d-ink)]" />
                      </td>
                      <td className={tdCls}>
                        <Btn form={formId} type="submit" size="sm" icon={Save}>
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
              {ws.items.map((it) => (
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
            <Btn type="submit" variant="primary" icon={Save} disabled={ws.items.length === 0}>
              Simpan
            </Btn>
          </div>
        </form>
      </Panel>
    </div>
  );
}

function Policy() {
  const { ws } = useWorkspace();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const limit = String(f.get("limit") ?? "").replace(/\D/g, "");
    actions.apply((w, role, now) => updatePolicy(w, { marginThresholdPct: num(f.get("margin")) ?? NaN, spendingLimitIdr: limit ? Number(limit) : null }, { role, now }));
  }
  return (
    <Panel className="max-w-[560px]">
      <PanelHead icon={Scale} title="Kebijakan outlet" action={<OwnerHint />} />
      <form key={JSON.stringify(ws.policy)} onSubmit={submit} className="flex flex-col gap-4 p-4">
        <Field label="Batas margin kotor (%)" hint={`Saat ini ${formatPct(ws.policy.marginThresholdPct)}`}>
          <input name="margin" inputMode="decimal" defaultValue={ws.policy.marginThresholdPct} className={inputCls} />
        </Field>
        <Field label="Batas belanja per rencana (Rp)" hint="Kosongkan bila tanpa batas. Agen tidak dapat mengubah nilai ini.">
          <input name="limit" inputMode="numeric" defaultValue={ws.policy.spendingLimitIdr ?? ""} className={inputCls} />
        </Field>
        <p className="text-[13px] text-[var(--d-mute)]">Mengubah kebijakan membuat draf PENDING yang memakai nilai lama menjadi STALE.</p>
        <Btn type="submit" variant="primary" icon={Save} className="self-start">
          Simpan kebijakan
        </Btn>
      </form>
    </Panel>
  );
}
