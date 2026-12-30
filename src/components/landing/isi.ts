// Isi landing. Semua kalimat menjelaskan fitur yang memang ada di dashboard; kalau fiturnya berubah, ubah juga di sini.
import {
  BellRing, CalendarRange, ClipboardCheck, ClipboardList, Download, FileText, Gauge, History, Megaphone, MessageSquare, Moon, Package, PackageCheck, ScrollText,
  Search, ShieldCheck, ShoppingBasket, Sprout, Store, Tags, Truck, Wallet, type LucideIcon,
} from "lucide-react";
import type { AgentKey } from "@/components/dashboard-v2/mesin/workspace-model";

export const AGEN: { agen: AgentKey; nama: string; isi: string; kerja: string[] }[] = [
  { agen: "HQ", nama: "HQ", isi: "Menerima permintaanmu, membagi tugas, lalu merangkum hasilnya.", kerja: ["Mengubah satu kalimat jadi rencana promo", "Merangkum kondisi kedai di Brief HQ", "Memberi saran dari hasil promo sebelumnya"] },
  { agen: "FINANCE", nama: "Keuangan", isi: "Menjaga supaya setiap menu dan promo tetap untung.", kerja: ["Menghitung modal per porsi dari resep", "Menahan harga yang untungnya di bawah batasmu", "Membuat laporan harian dan bulanan"] },
  { agen: "OPS", nama: "Stok", isi: "Memantau bahan dan menyiapkan belanja sebelum kehabisan.", kerja: ["Menghitung bahan cukup untuk berapa hari", "Membandingkan harga supplier", "Mengirim tugas cek stok ke staf"] },
  { agen: "CREATIVE", nama: "Promosi", isi: "Membuat bahan promosi dengan harga yang sudah dihitung.", kerja: ["Membuat poster siap unduh", "Menulis teks WhatsApp dan Instagram", "Menandai poster lama saat harganya berubah"] },
];

export const BEDA: { icon: LucideIcon; judul: string; isi: string }[] = [
  { icon: Store, judul: "Datanya di satu tempat", isi: "Resep, harga bahan, stok, supplier, dan penjualan. Agen membacanya sebelum menjawab." },
  { icon: Gauge, judul: "Angkanya dihitung", isi: "Modal, untung, dan kebutuhan bahan dihitung dari data yang kamu isi. Cara hitungnya bisa kamu buka di setiap jawaban." },
  { icon: ShieldCheck, judul: "Kamu yang menyetujui", isi: "Agen hanya menyiapkan belanja. Pesanan baru tercatat setelah kamu menekan Setujui." },
];

export const BANDING: [kerja: string, tanpa: string, dengan: string][] = [
  ["Menentukan harga promo", "Dikira-kira dari harga menu lain", "Dihitung dari modal, dan harga yang kurang untung ditahan"],
  ["Mengecek bahan", "Dihitung satu per satu di dapur", "Resep dibandingkan dengan stok, kekurangannya langsung terlihat"],
  ["Memilih supplier", "Membuka chat supplier satu per satu", "Harga, minimal beli, dan lama kirim berjajar"],
  ["Merekap penjualan", "Disalin dari nota setelah tutup", "Terhitung setiap transaksi disimpan"],
  ["Menilai hasil promo", "Mengandalkan ingatan", "Jumlah terjual, omzet, dan laba tersimpan untuk promo berikutnya"],
];

