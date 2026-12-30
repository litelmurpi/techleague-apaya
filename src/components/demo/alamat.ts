// Alamat halaman di luar dashboard dan tujuan setelah masuk.
import type { Role } from "./mesin/workspace-model";

export const ALAMAT = { masuk: "/demo/masuk", daftar: "/demo/daftar", lupa: "/demo/lupa-password", sandi: "/demo/password-baru", undangan: "/demo/undangan", pemilik: "/demo/ringkasan", staf: "/demo/kasir" };
export const beranda = (role: Role) => (role === "OWNER" ? ALAMAT.pemilik : ALAMAT.staf);
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
