# Demo di landing

Salinan dashboard yang berjalan sepenuhnya di browser, ditampilkan di dalam landing. Datanya kembali ke awal saat halaman dimuat ulang.

**Demo ini tidak boleh tersambung ke server.** Kodenya tidak memanggil API, dan `next.config.ts` menutup jalur `/demo` ke `/api` lewat `connect-src`. Jangan arahkan `DEMO` di `src/components/landing/tautan.ts` ke `/dashboard`.

- Dashboard yang tersambung server ada di `src/components/dashboard-v2`, rutenya `/dashboard`. Perbaikan di sana tidak otomatis ikut ke sini.
- Demo punya beberapa fitur yang belum ada di server: tugas otomatis dengan jadwal bebas, kartu prakiraan 7 hari, undangan staf, daftar akun, serta sematkan, ganti nama, dan hapus percakapan.
- Rute: `/demo/<halaman>`. Tidak diindeks mesin pencari.

## Landing

`src/app/page.tsx` menampilkan `src/components/landing/Landing.tsx`. Semua kalimatnya ada di `isi.ts` dan `CaraKerja.tsx`.

- Tulis hanya fitur yang ada di dashboard server. Kalau fiturnya berubah, ubah juga kalimatnya.
- Gambar di `public/images/kedai/` adalah tangkapan layar demo. Beri nama folder baru saat mengganti gambar, supaya browser tidak memakai yang lama.
- Gerak yang mengikuti guliran ada di `gerak.tsx`, guliran halusnya di `halus.tsx`. Di layar kecil atau saat gerak dikurangi, isinya tampil biasa.

## Asal kode dan lisensi

| Berkas | Asal | Lisensi |
|---|---|---|
| `kerangka.tsx`, sebagian kelas `cb-*` | [Corbel](https://codeandchill.store/templates/corbel), edisi gratis, Code and Chill. Diubah: isi, navigasi, akun, dan halaman. | [Lisensi Code and Chill](https://codeandchill.store/license): boleh dipakai dan diubah di proyek; tidak boleh dijual atau disebar ulang sebagai pustaka komponen atau template. Tidak menyebut repo publik, jadi perlu konfirmasi pembuatnya. |
| `src/components/ui/ai-agent-response.tsx` | [AI Agent Response](https://21st.dev/@jahed/components/ai-agent-response), Hossain Jahed. | MIT menurut halaman komponennya. Ketentuan 21st.dev meminta tautan ke halaman asal. |

## Uji

`npx vitest run src/components/demo`
