// Alamat halaman di luar dashboard dan tujuan setelah masuk.
import type { Role } from "./mesin/workspace-model";

export const ALAMAT = { masuk: "/mockup-v2/masuk", daftar: "/mockup-v2/daftar", lupa: "/mockup-v2/lupa-password", sandi: "/mockup-v2/password-baru", undangan: "/mockup-v2/undangan", pemilik: "/mockup-v2/ringkasan", staf: "/mockup-v2/kasir" };
export const beranda = (role: Role) => (role === "OWNER" ? ALAMAT.pemilik : ALAMAT.staf);
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
