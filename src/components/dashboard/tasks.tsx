"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, CircleCheck, ClipboardList, History, Plus } from "lucide-react";
import { api } from "@/lib/api";
import type { StaffTask } from "@/lib/staff-task-view";
import { refreshOpenTasks, useOpenTasks } from "@/lib/staff-tasks";
import { formatQty, formatWib, type BaseUnit } from "@/lib/umkm-engine";
import { ErrorText, ServerGate, messageOf, useIdempotentWrite, useServerData, type Session } from "./server-data";
import { Btn, Empty, Field, Panel, PanelHead, cx, inputCls } from "./ui";

type Item = { itemId: string; name: string };
type TaskData = { isOwner: boolean; tasks: StaffTask[]; items: Item[] };

const INPUT_UNITS: Record<BaseUnit, string[]> = { g: ["g", "kg"], ml: ["ml", "L"], pcs: ["pcs"] };
const when = (iso: string) => formatWib(Date.parse(iso));

async function fetchData(session: Session): Promise<TaskData> {
  const isOwner = session.actor.role === "OWNER";
  const [tasks, stock] = await Promise.all([api<{ items: StaffTask[] }>("/api/tasks"), isOwner ? api<{ items: Item[] }>("/api/inventory") : null]);
  return { isOwner, tasks: tasks.items, items: stock?.items ?? [] };
}

export function Tasks() {
  const source = useServerData(fetchData);
  const { poll } = source;
  // The sidebar keeps asking for open tasks; a change there is the sign to read the page again.
  const open = useOpenTasks();
  const seen = useRef(open);
  useEffect(() => {
    if (seen.current === open) return;
    seen.current = open;
    void poll();
  }, [open, poll]);
  const changed = async () => {
    await Promise.all([poll(), refreshOpenTasks()]);
  };
  return (
    <ServerGate source={source} label="Tugas" signedOut="Tugas staf tersimpan di server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {(data) => <TaskBoard data={data} changed={changed} />}
    </ServerGate>
  );
}

function TaskBoard({ data: { isOwner, tasks, items }, changed }: { data: TaskData; changed: () => Promise<void> }) {
  const open = tasks.filter((t) => t.status === "OPEN");
  const done = tasks.filter((t) => t.status === "DONE");
  return (
    <div className={cx("mx-auto grid max-w-[1320px] gap-4", isOwner && "xl:grid-cols-[minmax(0,1fr)_380px] xl:items-start")}>
      <div className="flex min-w-0 flex-col gap-4">
        <Panel>
          <PanelHead icon={ClipboardList} title="Perlu dikerjakan" meta={open.length ? `${open.length} tugas` : undefined} />
          {open.length ? (
            <ul>
              {open.map((t) => (
                <OpenTask key={t.id} task={t} changed={changed} />
              ))}
            </ul>
          ) : (
            <Empty icon={CircleCheck} title="Tidak ada tugas terbuka. Tugas cek stok muncul sendiri saat bahan menipis." />
          )}
        </Panel>
        <Panel>
          <PanelHead icon={History} title="Selesai" />
          {done.length ? (
            <ul>
              {done.map((t) => (
                <DoneTask key={t.id} task={t} isOwner={isOwner} />
              ))}
            </ul>
          ) : (
            <Empty icon={History} title="Belum ada tugas yang selesai." />
          )}
        </Panel>
      </div>
      {isOwner ? <NewTask items={items} changed={changed} /> : null}
    </div>
  );
}

