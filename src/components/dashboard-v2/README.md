# Dashboard v2

Tampilan baru untuk Pemilik dan Staf. Sekarang berjalan dengan mesin lokal di browser, jadi datanya kembali ke awal saat halaman dimuat ulang. Belum memanggil API.

**Status: pratinjau.** `/dashboard` tetap dashboard P0. Rute ini hanya terbuka saat `next dev` dan di Preview Deployment Vercel (`VERCEL_ENV=preview`); di produksi jawabannya 404. Untuk mencoba build produksi di komputer sendiri, set `VERCEL_ENV=preview` saat `next build`. Semua aksi, termasuk tugas otomatis, "Coba sekarang", dan "Kembalikan ke data awal", hanya mengubah data di browser.

- Rute: `/mockup-v2/<halaman>`, rangkanya di `src/app/mockup-v2/(dashboard)/layout.tsx`. Halaman masuk, daftar, lupa password, password baru, dan undangan berdiri sendiri di luar rangka. Tampilan ini belum memaksa masuk dulu; saat tersambung, jawaban 401 diarahkan ke `/masuk`.
- Akun diganti dari foto profil. Pemilik: Ringkasan, Chat HQ, Persetujuan, Promo, Laporan, Tugas, dan Usaha (Menu & Supplier, Stok, Kasir, Riwayat). Staf: Kasir, Stok, Tugas, Asisten.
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

- Tugas otomatis buatan sendiri (laporan penjualan, cek stok, cek untung, pengingat, hari dan jam bebas). Server baru punya jadwal laporan dan pantauan stok. Yang dibutuhkan:
  - `POST /api/automations`, `PATCH` dan `DELETE /api/automations/{id}`, dan `POST /api/automations/{id}/run` untuk "Coba sekarang".
  - Isi tugas: `name, agent, prompt, cadence, days?, time, destination, report?, note?, email?`.
  - `GET /api/automations/{id}/runs`: waktu, sesuai jadwal atau dicoba, ringkasan, draf terkait, dan status email per alamat (`SENT`, `FAILED`, `UNCERTAIN`).
  - Cron yang lebih rapat. Sekarang sekali sehari jam 07.00, jadi jam lain tidak akan tepat waktu.
- Nomor WhatsApp supplier: perlu kolom baru di supplier. Tombol WhatsApp hanya membuka `wa.me` dengan pesan terisi, jadi tidak butuh API WhatsApp dan aplikasi tidak tahu pesannya jadi dikirim atau tidak.
- Email penerima, paling banyak lima per tugas. Alamat disimpan di server dan hanya bisa diubah Pemilik. Sebelum mengirim, alamat perlu dikonfirmasi pemiliknya, lalu dibatasi jumlah kirimannya. Pengirimnya memakai Resend di server; `RESEND_API_KEY` tidak boleh sampai ke browser. Tampilan ini hanya menyiapkan email dan menulis "Email disiapkan", tidak mengirim apa pun.
- Sematkan, ganti nama, dan hapus percakapan. Pengelompokan percakapan juga masih dari tampilan.
- Hapus usaha dan ganti nama usaha.
- **Daftar akun:** usul `POST /api/auth/register {name, email, password, businessName}`. Dalam satu transaksi membuat pengguna, workspace, outlet, dan keanggotaan Pemilik, lalu mengirim cookie sesi. Email dipakai = 409. Perlu batas percobaan per alamat jaringan dan verifikasi email.
- **Lupa password:** usul `POST /api/auth/forgot {email}` yang selalu menjawab sama, dan `POST /api/auth/reset {token, newPassword}` dengan token sekali pakai yang cepat kedaluwarsa. Emailnya bisa memakai Resend. Halamannya `/password-baru#<token>`: token ditaruh di belakang tanda `#` supaya tidak masuk log server, lalu diperiksa lewat `POST /api/auth/link {token}`. Setelah password diganti, semua sesi lama akun itu diputus. Selama belum ada pengirim email, tautannya hanya dicetak di konsol browser saat `next dev`.
- **Staf:** usul `GET /api/staff`, `POST /api/staff/invites {name, email}`, `POST /api/staff/invites/{id}/link`, `DELETE /api/staff/invites/{id}`, `DELETE /api/staff/{id}`, dan `POST /api/auth/invite/accept {token, password}`. Khusus Pemilik, dibatasi ke usahanya sendiri. Token undangan sekali pakai dan berlaku 7 hari; server hanya menyimpan sidiknya, jadi "Salin tautan" selalu membuat token baru. Mencabut akses harus memutus sesi staf saat itu juga dan tidak menghapus catatannya.
- **Prakiraan:** usul `GET /api/forecast`, memakai `createForecastRunner` dan `projectForecastIngredientNeed` di `src/lib/ai/forecast.ts`, khusus Pemilik. Bentuk yang dibutuhkan layar ada di tipe `Prakiraan` (`prakiraan.ts`). `POST /api/forecast/purchase` membuat draf belanja untuk bahan yang kurang; draf ini tidak terikat menu, jadi server perlu mengizinkan draf tanpa rencana promo. Yang tampil sekarang rata-rata per nama hari dari 28 hari terakhir, bukan TimesFM.
- **Hasil promo lama di jawaban HQ:** balasan `POST /api/plans/chat` perlu kartu `ingatan {terjual, target, saranQty}` dari evaluasi terakhir menu yang sama.
- **Jatah AI habis (PR 35 dan 38):** `POST /api/chat` perlu menolak dengan kode sendiri, usul 429 `AI_BUDGET_EXCEEDED`, sebelum run dibuat supaya percobaannya tidak ikut memotong 15 pesan per jam. Layarnya sudah ada, lengkap dengan tombol "Jawab tanpa AI". Untuk melihatnya di `next dev`: `/chat?ai=AI_BUDGET_EXCEEDED`, `RATE_LIMITED`, atau `AI_FAILED`.
- Menghapus usaha dan akun sungguhan.

