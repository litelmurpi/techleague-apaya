# Dashboard v2

Tampilan baru untuk Pemilik dan Staf. Sekarang berjalan dengan mesin lokal di browser, jadi datanya kembali ke awal saat halaman dimuat ulang. Belum memanggil API.

**Status: pratinjau.** `/dashboard` tetap dashboard P0. Rute ini hanya terbuka saat `next dev` dan di Preview Deployment Vercel (`VERCEL_ENV=preview`); di produksi jawabannya 404. Untuk mencoba build produksi di komputer sendiri, set `VERCEL_ENV=preview` saat `next build`. Semua aksi, termasuk tugas otomatis, "Coba sekarang", dan "Kembalikan ke data awal", hanya mengubah data di browser.

- Rute: `/mockup-v2/<halaman>`, rangkanya di `src/app/mockup-v2/layout.tsx`.
- Akun diganti dari foto profil. Pemilik: Ringkasan, Chat HQ, Persetujuan, Promo, Laporan, Tugas, Menu & Supplier, dan Kasir lewat tombol di Ringkasan. Staf: Kasir, Stok, Tugas, Asisten.
- Satu-satunya paket tambahan: `motion`.

## Cara menyambung ke server

1. **Tulis:** ganti isi fungsi di `pintu.ts`. Setiap fungsi sudah mencatat endpointnya dan mengembalikan `Hasil` (`ok`, `status`, `message`). Halaman sudah menunggu hasilnya, menampilkan pesan galat, dan mengunci tombol selama mengirim.
2. **Baca:** ganti isi `useKedai()` di `pintu.ts`. Halaman menerima satu `Workspace` (`ws`). Gabungkan jawaban endpoint baca ke bentuk itu, atau pecah per halaman bila datanya besar.
3. **Tipe:** `mesin/` adalah salinan `src/lib/workspace-model.ts` dan `umkm-engine.ts` dari PR 29, ditambah field opsional dan dikurangi fungsi yang tidak dipakai tampilan ini. Setelah tersambung, arahkan impor `./mesin/...` ke `@/lib/...`.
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
| Asisten Staf | `GET /api/chat/conversations/{id}/messages` | `POST /api/chat` (`/api/plans/chat` khusus Pemilik) |

## Beda dengan server yang harus diputuskan saat menyambung

- **Perkiraan stok habis untuk Staf.** `GET /api/inventory` hanya memberi jumlah, dan analytics khusus Pemilik. Status Menipis dan "sekitar 5 hari lagi" di halaman Stok perlu data baru, atau disembunyikan.
- **Sisa target promo di Kasir.** `/api/pos/promos` tidak mengirimnya, dan server tidak menghentikan penjualan saat target tercapai. Tampilan ini menghentikannya.
- **Status "Stok disamakan".** Server belum menyimpan hubungan koreksi dengan tugasnya.
- **Menyamakan stok dengan hasil hitung.** Kirim `version` bahan saat staf menghitung, bukan saat Pemilik mengklik, supaya penjualan sesudahnya tidak tertimpa. Tampilan ini sudah meminta hitung ulang kalau stok bergerak.

Yang sudah disamakan: harga di bawah batas dijawab 422, catatan wajib untuk semua penerimaan barang, hasil promo tidak boleh di bawah catatan kasir, dan koreksi dengan angka yang sama ditolak 400.

## Belum ada endpointnya

- Tugas otomatis buatan sendiri (cek stok, cek untung, pengingat, hari dan jam bebas). Server baru punya jadwal laporan dan pantauan stok.
- Sematkan, ganti nama, dan hapus percakapan. Pengelompokan percakapan juga masih dari tampilan.
- Hapus usaha dan ganti nama usaha.
- Profil: usul `PATCH /api/auth/profile {name, email, currentPassword?}`. Ganti email wajib memeriksa password sekarang dan menolak email yang sudah dipakai (409).
- Password: usul `POST /api/auth/password {currentPassword, newPassword}`. Server memeriksa password lama, membatasi percobaan, dan mengakhiri sesi lain. Tampilan ini tidak menyimpan password, jadi password lama belum benar-benar diperiksa.

Logout sudah ada: `POST /api/auth/logout`. Nama akun berasal dari `GET /api/session` atau endpoint profil.

## Batas akses

Menu yang berbeda per akun hanya soal tampilan. Saat tersambung, penolakan 403 dari server yang menentukan. Staf tidak boleh menerima modal, untung, supplier, atau total belanja.

## Asal kode dan lisensi

| Berkas | Asal | Lisensi |
|---|---|---|
| `kerangka.tsx`, sebagian kelas `cb-*` | [Corbel](https://codeandchill.store/templates/corbel), edisi gratis, Code and Chill. Diubah: isi, navigasi, akun, dan halaman. | [Lisensi Code and Chill](https://codeandchill.store/license): boleh dipakai dan diubah di proyek; tidak boleh dijual atau disebar ulang sebagai pustaka komponen atau template. Tidak menyebut repo publik, jadi perlu konfirmasi pembuatnya. |
| `src/components/ui/ai-agent-response.tsx` | [AI Agent Response](https://21st.dev/@jahed/components/ai-agent-response), Hossain Jahed. | MIT menurut halaman komponennya. Ketentuan 21st.dev meminta tautan ke halaman asal. |

## Uji

`npx vitest run src/components/dashboard-v2`
