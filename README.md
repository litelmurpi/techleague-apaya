# AI Headquarters

Ruang kerja agen AI untuk pemilik coffee shop. Tulis tujuan promo dengan bahasa sehari-hari, lalu agen menghitung margin, mengecek stok, menyiapkan draf belanja ke supplier, dan membuat poster. Pembelian baru tercatat setelah pemilik menyetujuinya.

Dibuat untuk **Tech League 2026, cabang Software Development** (GDG on Campus IPB).

## Masalah yang diselesaikan

Pemilik coffee shop biasanya menghitung HPP, stok, belanja bahan, promosi, dan hasil penjualan di tempat yang terpisah. Akibatnya harga promo bisa menggerus margin, atau bahan habis saat promo berjalan. Ini masih hipotesis tim. Rencana validasinya ada di [PRD](docs/PRD-AI-Headquarters-Tech-League-2026.md).

Contoh dengan data demo Kedai Kopi Senja:

1. Pemilik menulis: *"Siapkan 50 Paket Wisuda harga Rp18.000."*
2. Finance menghitung HPP Rp12.500. Margin 30,56% ada di bawah batas 35%, jadi agen berhenti dan menawarkan harga lain.
3. Pemilik memilih Rp22.000. Ops mengecek stok, membandingkan supplier, lalu menyiapkan draf PO.
4. Creative menyiapkan poster dengan harga yang sudah lolos.
5. Pemilik menyetujui, merevisi, atau menolak draf. Keputusannya tercatat di Riwayat.
6. Setelah promo selesai, hasil penjualan dari POS dibandingkan dengan target.

## Pembagian kerja agen

| Agen | Tugas | Data yang boleh dibaca |
|---|---|---|
| **HQ Orchestrator** | Memahami tujuan pemilik dan meneruskannya ke agen lain | Konteks outlet dan kebijakan |
| **Finance** | HPP, margin, ringkasan penjualan, evaluasi promo | Biaya dan penjualan |
| **Ops** | Stok, kebutuhan bahan, perbandingan supplier | Stok dan penawaran supplier |
| **Creative** | Poster dan teks promo | Nama menu dan harga yang sudah lolos |
| **Asisten Staf** | Resep, stok operasional, promo aktif, tugas | Data operasional, tanpa biaya dan laba |

Batas yang dijaga server, bukan prompt:

- **Angka tidak dihitung oleh model.** HPP, margin, kebutuhan bahan, dan total PO dihitung oleh kode dengan aturan tetap.
- **Agen tidak bisa menyetujui PO.** Tidak ada tool untuk itu. Persetujuan hanya lewat aksi pemilik.
- **Draf yang datanya sudah berubah ditolak.** Kalau biaya, stok, resep, atau kebijakan berubah, draf menjadi `STALE`.
- **Klik ganda tidak membuat dua PO.** Satu draf menghasilkan paling banyak satu PO.
- **Pemakaian AI dibatasi** 15 permintaan per jam, per sesi dan per alamat jaringan.

## Arsitektur

```mermaid
flowchart LR
  UI["Halaman web<br/>pemilik dan staf"] --> API["Route API Next.js<br/>sesi, peran, validasi"]
  API --> CHAT["/api/chat<br/>HQ dan agen spesialis"]
  API --> SVC["Layanan bisnis<br/>POS, stok, persetujuan"]
  CHAT --> LLM["Model AI<br/>diatur per agen"]
  CHAT --> TOOL["Tool per agen"]
  TOOL --> ENG["Mesin hitung<br/>HPP, margin, PO"]
  SVC --> ENG
  CHAT --> DB[("PostgreSQL")]
  SVC --> DB
  SVC --> EV["Event dan antrean job"]
  CRON["Cron harian"] --> EV
  EV --> DB
```

| Bagian | Teknologi |
|---|---|
| Aplikasi | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4 |
| AI | AI SDK 7 dengan Google Gemini, model diatur per agen |
| Database | PostgreSQL di Neon, atau PGlite tertanam untuk lokal, lewat Drizzle ORM |
| Validasi dan sesi | Zod, cookie sesi bertanda tangan (jose) |
| Tes | Vitest |

## Menjalankan di komputer sendiri

Butuh **Node.js 22.13 atau lebih baru** (dites dengan 24.11) dan npm. Database dan API key tidak wajib.

```bash
git clone https://github.com/litelmurpi/techleague-apaya.git
cd techleague-apaya
npm ci
npm run dev
```

Buka <http://localhost:3000>.

Tanpa pengaturan apa pun, data disimpan di memori dan hilang saat server dimatikan. Chat HQ dijawab perhitungan berbasis aturan, tanpa AI.

### Mencoba demo

1. Buka <http://localhost:3000/dashboard>, lalu klik **Mulai demo**.
2. Buka **Chat HQ** dan klik contoh **Siapkan 50 Paket Wisuda harga Rp18.000**.
3. Pilih harga **Rp22.000**, lalu tinjau draf PO dan setujui.
4. Buka **Usaha**, lalu **Riwayat** untuk melihat catatannya.
5. Pilih **Kedai Kopi Pagi** dari foto profil di kanan atas untuk mencoba kedai kedua, lalu tulis **Siapkan 40 Americano Regular harga Rp18.000** di Chat HQ. Menu, resep, dan supplier-nya berbeda, tetapi mesin hitungnya sama.
6. Atau pilih **Buat usaha sendiri** di daftar yang sama. Usahanya mulai kosong: isi bahan, menu, dan supplier di **Menu & Supplier**, lalu minta promo di Chat HQ.
7. Ganti akun ke **Staf** dari foto profil untuk melihat tampilan kasir dan tugas. Asisten Staf baru aktif kalau model AI sudah diatur.

