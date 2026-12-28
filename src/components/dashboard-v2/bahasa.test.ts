import { describe, expect, it } from "vitest";
import { presetKedaiKopiSenja, runHq, runPlanFromChat, type Workspace as Mesin } from "@/lib/workspace-model";
import { buatAlur } from "./alur";
import { ramah, waktuTeks } from "./bahasa";
import type { ChatMessage, Workspace } from "./kedai";
import { cariPercakapan, daftarPercakapan } from "./percakapan";

const TEKNIS = /\b(HPP|PENDING|BLOCKED|STALE|EXECUTED|SUPERSEDED|CURRENT|guardrail|HITL|draf|PO|Orchestrator|margin|Diblokir)\b/i;
const now = Date.parse("2026-12-28T10:00:00+07:00");
const O = { role: "OWNER", now } as const;
const rencana = (harga: number) => runPlanFromChat(presetKedaiKopiSenja(now), { offerId: "paket-wisuda", targetQty: 50, priceIdr: harga, budgetIdr: null }, "a", O);
const uraian = (w: Mesin, m = w.chat.at(-1)!) => buatAlur(w as unknown as Workspace, m);

describe("bahasa di layar", () => {
  it("balasan aturan dan uraian hitungannya tidak membawa istilah teknis", () => {
    const w = presetKedaiKopiSenja(now);
    const semua = [rencana(22000), rencana(18000), runHq(w, "Hitung 20 cup Matcha Latte harga Rp25.000.", "HQ", O), ...(["OPS", "FINANCE", "CREATIVE"] as const).map((r) => runHq(w, "Cek 50 Paket Wisuda harga Rp22.000", r, O))];
    for (const x of semua) for (const m of x.chat.filter((c) => c.role === "agent")) {
      for (const s of [m.text, ...(m.steps ?? []).map((l) => l.summary)]) expect(ramah(s)).not.toMatch(TEKNIS);
      expect(JSON.stringify(uraian(x, m))).not.toMatch(TEKNIS);
    }
  });

  it("waktu relatif mengikuti hari WIB", () => {
    expect(waktuTeks(Date.parse("2026-12-27T21:00:00+07:00"), now)).toBe("kemarin jam 21.00");
    expect(waktuTeks(Date.parse("2026-12-29T00:30:00+07:00"), now)).toBe("besok jam 00.30");
  });
});

describe("uraian hitungan", () => {
  it("memakai angka dari kartu jawabannya", () => {
    const teks = JSON.stringify(uraian(rencana(22000)));
    expect(teks).toContain("Rp12.500"); // modal
    expect(teks).toContain("Kurang **10 L**");
    expect(teks).toContain("Rp240.000");
  });

  it("tidak menjelaskan jawaban lama dengan resep yang sudah berubah", () => {
    const w = structuredClone(rencana(18000));
    w.items.forEach((i) => { if (i.unitCostIdr !== null) i.unitCostIdr *= 2; });
    const teks = JSON.stringify(uraian(w));
    expect(teks).toContain("Rp12.500");
    expect(teks).not.toContain("Yang paling besar");
  });

  it("untuk jawaban AI hanya menampilkan langkahnya, tanpa mengarang pikirannya", () => {
    const m: ChatMessage = { id: "x", route: "HQ", role: "agent", text: "Halo", at: now, ai: { conversationId: "c1" } as ChatMessage["ai"], steps: [{ agent: "HQ", tool: "check_stock", status: "ok", summary: "Stok cukup", ms: 4 }, { agent: "HQ", tool: "model.generate", status: "ok", summary: "", ms: 9 }] };
    expect(uraian(rencana(22000), m).map((l) => l.type)).toEqual(["step"]);
  });
});

describe("percakapan", () => {
  const pesan = (id: string, at: number, text: string, ai?: string) => ({ id, route: "HQ", role: "user", at, text, ...(ai ? { ai: { conversationId: ai } } : {}) }) as ChatMessage;
  it("mengelompokkan AI per percakapan dan jawaban aturan per hari WIB", () => {
    const daftar = daftarPercakapan({ chat: [pesan("1", now - 86_400_000, "kemarin"), pesan("2", now, "Cek stok"), pesan("3", now + 1, "promo", "a"), pesan("4", now + 2, "lanjut", "a"), { ...pesan("5", now, "lain"), route: "OPS" }] }, "HQ");
    expect(daftar.map((p) => [p.id, p.judul, p.pesan.length])).toEqual([["a", "promo", 2], ["hari-2026-12-28", "Cek stok", 1], ["hari-2026-12-27", "kemarin", 1]]);
    expect(cariPercakapan(daftar, "LANJUT").map((p) => p.id)).toEqual(["a"]);
  });
});
