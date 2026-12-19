'use client';
/**
 * AuthService — Terhubung ke API Route Handlers (/api/auth) dengan fallback database SQLite.
 */
import { AUTH_NOTE, LOGIN_MAX_ATTEMPTS, OTP_DEMO } from '@/lib/data';
import { useDb, db, dbPatch } from '@/lib/store/db';
import { useSession } from '@/lib/store/session';
import { useSortir } from '@/lib/store/sortir';
import { maskEmail } from '@/lib/format';
import { delay } from './util';
import type { Account } from '@/types/user';

let lastLogoutAt = 0;

const findByEmail = (email: string) => db().accounts.find((a) => a.email.toLowerCase() === email.trim().toLowerCase());

export const LOCKED_MSG = 'Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit, atau atur ulang kata sandi.';
export const OTP_TOO_MANY = 'Terlalu banyak percobaan. Kirim ulang kode untuk mencoba lagi.';
export const MAX_ATTEMPTS = LOGIN_MAX_ATTEMPTS;
export const NETWORK_MSG = 'Tidak bisa terhubung ke server. Periksa koneksi internetmu lalu coba lagi.';
export const SERVER_MSG = 'Server sedang bermasalah. Coba lagi sebentar lagi.';

/** Galat akun dengan pesan yang aman ditampilkan ke pengguna. */
export class AuthError extends Error {}

export const EMAIL_TAKEN_MSG = 'Email ini sudah terdaftar. Masuk, atau atur ulang kata sandi jika lupa.';
/** Kode OTP simulasi yang ditampilkan sebagai petunjuk di formulir verifikasi (seperti prototipe). */
export const OTP_HINT_CODE = OTP_DEMO;
export { maskEmail };

export type LoginResult = { ok: true; account: Account } | { ok: false; error: string; attempts: number; locked?: boolean };

/** Sinkronkan profil pembeli dengan akun yang masuk. */
function syncProfile(acc: Account) {
  dbPatch((s) => ({ profile: { ...s.profile, name: acc.name, email: acc.email, phone: acc.phone || '' } }));
}