export type Fitur = { id: string; icon: LucideIcon; nama: string; judul: string; isi: string; poin: string[]; alt: string; lebar: number; tinggi: number };
export const FITUR: Fitur[] = [
  { id: "ringkasan", icon: Gauge, nama: "Ringkasan", judul: "Lihat laba dan apa yang perlu diputuskan", isi: "Setiap buka aplikasi, baca Brief HQ dulu. Isinya laba, perubahan penjualan, dan hal yang perlu kamu putuskan.", poin: ["Omzet dan laba dibandingkan dengan periode sebelumnya", "Menu yang paling laris dan yang paling untung", "Belanja yang menunggu keputusan langsung terlihat"], alt: "Halaman Ringkasan dengan Brief HQ dan belanja yang perlu diputuskan", lebar: 1440, tinggi: 1093 },
  { id: "chat", icon: MessageSquare, nama: "Chat HQ", judul: "Minta promo seperti mengirim pesan", isi: "Tulis menu, jumlah, dan harganya. HQ menghitung untungnya, mengecek bahan, lalu menyiapkan belanja dan poster dalam satu jawaban.", poin: ["HQ memberi pilihan harga lain kalau untungnya kurang", "Bisa bertanya soal omzet, stok, dan supplier", "Percakapan tersimpan dan bisa dicari"], alt: "Jawaban HQ untuk permintaan promo, lengkap dengan untung, bahan, belanja, dan poster", lebar: 1440, tinggi: 1008 },
  { id: "persetujuan", icon: ClipboardCheck, nama: "Persetujuan", judul: "Belanja jalan setelah kamu setuju", isi: "Agen menyiapkan daftar belanja beserta alasannya. Kamu bisa menyetujui, mengubah jumlah dan supplier, atau menolaknya.", poin: ["Perbandingan harga antar supplier", "Peringatan kalau melewati batas belanja", "Stok bertambah setelah barangnya diterima"], alt: "Rincian belanja Susu Oat dengan total, batas belanja, dan hasil cek", lebar: 1392, tinggi: 1234 },
  { id: "promo", icon: Megaphone, nama: "Promo", judul: "Harga, bahan, dan poster di satu halaman", isi: "Setiap promo menampilkan modal, untung per porsi, dan bahan yang dibutuhkan. Kalau ada belanja yang menunggu, kamu bisa meninjaunya dari sini.", poin: ["Poster PNG siap unduh", "Teks WhatsApp dan Instagram siap salin", "Target dibandingkan dengan yang benar-benar terjual"], alt: "Halaman Promo dengan kebutuhan bahan, modal per porsi, dan poster", lebar: 1440, tinggi: 875 },
  { id: "kasir", icon: ShoppingBasket, nama: "Kasir", judul: "Catat penjualan, sisanya terhitung sendiri", isi: "Pilih menu lalu simpan. Omzet, laba, dan stok bahan ikut berubah saat itu juga, tanpa menyalin nota.", poin: ["Sisa porsi terlihat di setiap menu", "Harga promo bisa dipilih saat mencatat pesanan", "Transaksi yang salah bisa dibatalkan Pemilik, stoknya kembali"], alt: "Halaman Kasir dengan daftar menu, sisa porsi, dan total bayar", lebar: 1440, tinggi: 727 },
  { id: "stok", icon: Package, nama: "Stok", judul: "Tahu bahan mana yang mau habis", isi: "Sisa bahan ditampilkan sebagai jumlah porsi dan berapa hari lagi cukup. Misalnya, 8 liter susu segar cukup untuk 53 Vanilla Latte, sekitar 5 hari lagi.", poin: ["Bahan yang habis atau menipis naik ke atas", "Barang datang bisa dicatat sebagian", "Buku stok mencatat bahan masuk, terpakai, dan dikoreksi"], alt: "Daftar sisa bahan dengan jumlah porsi dan sisa hari", lebar: 1440, tinggi: 890 },
  { id: "laporan", icon: FileText, nama: "Laporan", judul: "Laporan harian dan bulanan otomatis", isi: "Laporan harian dibuat sekitar jam 07.00 dan merangkum penjualan kemarin. Laporan bulanan dibuat setiap tanggal 1.", poin: ["Omzet, modal, laba, dan jumlah porsi", "Rincian per menu di setiap laporan", "Jadwalnya bisa dinyalakan atau dimatikan"], alt: "Laporan harian yang dibuka, dengan modal, untung, porsi, dan rincian per menu", lebar: 1440, tinggi: 1232 },
  { id: "tugas", icon: ClipboardList, nama: "Tugas", judul: "Minta staf mengecek stok", isi: "Kopilot mengirim tugas cek saat stok menipis, dan kamu juga bisa menulis tugas sendiri. Staf menghitung bahannya, lalu melaporkan hasilnya.", poin: ["Hasil hitung dibandingkan dengan catatan stok", "Kalau berbeda, stoknya bisa langsung kamu samakan", "Tugas yang selesai tetap tersimpan"], alt: "Daftar tugas staf yang menunggu dan yang sudah selesai", lebar: 1440, tinggi: 728 },
];

export const HP: { gambar: string; judul: string; isi: string; alt: string }[] = [
  { gambar: "hp-ringkasan", judul: "Baca kondisi kedai", isi: "Brief HQ dan keputusan yang menunggu tampil berurutan.", alt: "Ringkasan di layar HP" },
  { gambar: "hp-chat", judul: "Minta promo", isi: "Jawaban, belanja, dan poster muncul di percakapan yang sama.", alt: "Chat HQ di layar HP" },
  { gambar: "hp-persetujuan", judul: "Putuskan belanja", isi: "Alasan dan totalnya terbaca sebelum kamu menekan Setujui.", alt: "Persetujuan belanja di layar HP" },
  { gambar: "hp-laporan", judul: "Baca laporan", isi: "Omzet dan laba setiap hari, tinggal dibuka untuk melihat rincian menunya.", alt: "Daftar laporan di layar HP" },
  { gambar: "hp-kasir", judul: "Catat penjualan", isi: "Tombol menunya besar, dengan sisa porsi di setiap menu.", alt: "Kasir staf di layar HP" },
  { gambar: "hp-tugas", judul: "Kerjakan tugas", isi: "Staf melihat apa yang harus dicek dan melaporkan hasilnya.", alt: "Tugas staf di layar HP" },
];

