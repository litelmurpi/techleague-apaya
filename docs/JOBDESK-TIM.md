# Jobdesk Tim AI Headquarters

Tech League 2026 · Software Development · 4 anggota

Pembagian kerja ini mengikuti [PRD v1.7](PRD-AI-Headquarters-Tech-League-2026.md). Landing page dan dashboard demo telah dibangun Ilyas pada branch dev; perlu integrasi server, Gemini, dan fitur operasional. Prioritas tim adalah menyambungkan dashboard, agent, dan database sampai pemilik bisa menyetujui draf pembelian di aplikasi dan melihat kembali hasilnya setelah halaman dimuat ulang.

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
- **23 Desember** adalah checkpoint untuk memeriksa alur utama di staging. Buktikan promo → koreksi harga → cek stok → draf → persetujuan → PO dan audit setelah reload. Uji juga penolakan, akses staf, dan persetujuan ganda. Ulangi pada profil coffee shop kedua dan coffee shop kustom sesuai PRD; pertahankan preset ritel sebagai regresi internal engine.
- **28 Desember** adalah target penetapan fitur yang akan masuk aplikasi, proposal, dan video. **3 Januari** adalah target pembekuan fitur sesuai jadwal internal PRD.
- Saat demo, ketua tim menjelaskan keputusan agent dan aturan bisnis. Ilyas menunjukkan panggilan tool dan hasilnya. Revaldy menjelaskan batas persetujuan serta bukti transaksi. wasima00 memandu alur dari halaman publik ke dashboard.

## Tambahan scope P0 (koordinasi tim)

POS sederhana, mutasi stok, dashboard analytics dan event-driven automation melengkapi seluruh alur promo. Jobdesk awal di atas tetap berlaku. Berikut pembagian tambahan yang disetujui Ilyas untuk tiga builder (Azfa, Ilyas, Revaldy); penerimaan tim, estimasi dan checkpoint perlu diselaraskan bersama.

| Anggota | Tambahan tanggung jawab |
|---|---|
| Azfa | Kontrak threshold/trigger bisnis dan tools Finance, Ops, Creative, serta aturan keputusan dan validasi hasil. Menentukan kondisi bisnis yang layak memicu pekerjaan agent, termasuk tugas operasional staf dan tool yang boleh digunakan staf. Definisikan metric insight, coverage minimal, trigger perubahan, evaluasi realisasi dan validasi aturan learning loop. |
| Ilyas | Satu HQ untuk chat dan event/job, Gemini sebagai provider integrasi pertama dan konfigurasi provider/model per agent sejak MVP, HQ menggunakan model reasoning tertinggi tersedia dan tervalidasi; routing event ke agent, context, tool execution, AI job runner yang mengambil tugas via kontrak backend dan mengembalikan hasil/trace/status; pengujian AI, penanganan gagal, serta benchmark dan integrasi forecasting TimesFM 2.5 untuk Finance/Ops. Satu Asisten AI staf dengan prompt/context/tool allowlist terbatas dan uji penolakan akses. Lead Context Graph runtime, shared agent memory, retrieval terotorisasi, insight/learning loop, integrasi pola/forecast serta tes freshness dan outcome. |
| Revaldy (Sandy) | Transaksi POS/mutasi stok berbasis BOM canonical (resep/komponen, snapshot HPP/resep, reversal), penerbitan event bisnis, dispatcher/scheduler, durable job/status/retry/dedup, sumber data outlet dan penyimpanan hasil lewat kontrak yang digunakan AI job runner Ilyas. Juga halaman POS khusus, dashboard analytics, Inbox, tampilan hasil automasi, workspace staf (stok, promo aktif, tugas/notifikasi, chat staf), persistence tugas/notifikasi, enforcement role/outlet di server dan QA lintas role modul tambahan. Tambahkan kepemilikan persistence chat/run/plan/artifact dan business insight berversi, source links, scoped retrieval service, invalidasi dari event committed dan re-evaluation idempotent. POS belum menjadi tugas eksplisit pada jobdesk GitHub v1.1. |
| Wasima | Menjalankan tanggung jawab awal GitHub pada tabel di atas, termasuk QA demo dan materi lomba. |
| PIC belum ditetapkan | Integrasi transport/provider email opt-in. Ilyas menangani eksekusi agent pelaporan, Azfa menangani aturan dan tools, Revaldy menangani riwayat data serta jadwal. |

Revaldy memiliki cakupan full-stack paling luas; gunakan UI existing dan irisan POS → mutasi → analytics → event/job sebagai prioritas integrasi. Azfa dan Ilyas menguji modul AI sendiri; Wasima tetap menjalankan QA demo sesuai jobdesk awal. Estimasi waktu tiap builder belum tersedia.

Alur lintas PIC: POS/event atau cron (Revaldy) → kondisi trigger bisnis (Azfa) → job tersimpan (Revaldy) → AI job runner dan HQ (Ilyas) → tools (Azfa/Ilyas) → simpan hasil, dashboard/Inbox dan approval owner (Revaldy). Staf menggunakan POS sebagai halaman awal; owner masuk dashboard. Tugas sederhana seperti pemeriksaan fisik stok mengalir dari temuan Ops ke tugas/notifikasi staf; hasil pemeriksaan kembali ke owner. Azfa mengatur kapan tugas dibuat, Ilyas menjalankan agent dan chatbot staf, Sandy menyimpan dan menampilkan tugas serta memastikan otorisasi. Forecasting TimesFM 2.5 dibangun Ilyas, data berasal dari histori POS/stock milik outlet, aturan penggunaan hasil ditetapkan bersama Azfa. Diagram di PRD §5 merinci alur.

### Deliverable wajib Context Graph dan memory

| Builder | Keluaran implementasi yang harus tersedia |
|---|---|
| Ilyas | Runtime `getContextForTask` / graph retrieval dan role-context adapter yang bisa diuji dengan fixture; orkestrasi memory dan handoff typed refs, insight refresh pada job runner, reuse outcome promo dan forecast. Uji context fresh, data kurang, versi stale, role denial, restart dan outcome reuse. |
| Azfa | Schema/semantik tool dan business rules deterministik untuk insight weekday/weekend (sample/coverage), stock shortage/recovery, promo outcome dan forecast interpretation; expected calculation/edge case dan trigger eligibility. |
| Sandy | Service scoped `getRelatedContext`, `listRelevantInsights`, `upsertInsight`, artifact/outcome persistence, link IDs/versions, atomic committed event/invalidasi-recompute dan job tools. Persist thread/plan/run/insight; tenant/role privacy dan idempotency. Sediakan API projection insight/outcome pada dashboard/report/plan existing. |
| Wasima | QA AT-22–24 melalui UI existing: konteks dapat diretriev setelah reload, laporan/insight memiliki sumber dan freshness, re-run tidak duplikat, staf dan tenant lain ditolak, evaluasi sebelumnya tersedia bagi agent berdasarkan role. |

Shared Context Graph, memory dan insight/learning loop merupakan P0 wajib yang diterima Ilyas; PIC di atas adalah tanggung jawab implementasi. Draft Shared Builder API Contract v0.2 menjadi batas integrasi teknis; field, schema dan urutan integrasi perlu diselaraskan oleh builder tanpa membuka ulang scope.

Baseline pembagian awal tersedia pada [jobdesk GitHub v1.1](https://github.com/litelmurpi/techleague-apaya/blob/c12b98d39699884ce7504b7661b590cb06f9fed7/JOBDESK-TIM.md).