export const authService = {
  /** attempts = jumlah gagal sebelumnya di formulir ini. Akun hanya diperiksa di server. */
  async login(email: string, pass: string, attempts: number): Promise<LoginResult> {
    if (attempts >= MAX_ATTEMPTS) return { ok: false, error: LOCKED_MSG, attempts, locked: true };

    let res: Response;
    let data: { ok?: boolean; account?: Account; error?: string } = {};
    try {
      res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: pass }),
      });
      data = await res.json().catch(() => ({}));
    } catch {
      // Gangguan jaringan bukan kata sandi salah: jangan dihitung sebagai percobaan.
      return { ok: false, attempts, error: NETWORK_MSG };
    }

    if (res.ok && data.ok && data.account) {
      const acc = data.account;
      useSession.getState().setUser(acc.id, acc.role);
      dbPatch((s) => ({
        accounts: s.accounts.some((a) => a.id === acc.id) ? s.accounts.map((a) => (a.id === acc.id ? acc : a)) : [...s.accounts, acc],
      }));
      syncProfile(acc);
      return { ok: true, account: acc };
    }

    // Hanya 401 (email/kata sandi salah) yang dihitung sebagai percobaan gagal.
    if (res.status === 401) {
      const n = attempts + 1;
      return { ok: false, attempts: n, locked: n >= MAX_ATTEMPTS, error: n >= MAX_ATTEMPTS ? LOCKED_MSG : 'Email atau kata sandi salah. Sisa percobaan: ' + (MAX_ATTEMPTS - n) + '.' };
    }
    if (res.status >= 500) return { ok: false, attempts, error: SERVER_MSG };
    // 403 (diblokir), 429 (terlalu sering), 400 (format) → pesan dari server apa adanya.
    return { ok: false, attempts, error: data.error || SERVER_MSG };
  },

  logout() {
    lastLogoutAt = Date.now();
    useSession.getState().setUser(null);
    fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  },

  /** true sesaat setelah keluar — halaman berakun lalu ke beranda, bukan ke Masuk. */
  justLoggedOut() {
    return Date.now() - lastLogoutAt < 3000;
  },

  isEmailTaken(email: string) {
    return !!findByEmail(email);
  },

  /** Kirim OTP pendaftaran (simulasi). Validasi formulir dilakukan dengan registerSchema. */
  async register(dto: { name: string; email: string; phone: string; pass: string }): Promise<{ ok: true } | { ok: false; field: 'email'; error: string }> {
    if (findByEmail(dto.email)) return { ok: false, field: 'email', error: EMAIL_TAKEN_MSG };
    await delay(900);
    return { ok: true };
  },

  /** Cek OTP. tries = jumlah salah sebelumnya. */
  checkOtp(code: string, tries: number, emailMustExist?: string): { ok: true } | { ok: false; error: string; tries: number } {
    const c = String(code).replace(/\D/g, '');
    if (tries >= 5) return { ok: false, error: OTP_TOO_MANY, tries };
    if (c.length !== 6) return { ok: false, error: 'Kode terdiri dari 6 angka.', tries };
    const exists = emailMustExist === undefined || !!findByEmail(emailMustExist);
    if (c !== OTP_DEMO || !exists) {
      const n = tries + 1;
      return { ok: false, tries: n, error: n >= 5 ? OTP_TOO_MANY : 'Kode salah atau sudah kedaluwarsa. Sisa percobaan: ' + (5 - n) + '.' };
    }
    return { ok: true };
  },

  /** Setelah OTP benar: buat akun di database dan langsung masuk. Gagal → error dengan pesan untuk pengguna. */
  async verifySignupOtp(dto: { name: string; email: string; phone: string; pass: string }): Promise<Account> {
    let res: Response;
    let data: { ok?: boolean; account?: Account; error?: string } = {};
    try {
      res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: dto.name, email: dto.email, phone: dto.phone, password: dto.pass }),
      });
      data = await res.json().catch(() => ({}));
    } catch {
      throw new AuthError(NETWORK_MSG);
    }
    if (!res.ok || !data.ok || !data.account) {
      throw new AuthError(res.status === 409 ? EMAIL_TAKEN_MSG : res.status >= 500 ? SERVER_MSG : data.error || SERVER_MSG);
    }
    const acc = data.account;
    dbPatch((s) => ({ accounts: [...s.accounts.filter((a) => a.id !== acc.id), acc] }));
    useSession.getState().setUser(acc.id, acc.role);
    syncProfile(acc);
    return acc;
  },

  /** Selalu berhasil — pesan netral, tidak membocorkan apakah email terdaftar. */
  async requestReset(_email: string): Promise<void> {
    await delay(900);
  },

  /** Simpan kata sandi baru di server (server memverifikasi kode OTP lagi). Tidak ada penyimpanan lokal. */
  async resetPassword(email: string, code: string, pass: string): Promise<{ ok: true } | { ok: false; error: string }> {
    let res: Response;
    let data: { ok?: boolean; error?: string } = {};
    try {
      res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code: String(code).replace(/\D/g, ''), newPassword: pass }),
      });
      data = await res.json().catch(() => ({}));
    } catch {
      return { ok: false, error: NETWORK_MSG };
    }
    if (res.ok) {
      if (useSession.getState().userId && findByEmail(email)?.id === useSession.getState().userId) useSession.getState().setUser(null);
      return { ok: true };
    }
    if (res.status >= 500) return { ok: false, error: SERVER_MSG };
    return { ok: false, error: data.error || 'Kata sandi belum bisa diatur ulang. Coba lagi.' };
  },

  /** Catatan alasan dialihkan ke halaman Masuk, berdasarkan rute tujuan. */
  loginNote(next: string | null): string {
    if (!next) return '';
    const map: [RegExp, string][] = [
      [/^\/checkout/, 'checkout'], [/^\/pesanan/, 'orders'], [/^\/profil/, 'profile'], [/^\/wishlist/, 'wishlist'],
      [/^\/jual/, 'sell'], [/^\/dashboard/, 'dash'], [/^\/buka-toko/, 'openShop'], [/^\/pembayaran/, 'payment'], [/^\/admin/, 'admin'],
    ];
    const hit = map.find(([re]) => re.test(next));
    return hit ? AUTH_NOTE[hit[1]] : 'Masuk dulu untuk melanjutkan.';
  },
};

/** Akun yang sedang masuk (reaktif), atau null untuk tamu. */
export function useCurrentUser(): Account | null {
  const uid = useSession((s) => s.userId);
  const accounts = useDb((s) => s.accounts);
  return uid ? accounts.find((a) => a.id === uid) || null : null;
}

export const currentUser = (): Account | null => {
  const uid = useSession.getState().userId;
  return uid ? db().accounts.find((a) => a.id === uid) || null : null;
};

/** Hapus jejak lokal lain saat keluar (tidak menghapus data contoh). */
export function clearLocalOnLogout() {
  useSortir.getState().resetFlow();
}