Sudah ada: profil, ganti password, dan ganti nama usaha (PR 36), serta batas salah password saat login (PR 39). Seperti di sana, akun demo tidak menampilkan formulir profil dan password.

Logout sudah ada: `POST /api/auth/logout`. Nama akun berasal dari `GET /api/session` atau endpoint profil.

## Saat digabung dengan PR 34 dan 36

Ambil dari sini: halaman masuk, daftar, lupa password, password baru, dan undangan; kartu Staf; Pengaturan dua kolom; tugas Otomatis dan email; Laporan dengan Prakiraan di atas, lalu Jadwal dan Pemantau stok di kolom kanan; tombol WhatsApp; Panduan, jejak promo, dan kerja agen; Prakiraan; kartu `ingatan`; ujung donat yang membulat.

Pertahankan dari PR 34: navigasi yang bisa digeser (`geser.tsx`), penunjuk di grafik (`grafik.tsx`), layar "Membuka data usaha" dan "Data usaha belum terbaca", tanda data lama, langkah AI yang tampil langsung, pesan "Halaman ini belum bisa dibuka" per halaman, serta "Samakan stok" memakai selisih. Itu tidak dibuat ulang di sini.

`tanya-pemilik.ts` hanya pengganti sementara agen AI. Yang perlu ditiru di jawaban server adalah bentuknya: semua yang ditanya dijawab, data yang tidak ada disebut, untung diberi nama menu, dan tanggal ditulis "27 Des".

## Landing

`src/app/page.tsx` menampilkan `src/components/landing/Landing.tsx`. Huruf, warna, tombol, dan kartunya memakai gaya yang sama dengan halaman masuk dan dashboard (`gaya.ts`).

- Semua kalimat ada di `isi.ts` dan hanya menjelaskan fitur yang ada di dashboard. Tugas otomatis buatan sendiri, prakiraan, dan undangan staf belum punya endpoint, jadi cocokkan lagi sebelum rilis.
- Gambar di `public/images/landing/` adalah tangkapan layar dashboard ini. Ambil ulang kalau tampilannya berubah.
- **Jendela demo harus tetap terpisah dari dashboard sungguhan.** Demo memakai mesin di browser ini, tidak memanggil server, dan `next.config.ts` menutup jalurnya ke `/api`. Jangan arahkan `DEMO` di `tautan.ts` ke `/dashboard`. Saat rilis, buka demo ini di alamatnya sendiri (misalnya `/demo`): ganti `DASAR` di `kerangka.tsx`, `ALAMAT`, `DASAR_DEMO`, dan pola di `next.config.ts`, lalu lepas penutup produksi di `mockup-v2/layout.tsx`. Tombol Masuk dan Buat akun mengikuti halaman masuk yang sungguhan.
- Setiap bagian setinggi satu layar. Gerak yang mengikuti guliran ada di `gerak.tsx`; di layar kecil atau saat gerak dikurangi, isinya tampil biasa.

## Batas akses

Menu yang berbeda per akun hanya soal tampilan. Saat tersambung, penolakan 403 dari server yang menentukan. Staf tidak boleh menerima modal, untung, supplier, atau total belanja.

## Asal kode dan lisensi

| Berkas | Asal | Lisensi |
|---|---|---|
| `kerangka.tsx`, sebagian kelas `cb-*` | [Corbel](https://codeandchill.store/templates/corbel), edisi gratis, Code and Chill. Diubah: isi, navigasi, akun, dan halaman. | [Lisensi Code and Chill](https://codeandchill.store/license): boleh dipakai dan diubah di proyek; tidak boleh dijual atau disebar ulang sebagai pustaka komponen atau template. Tidak menyebut repo publik, jadi perlu konfirmasi pembuatnya. |
| `src/components/ui/ai-agent-response.tsx` | [AI Agent Response](https://21st.dev/@jahed/components/ai-agent-response), Hossain Jahed. | MIT menurut halaman komponennya. Ketentuan 21st.dev meminta tautan ke halaman asal. |

## Uji

`npx vitest run src/components/dashboard-v2`