function OpenTask({ task: t, changed }: { task: StaffTask; changed: () => Promise<void> }) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = useIdempotentWrite();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = String(f.get("qty") ?? "").trim().replace(",", ".");
    const observedQty = Number(text);
    if (text && !(observedQty >= 0)) return setError("Hasil hitung harus berupa angka.");
    setBusy(true);
    setError(null);
    try {
      await write(`/api/tasks/${t.id}/complete`, { version: t.version, note: String(f.get("note") ?? ""), ...(text ? { observedQty, unit: String(f.get("unit")) } : {}) });
    } catch (err) {
      setError(messageOf(err));
    }
    await changed();
    setBusy(false);
  }

  return (
    <li className="flex flex-col gap-3 border-t border-[var(--d-line)] p-4 first:border-t-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold wrap-anywhere">{t.title}</h3>
          <p className="mt-0.5 text-[13px] text-[var(--d-mute)]">
            {t.createdFrom === "OPS" ? "Dari pantauan stok" : "Dari pemilik"} · {when(t.createdAt)}
            {t.item ? ` · Stok tercatat ${t.item.available === null ? "belum diisi" : formatQty(t.item.available, t.item.unit)}` : null}
          </p>
        </div>
        {expanded ? null : (
          <Btn icon={Check} onClick={() => setExpanded(true)} aria-label={`Selesaikan ${t.title}`}>
            Selesaikan
          </Btn>
        )}
      </div>
      {expanded ? (
        <form onSubmit={submit} className="flex max-w-[560px] flex-col gap-3">
          {t.item ? (
            <div className="grid grid-cols-[1fr_96px] gap-2">
              <Field label="Hasil hitung (opsional)">
                <input name="qty" inputMode="decimal" autoFocus className={inputCls} placeholder="0" />
              </Field>
              <Field label="Satuan">
                <select name="unit" className={inputCls}>
                  {INPUT_UNITS[t.item.unit].map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </Field>
            </div>
          ) : null}
          <Field label="Catatan hasil">
            <input name="note" required minLength={3} maxLength={300} autoFocus={!t.item} className={inputCls} placeholder={t.item ? "Sudah dihitung, kemasan utuh" : "Sudah dicek, semua lengkap"} />
          </Field>
          {t.item ? <p className="text-[13px] text-[var(--d-mute)]">Stok di aplikasi tidak berubah. Pemilik akan melihat hasil hitungmu.</p> : null}
          <div className="flex gap-2">
            <Btn type="submit" variant="primary" icon={Check} disabled={busy}>
              {busy ? "Menyimpan…" : "Tandai selesai"}
            </Btn>
            <Btn onClick={() => setExpanded(false)} disabled={busy}>
              Batal
            </Btn>
          </div>
        </form>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </li>
  );
}

function DoneTask({ task: t, isOwner }: { task: StaffTask; isOwner: boolean }) {
  const differs = t.observedQty !== null && t.observedQty !== t.recordedQty;
  return (
    <li className="flex flex-col gap-1.5 border-t border-[var(--d-line)] p-4 first:border-t-0">
      <h3 className="text-[15px] font-semibold wrap-anywhere">{t.title}</h3>
      {t.item && t.observedQty !== null ? (
        <p className="text-[14px] tabular-nums">
          Dihitung <b className="font-semibold">{formatQty(t.observedQty, t.item.unit)}</b>, tercatat {t.recordedQty === null ? "belum diisi" : formatQty(t.recordedQty, t.item.unit)}
          {differs ? <span className="ml-2 rounded-md bg-[var(--d-warn-bg)] px-1.5 py-0.5 text-[12px] font-medium text-[var(--d-warn)]">Berbeda</span> : null}
        </p>
      ) : null}
      <p className="text-[14px] wrap-anywhere">{t.note}</p>
      <p className="text-[13px] text-[var(--d-mute)]">
        {t.completedBy ?? "Pengguna lama"} · {t.completedAt ? when(t.completedAt) : null}
      </p>
      {isOwner && differs ? (
        <Link href="/dashboard/data" className="self-start text-[13.5px] font-medium underline underline-offset-4">
          Koreksi stok di Data Usaha
        </Link>
      ) : null}
    </li>
  );
}

function NewTask({ items, changed }: { items: Item[]; changed: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const write = useIdempotentWrite();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const itemId = String(f.get("itemId") ?? "");
    setBusy(true);
    setResult(null);
    try {
      const { replayed } = await write<{ replayed: boolean }>("/api/tasks", { title: String(f.get("title") ?? ""), ...(itemId ? { itemId } : {}) });
      form.reset();
      setResult({ ok: true, text: replayed ? "Tugas ini sudah tersimpan dari percobaan sebelumnya." : "Tugas dikirim ke staf." });
      await changed();
    } catch (err) {
      setResult({ ok: false, text: messageOf(err) });
    }
    setBusy(false);
  }

  return (
    <Panel>
      <PanelHead icon={Plus} title="Buat tugas" />
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        <Field label="Tugas">
          <input name="title" required minLength={3} maxLength={300} className={inputCls} placeholder="Cek kiriman susu pagi" />
        </Field>
        <Field label="Bahan yang dihitung (opsional)">
          <select name="itemId" className={inputCls}>
            <option value="">Tidak ada</option>
            {items.map((i) => (
              <option key={i.itemId} value={i.itemId}>
                {i.name}
              </option>
            ))}
          </select>
        </Field>
        {result?.ok ? <p role="status" className="text-[13.5px] text-[var(--d-ok)]">{result.text}</p> : result ? <ErrorText>{result.text}</ErrorText> : null}
        <Btn type="submit" variant="primary" disabled={busy}>
          {busy ? "Mengirim…" : "Kirim ke staf"}
        </Btn>
      </form>
    </Panel>
  );
}
