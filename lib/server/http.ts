import 'server-only';
/** Helper respons & validasi untuk route handler. Pesan galat ke klien selalu generik/berbahasa Indonesia. */
import { NextResponse, type NextRequest } from 'next/server';
import { unstable_rethrow } from 'next/navigation';
import type { z } from 'zod';
import { createRateLimiter } from '@/lib/rate-limit';

/** Galat yang aman ditampilkan ke klien (pesan sudah disiapkan). Dilempar dari dalam transaksi. */
export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export const fail = (status: number, error: string, extra?: Record<string, unknown>) =>
  NextResponse.json({ ok: false, error, ...extra }, { status });

/**
 * Tangani galat tak terduga: log di server dengan tag pendek, kirim pesan generik.
 * ApiError diteruskan apa adanya (pesannya memang untuk klien).
 */
export function handleError(tag: string, err: unknown, fallback = 'Terjadi kesalahan pada server.'): NextResponse {
  // Sinyal internal Next.js (mis. bail-out prerender karena cookies) harus dilempar ulang, bukan dicatat sebagai galat.
  unstable_rethrow(err);
  if (err instanceof ApiError) return fail(err.status, err.message);
  console.error(`[api:${tag}]`, err);
  return fail(500, fallback);
}

/** Baca body JSON + validasi zod. Hasil: data tervalidasi, atau respons 400 siap kirim. */
export async function parseBody<S extends z.ZodType>(req: NextRequest, schema: S): Promise<z.infer<S> | NextResponse> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail(400, 'Format permintaan tidak valid.');
  }
  return parseValue(raw, schema);
}

export function parseValue<S extends z.ZodType>(raw: unknown, schema: S): z.infer<S> | NextResponse {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  // Pesan bawaan zod (bahasa Inggris) untuk field hilang / salah tipe diganti pesan generik.
  const msgOf = (i: z.core.$ZodIssue) =>
    i.code === 'unrecognized_keys'
      ? `Field berikut tidak boleh diubah: ${i.keys.join(', ')}.`
      : i.code === 'invalid_type' && i.message.startsWith('Invalid input')
        ? 'Data permintaan tidak lengkap atau tidak valid.'
        : i.message;
  for (const i of r.error.issues) {
    const k = String(i.path[0] ?? '_');
    if (!fields[k]) fields[k] = msgOf(i);
  }
  const first = r.error.issues[0] ? msgOf(r.error.issues[0]) : 'Data tidak valid.';
  return fail(400, first, { fields });
}

/** IP klien untuk rate limit (header proxy; fallback "local"). */
export function clientIp(req: NextRequest): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return req.headers.get('x-real-ip')?.trim() || 'local';
}

const TOO_MANY = 'Terlalu banyak percobaan. Coba lagi dalam beberapa menit.';

/** Limiter bersama untuk endpoint auth (in-memory; lihat catatan di lib/rate-limit.ts). */
const limiters = {
  login: createRateLimiter(10, 15 * 60 * 1000),
  loginIp: createRateLimiter(50, 15 * 60 * 1000),
  register: createRateLimiter(5, 60 * 60 * 1000),
  reset: createRateLimiter(5, 15 * 60 * 1000),
  resetIp: createRateLimiter(20, 15 * 60 * 1000),
};
export type LimiterName = keyof typeof limiters;

/** Lupakan hitungan sebuah kunci, mis. setelah login berhasil. */
export function resetRateLimit(name: LimiterName, key: string): void {
  limiters[name].reset(key);
}

/** null bila boleh lanjut; respons 429 bila melewati batas. */
export function rateLimit(name: LimiterName, key: string): NextResponse | null {
  const r = limiters[name](key, Date.now());
  if (r.ok) return null;
  const res = fail(429, TOO_MANY);
  res.headers.set('Retry-After', String(r.retryAfterSec));
  return res;
}
