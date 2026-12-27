# Dashboard v2

Tampilan baru untuk Pemilik dan Staf. Sekarang berjalan dengan mesin lokal di browser, jadi datanya kembali ke awal saat halaman dimuat ulang. Belum memanggil API.

- Rute: `/mockup-v2/<halaman>`, rangkanya di `src/app/mockup-v2/layout.tsx`.
- Akun diganti dari foto profil. Pemilik: Ringkasan, Chat HQ, Persetujuan, Promo, Laporan, Tugas, Menu & Supplier. Staf: Kasir, Stok, Tugas, Asisten.
- Satu-satunya paket tambahan: `motion`.

## Cara menyambung ke server

1. **Tulis:** ganti isi fungsi di `pintu.ts`. Setiap fungsi sudah mencatat endpointnya dan mengembalikan `Hasil` (`ok`, `status`, `message`). Halaman sudah menunggu hasilnya, menampilkan pesan galat, dan mengunci tombol selama mengirim.
2. **Baca:** ganti isi `useKedai()` di `pintu.ts`. Halaman menerima satu `Workspace` (`ws`). Gabungkan jawaban endpoint baca ke bentuk itu, atau pecah per halaman bila datanya besar.
3. **Tipe:** `mesin/` adalah salinan `src/lib/workspace-model.ts` dan `umkm-engine.ts` dari `feat/own-business` (PR 29), ditambah field opsional dan dikurangi fungsi yang tidak dipakai tampilan ini. Setelah tersambung, arahkan impor `./mesin/...` ke `@/lib/...`.
4. **Hapus:** `demo.ts`, `data-ori.ts`, `mesin/workspace-store.tsx`, serta mesin lokal di `penjualan.ts`, `operasional.ts`, `asisten-staf.ts`, dan `chat-hq.ts` yang perannya sudah diambil server.
5. **Rute:** untuk menggantikan `/dashboard`, ubah `DASAR` di `kerangka.tsx` dan pindahkan folder rutenya.

Yang perlu ditambahkan saat menyambung: `version` untuk perubahan dan penanganan 409, `Idempotency-Key` yang tetap sama saat mengulang kiriman, keadaan memuat untuk pembacaan pertama, dan id dari server.

## Endpoint yang sudah ada

| Halaman | Baca | Tulis |
|---|---|---|
| Rangka, akun, usaha | `GET /api/session` | `POST /api/demo/role`, `/api/demo/preset`, `/api/demo/business`, `/api/demo/reset` |
| Ringkasan | `GET /api/dashboard/analytics`, `/api/drafts`, `/api/reports`, `/api/audit` | `POST /api/drafts/{id}/approve` |
| Chat HQ | `GET /api/plans/chat`, `/api/chat/conversations/{id}/messages` | `POST /api/plans/chat`, `/api/chat` |
| Persetujuan | `GET /api/drafts`, `/api/purchase-orders`, `/api/plans` | `POST /api/drafts/{id}/approve`, `/reject`, `/revise`, `POST /api/plans` |
| Promo | `GET /api/plans` | `POST /api/plans/{id}/evaluation` |
| Laporan | `GET /api/reports`, `/api/automations`, `/api/pos/sales` | `PATCH /api/automations/{id}`, `POST /api/pos/sales/{id}/void` |
| Tugas, Untuk staf | `GET /api/tasks` | `POST /api/tasks`, `POST /api/inventory/adjustments` |
| Menu & Supplier | `GET /api/catalog?include=inactive`, `/api/inventory`, `/api/suppliers`, `/api/policy` | `POST` dan `PATCH` di `/api/catalog`, `/api/inventory-items`, `/api/suppliers`; `PATCH /api/policy` |
| Riwayat | `GET /api/audit` | |
| Kabar | `GET /api/inbox` | `POST /api/inbox/seen` |
| Kasir | `GET /api/catalog`, `/api/pos/promos`, `/api/pos/sales` | `POST /api/pos/sales` |
| Stok | `GET /api/inventory`, `/api/inventory/receipts`, `/api/inventory/movements` | `POST /api/inventory/receipts` |
| Tugas staf | `GET /api/tasks` | `POST /api/tasks/{id}/complete` |

## Belum ada endpointnya

- Tugas otomatis buatan sendiri (cek stok, cek untung, pengingat, hari dan jam bebas). Server baru punya jadwal laporan dan pantauan stok.
- Sematkan, ganti nama, dan hapus percakapan. Pengelompokan percakapan juga masih dari tampilan.
- Hapus usaha dan ganti nama usaha.
- Di Pengaturan: Notifikasi, Tim, alamat outlet, nama dan email profil. Semuanya masih contoh.

## Batas akses

Menu yang berbeda per akun hanya soal tampilan. Saat tersambung, penolakan 403 dari server yang menentukan. Staf tidak boleh menerima modal, untung, supplier, atau total belanja.

## Uji

`npx vitest run src/components/dashboard-v2`
