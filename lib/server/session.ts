import 'server-only';
/**
 * Sesi server: token bertanda tangan HMAC-SHA256 `uid.role.exp.sig` di cookie httpOnly `rupa_session`.
 *
 * Cookie `rupa_uid` / `rupa_role` (ditulis lib/store/session.ts di klien) TIDAK tepercaya — hanya
 * dipakai proxy.ts untuk gating halaman. Route handler API wajib memakai helper di file ini.
 *
 * TODO(produksi): ganti dengan Supabase Auth / sesi bertabel agar token bisa dicabut
 * (mis. setelah reset kata sandi). Untuk sekarang pencabutan dilakukan lewat cek DB di getSession
 * (akun dihapus atau diblokir → sesi ditolak).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';

export const SESSION_COOKIE_NAME = 'rupa_session';
const MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 hari
const DEV_SECRET = 'rupa-dev-only-secret-ganti-di-produksi-0123456789';

export type SessionRole = 'user' | 'admin';
export interface Session {
  uid: string;
  role: SessionRole;
}

let warnedDevSecret = false;

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (s && s.length > 0) return s;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET belum diatur. Set environment variable JWT_SECRET (acak, minimal 32 karakter) sebelum menjalankan server produksi.');
  }
  if (!warnedDevSecret) {
    warnedDevSecret = true;
    console.warn('[session] JWT_SECRET belum diatur — memakai secret pengembangan tetap. JANGAN dipakai di produksi.');
  }
  return DEV_SECRET;
}

const sign = (payload: string) => createHmac('sha256', secret()).update(payload).digest('base64url');

export function createSessionToken(uid: string, role: SessionRole, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + MAX_AGE_SEC;
  const payload = `${encodeURIComponent(uid)}.${role}.${exp}`;
  return `${payload}.${sign(payload)}`;
}

/** Verifikasi tanda tangan + masa berlaku saja (tanpa DB). */
export function verifySessionToken(token: string | undefined | null, nowMs = Date.now()): Session | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [uidEnc, role, expStr, sig] = parts;
  if (role !== 'user' && role !== 'admin') return null;
  if (!/^\d{1,12}$/.test(expStr)) return null;
  const expected = Buffer.from(sign(`${uidEnc}.${role}.${expStr}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (Number(expStr) * 1000 <= nowMs) return null;
  let uid: string;
  try {
    uid = decodeURIComponent(uidEnc);
  } catch {
    return null;
  }
  if (!uid) return null;
  return { uid, role };
}

/**
 * Sesi aktif atau null. Selalu mengecek ulang DB: akun harus ada dan tidak diblokir;
 * peran diambil dari DB (bukan dari token).
 */
export async function getSession(req: NextRequest): Promise<Session | null> {
  const t = verifySessionToken(req.cookies.get(SESSION_COOKIE_NAME)?.value);
  if (!t) return null;
  const user = await prisma.user.findUnique({ where: { id: t.uid }, select: { id: true, role: true, status: true } });
  if (!user || user.status === 'diblokir') return null;
  return { uid: user.id, role: user.role === 'admin' ? 'admin' : 'user' };
}

const unauthorized = () => NextResponse.json({ ok: false, error: 'Masuk dulu untuk melanjutkan.' }, { status: 401 });
const forbidden = () => NextResponse.json({ ok: false, error: 'Kamu tidak punya akses ke halaman ini.' }, { status: 403 });

/** Sesi, atau respons 401 siap kirim. Pakai: `if (s instanceof NextResponse) return s;` */
export async function requireUser(req: NextRequest): Promise<Session | NextResponse> {
  const s = await getSession(req);
  return s ?? unauthorized();
}

/** Sesi admin, atau respons 401/403 siap kirim. */
export async function requireAdmin(req: NextRequest): Promise<Session | NextResponse> {
  const s = await getSession(req);
  if (!s) return unauthorized();
  if (s.role !== 'admin') return forbidden();
  return s;
}

export function setSessionCookie(res: NextResponse, user: { id: string; role: string }): void {
  const role: SessionRole = user.role === 'admin' ? 'admin' : 'user';
  res.cookies.set(SESSION_COOKIE_NAME, createSessionToken(user.id, role), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: MAX_AGE_SEC,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });
}