Semua data demo sintetis. Setiap sesi mendapat outlet sendiri, dan data tiap kedai tersimpan terpisah. **Reset demo** mengembalikan kedai yang sedang dibuka ke awal. Usaha buatan sendiri tersimpan di server selama 24 jam, satu per pengunjung, dan **Reset demo** menghapusnya.

### Pengaturan

Salin `.env.example` menjadi `.env.local`, lalu isi yang diperlukan. Jangan pernah commit file ini.

| Variabel | Kegunaan | Wajib |
|---|---|---|
| `DATABASE_URL` | PostgreSQL Neon | Produksi |
| `SESSION_SECRET` | Menandatangani cookie sesi, minimal 32 karakter | Produksi |
| `CRON_SECRET` | Mengizinkan penjadwal memanggil `/api/cron/dispatch` | Untuk job terjadwal |
| `GOOGLE_GENERATIVE_AI_API_KEY` | API key Gemini | Untuk AI |
| `AI_HQ_MODEL`, `AI_FINANCE_MODEL`, `AI_OPS_MODEL`, `AI_CREATIVE_MODEL`, `AI_STAFF_MODEL` | Model tiap agen, ditulis `google:<id model>` | Untuk AI |
| `AI_<PERAN>_FALLBACK_MODEL` | Model cadangan saat penyedia sibuk | Tidak |
| `PGLITE_DIR` | Menyimpan database lokal ke disk, misalnya `.data/pglite` | Tidak |
| `PO_DRAFT_TTL_MS` | Masa berlaku draf PO, bawaan 24 jam | Tidak |

### Memakai Neon

Database lokal menjalankan migrasi sendiri. Untuk Neon, migrasi di folder `drizzle/` harus dijalankan dulu. Perintah ini membaca `DATABASE_URL` dari `.env` atau dari terminal, **bukan** dari `.env.local`:

```bash
npx drizzle-kit migrate
```

## Tes dan pemeriksaan

```bash
npm test            # semua tes
npm run lint        # ESLint
npx tsc --noEmit    # pemeriksaan tipe
npm run build       # build produksi
```

Tes memakai PGlite dan model tiruan, jadi tidak butuh database atau API key. Di laptop yang lambat, jalankan `npx vitest run --maxWorkers=1`.

## Struktur folder

| Folder | Isi |
|---|---|
| `src/app/` | Halaman dan route API |
| `src/components/` | Tampilan landing page dan dashboard |
| `src/lib/umkm-engine.ts` | Mesin hitung HPP, margin, stok, dan PO |
| `src/lib/ai/` | Agen, tool, memori, dan job AI |
| `src/server/` | Sesi, POS, stok, persetujuan, laporan, dan antrean job |
| `src/db/` dan `drizzle/` | Skema, data demo, dan migrasi |
| `docs/` | PRD, kontrak API, panduan desain, dan status proyek |

## Status saat ini

Per 27 Desember 2026:

- **Sudah jalan di lokal:** POS, stok, Chat HQ, persetujuan PO, evaluasi, laporan terjadwal berbasis aturan, tugas staf, Kabar, Menu & Supplier, Riwayat, dua kedai contoh (Kedai Kopi Senja dan Kedai Kopi Pagi), dan usaha buatan sendiri.
- **Masih dikerjakan:** pekerja AI yang menjalankan job otomatis di latar belakang ([PR #30](https://github.com/litelmurpi/techleague-apaya/pull/30), masih draf). Laporan terjadwal saat ini ditulis server dengan aturan tetap, tanpa model AI.
- **Belum dites dengan layanan asli:** Gemini dan Neon. Alur AI baru diuji dengan model tiruan, dan belum ada hasil dari staging.
- **Belum ada:** pendaftaran akun. Form masuk di `/login` masih contoh tampilan, jadi gunakan sesi demo.
- **Di luar cakupan lomba:** pembayaran, pengiriman PO langsung ke supplier, dan sambungan ke POS lain.

Perkembangan terbaru ada di [status proyek](docs/PROJECT-STATUS.md).

## Asal kode dan lisensi

| Berkas | Asal | Lisensi |
|---|---|---|
| `src/components/dashboard-v2/kerangka.tsx` dan sebagian kelas `cb-*` | [Corbel](https://codeandchill.store/templates/corbel), edisi gratis, Code and Chill. Diubah: isi, navigasi, akun, dan halaman. | [Lisensi Code and Chill](https://codeandchill.store/license): boleh dipakai dan diubah di proyek, tidak boleh dijual atau disebar ulang sebagai pustaka komponen atau template. Repo publik tidak disebut, jadi masih perlu konfirmasi pembuatnya. |
| `src/components/ui/ai-agent-response.tsx` | [AI Agent Response](https://21st.dev/@jahed/components/ai-agent-response), Hossain Jahed. | MIT menurut halaman komponennya. |

## Tim

| Anggota | Tanggung jawab |
|---|---|
| [Azfa](https://github.com/litelmurpi) | Ketua tim, aturan bisnis dan tool agen |
| [Ilyas](https://github.com/tacybanana) | Integrasi AI, orkestrasi agen, dan memori |
| [Revaldy Sandy Aji](https://github.com/MuchhammadRevaldy) | Backend, database, POS, dan persetujuan |
| [Wasima](https://github.com/wasima00) | Integrasi frontend, QA, dan materi lomba |

## Dokumen

- [PRD](docs/PRD-AI-Headquarters-Tech-League-2026.md)
- [Kontrak API](docs/api/API-CONTRACT.md) dan [OpenAPI](docs/api/openapi.json)
- [Panduan desain](docs/DESIGN.md)
- [Pembagian tugas](docs/JOBDESK-TIM.md)
- [Aturan kontribusi](AGENTS.md)
