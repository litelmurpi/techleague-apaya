# Jobdesk Tim AI Headquarters

Tech League 2026 · Software Development · 4 anggota

Pembagian kerja ini mengikuti [PRD v1.1](PRD-AI-Headquarters-Tech-League-2026.md) dan [kondisi proyek](context.md). Prioritas tim adalah menyambungkan dashboard, agent, dan database sampai pemilik bisa menyetujui draf pembelian di aplikasi dan melihat kembali hasilnya setelah halaman dimuat ulang.

| Anggota | Tanggung jawab | Hasil yang bisa diperiksa |
|---|---|---|
| **litelmurpi (azfa) — Desain agent dan business tools**| Tetapkan kapan agent meminta klarifikasi, menawarkan perubahan harga, mengecek stok, atau menyiapkan draf. Bungkus fungsi engine yang sudah ada menjadi tools untuk membaca konteks outlet dan menghitung HPP, margin, serta kebutuhan stok. Definisikan input, hasil, dan kondisi gagal tiap tool bersama Ilyas. Pegang keputusan scope dan review akhir proposal. | Tool memberi hasil yang bisa dicocokkan dengan fixture. Agent menunggu pilihan pemilik ketika margin di bawah batas. Keputusan itu terlihat di skenario demo. |
| **Ilyas (`tacybanana`) — Integrasi Gemini dan tool calling** | Bangun `/api/chat`, daftarkan tools ke Gemini, tangani percakapan saat model memanggil tool, dan teruskan status ke Live Agent Trace. Tangani timeout dan kegagalan tool. Uji bersama ketua tim dari prompt sampai hasil tool. | Prompt promo memicu tool yang benar. Jejaknya tampil di dashboard. Pengguna bisa melanjutkan setelah memilih harga atau memperbaiki data. |
| **Revaldy Sandy Aji — Backend, database, dan persetujuan** | Sambungkan sesi serta workspace ke Neon. Sediakan data outlet dan penyimpanan draf untuk agent. Validasi otorisasi pemilik, versi dan kesegaran draf, lalu catat PO internal dan audit dalam transaksi. | Data bertahan setelah reload. Staf dan draf kedaluwarsa ditolak. Dua permintaan persetujuan untuk draf yang sama menghasilkan satu PO. |
| **wasima00 — Integrasi frontend, QA demo, dan materi lomba** | Sambungkan chat, kartu hasil, Data Usaha, dan antrean persetujuan ke API. Tampilkan status pemrosesan dan cara melanjutkan saat terjadi kegagalan. Siapkan uji di browser, screenshot, poster lomba, dan QR ke halaman publik. | Juri bisa membuka demo, memberi tujuan, meninjau draf, menyetujui, dan melihat PO serta audit melalui UI. QR dan sesi demo bisa dipakai dari browser baru. |

## Pekerjaan pertama ketua tim dan Ilyas

Gunakan preset **Kedai Kopi Senja** dan prompt *“Siapkan promo wisuda untuk 50 paket dengan harga Rp18.000.”*

1. **Ketua tim** menyiapkan tool margin dan opsi harga dari engine. Jika margin di bawah kebijakan outlet, keluaran tool mencantumkan alasannya dan opsi harga yang bisa dipilih pemilik.
2. **Ilyas** mendaftarkan tool ke Gemini dan menghubungkannya ke `/api/chat`. Jejak aktivitas memperlihatkan panggilan tool dan hasilnya.
3. **Uji bareng** sampai agent menunggu pilihan harga. Setelah pemilik memilih, jalankan pemeriksaan margin ulang dan lanjutkan ke cek stok jika memenuhi batas.
4. **Sambungkan dengan Revaldy dan wasima00.** Jika ada kekurangan bahan, agent membuat draf melalui backend dan UI menampilkannya untuk ditinjau. Pemilik menyetujui lewat layanan persetujuan backend, lalu UI menampilkan nomor PO dan catatan audit.

## Koordinasi dan target bersama

- Sepakati bentuk data workspace dan draf dengan Revaldy, lalu sepakati format status chat serta respons persetujuan dengan wasima00. Gunakan data demo yang sama agar tiap bagian bisa dikerjakan dan diperiksa secara paralel.
- Setiap PIC menyiapkan bukti uji dan menulis bagian teknis proposal sesuai modulnya. Ketua tim mengambil keputusan scope dan meninjau draft akhir. wasima00 menyatukan pengujian dari sisi pengguna.
- **23 Desember** adalah checkpoint untuk memeriksa alur utama di staging. Buktikan promo → koreksi harga → cek stok → draf → persetujuan → PO dan audit setelah reload. Uji juga penolakan, akses staf, dan persetujuan ganda. Ulangi pada preset ritel dan usaha kustom sesuai PRD.
- **28 Desember** adalah target penetapan fitur yang akan masuk aplikasi, proposal, dan video. **3 Januari** adalah target pembekuan fitur sesuai jadwal internal PRD.
- Saat demo, ketua tim menjelaskan keputusan agent dan aturan bisnis. Ilyas menunjukkan panggilan tool dan hasilnya. Revaldy menjelaskan batas persetujuan serta bukti transaksi. wasima00 memandu alur dari halaman publik ke dashboard.
