"use client";
// Isi awal untuk peninjauan. Hapus berkas ini saat data sudah datang dari server.
import { useEffect } from "react";
import { buatAlur } from "./alur";
import { judulTugas } from "./bahasa";
import { denganIngatan } from "./chat-hq";
import { kedaiPagi, pakaiDataOri } from "./data-ori";
import { nextAutomationSlot, recordEvaluation, runPlanFromChat, triggerAutomationNow, type AutomationJob, type Workspace } from "./mesin/workspace-model";
import { actions, getState } from "./mesin/workspace-store";

/** Slot jadwal terakhir sebelum sekarang. */
function slotLalu(job: AutomationJob, now: number): number | null {
  let slot: number | null = null;
  for (let t = nextAutomationSlot(job, now - 8 * 86_400_000); t !== null && t <= now; t = nextAutomationSlot(job, t)) slot = t;
  return slot;
}

/** Mengisi demo lewat mesin yang sama dengan aplikasi, supaya layar tidak mulai kosong. true selama belum terisi. */
export function useCeritaDemo(ws: Workspace | undefined): boolean {
  const perlu = ws?.presetKey === "kedai-kopi-senja" && ws.plans.length === 0;
  useEffect(() => {
    if (!perlu) return;
    const s = getState();
    if (s.workspaces.find((w) => w.id === s.activeId)?.plans.length) return;
    actions.apply((awal, _role, now) => {
      const role = "OWNER" as const;
      // Tugas dianggap sudah ada sejak minggu lalu, jadi malam dan pagi terakhirnya sempat berjalan.
      let w: Workspace = { ...pakaiDataOri(awal, now), automations: awal.automations.map((j) => ({ ...j, name: judulTugas(j), createdAt: now - 9 * 86_400_000 })) };
      const malam = slotLalu(w.automations[0], now) ?? now;
      const promo = (offerId: string, targetQty: number, priceIdr: number, teks: string) => (t: number) => { const lama = w; w = denganIngatan(lama, runPlanFromChat(w, { offerId, targetQty, priceIdr, budgetIdr: null }, teks, { role, now: t })); w.chat.at(-1)!.alur = buatAlur(lama, w); w.chat.slice(lama.chat.length).forEach((m) => { m.percakapan = `contoh-${t}`; }); };
      const acara: { t: number; jalan: (t: number) => void }[] = [
        { t: now - 5 * 86_400_000, jalan: promo("paket-wisuda", 10, 22000, "Siapkan 10 Paket Wisuda harga Rp22.000.") },
        { t: now - 3 * 86_400_000, jalan: (t) => { w = recordEvaluation(w, w.plans[0].id, 9, { role, now: t }).ws; } },
        { t: malam - 20 * 60_000, jalan: promo("caramel-oat-latte", 20, 24000, "Siapkan 20 Caramel Oat Latte harga Rp24.000.") },
        { t: malam - 10 * 60_000, jalan: promo("paket-wisuda", 50, 22000, "Siapkan 50 Paket Wisuda harga Rp22.000.") },
        ...w.automations.filter((j) => j.active).flatMap((j) => { const t = slotLalu(j, now); return t === null ? [] : [{ t, jalan: () => { w = triggerAutomationNow(w, j.id, { role, now: t, scheduledAt: t }).ws; } }]; }),
      ];
      acara.sort((a, b) => a.t - b.t).forEach((a) => a.jalan(a.t));
      return w;
    });
    actions.addWorkspace(kedaiPagi(Date.now()));
  }, [perlu]);
  return perlu;
}