export const AKSES: [apa: string, pemilik: boolean, staf: boolean][] = [
  ["Mencatat penjualan di Kasir", true, true], ["Melihat stok dan mencatat barang datang", true, true], ["Mengerjakan tugas harian", true, true],
  ["Melihat omzet, modal, dan laba", true, false], ["Melihat harga supplier dan total belanja", true, false], ["Menyetujui belanja dan mengubah batas", true, false], ["Membatalkan transaksi", true, false],
];

export const KENDALI: { icon: LucideIcon; judul: string; isi: string }[] = [
  { icon: Gauge, judul: "Batas untung", isi: "Tentukan untung minimal, misalnya 35%. Harga promo di bawah batas itu ditahan dan kamu diberi pilihan lain." },
  { icon: Wallet, judul: "Batas belanja", isi: "Tentukan belanja maksimal per promo. Kalau lewat, belanjanya tertahan sampai jumlah atau suppliernya diubah." },
  { icon: ClipboardCheck, judul: "Keputusan berbatas waktu", isi: "Belanja yang disiapkan berlaku 24 jam. Kalau stok atau harga berubah, hitungannya harus diperbarui dulu." },
  { icon: ScrollText, judul: "Semua tercatat", isi: "Riwayat menyimpan siapa yang menyetujui, menolak, mengoreksi stok, atau membatalkan transaksi." },
];

export const DETAIL: { icon: LucideIcon; judul: string; isi: string }[] = [
  { icon: Package, judul: "Pemantau stok", isi: "Stok dicek setiap kali jumlahnya berubah." },
  { icon: BellRing, judul: "Kabar", isi: "Stok habis, laporan, dan hasil kerja staf di satu tempat." },
  { icon: CalendarRange, judul: "Rentang tanggal", isi: "Lihat hari ini, 7 hari, 30 hari, atau tanggal pilihanmu." },
  { icon: Download, judul: "Ekspor", isi: "Unduh ringkasan untuk dibuka di Excel." },
  { icon: Search, judul: "Cari percakapan", isi: "Temukan lagi jawaban HQ yang lama." },
  { icon: History, judul: "Hasil promo lama", isi: "Tersimpan bersama saran untuk promo berikutnya." },
  { icon: Moon, judul: "Tema gelap", isi: "Untuk kedai yang buka sampai malam." },
  { icon: PackageCheck, judul: "Barang datang", isi: "Catat yang sudah diterima, walaupun baru sebagian." },
];

export const MULAI: { icon: LucideIcon; judul: string; isi: string }[] = [
  { icon: Sprout, judul: "Isi bahan", isi: "Harga beli dan stok sekarang." },
  { icon: Tags, judul: "Susun menu", isi: "Resep dan harga jual. Modalnya langsung terhitung." },
  { icon: Truck, judul: "Tambah supplier", isi: "Harga per kemasan, minimal beli, dan lama kirim." },
  { icon: ShoppingBasket, judul: "Catat penjualan pertama", isi: "Omzet dan stok langsung diperbarui." },
  { icon: MessageSquare, judul: "Minta promo ke HQ", isi: "Sebut menu, jumlah, dan harganya." },
];

export const TANYA: [string, string][] = [
  ["Apakah AI bisa belanja tanpa izinku?", "Tidak. Agen hanya menyiapkan daftar belanja. Pesanan baru tercatat setelah Pemilik menekan Setujui, dan stok baru bertambah setelah barangnya diterima."],
  ["Apakah staf bisa melihat laba?", "Tidak. Akun Staf hanya membuka Kasir, Stok, Tugas, dan Asisten. Modal, laba, harga supplier, dan total belanja hanya untuk Pemilik."],
  ["Dari mana angka untungnya?", "Dari resep dan harga bahan yang kamu isi. Modal per porsi dijumlahkan dari setiap bahan, lalu dibandingkan dengan harga jual. Kalau ada harga bahan yang kosong, Kopilot memberi tahu dan tidak menebaknya."],
  ["Bisa memprakirakan penjualan?", "Bisa, lewat Chat HQ. Prakiraannya dihitung dari penjualanmu sebelumnya, jadi bisa meleset. Datanya minimal 7 hari penjualan."],
  ["Apakah teks WhatsApp terkirim sendiri?", "Tidak. Kopilot menulis teks promosinya, lalu kamu yang menyalin dan mengirimnya."],
  ["Perlu memasang aplikasi?", "Tidak. Kopilot dibuka dari browser di HP, tablet, atau laptop."],
  ["Bisa dicoba tanpa mendaftar?", "Bisa. Dashboard di bagian atas halaman ini bisa langsung kamu pakai. Isinya kedai contoh yang hanya ada di browsermu dan kembali ke awal saat halaman dimuat ulang."],
];
