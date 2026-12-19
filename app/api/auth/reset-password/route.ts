import { NextResponse, type NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { timingSafeEqual } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { OTP_DEMO } from '@/lib/data';
import { BCRYPT_ROUNDS, serverResetSchema } from '@/lib/server/auth';
import { clientIp, fail, handleError, parseBody, rateLimit } from '@/lib/server/http';

const NEUTRAL = 'Jika email terdaftar, kata sandi sudah diatur ulang. Silakan masuk dengan kata sandi baru.';
const WRONG_CODE = 'Kode salah atau sudah kedaluwarsa.';

/**
 * TODO(OTP nyata): simpan kode acak + kedaluwarsa per email (tabel / KV) saat requestReset,
 * kirim lewat email, lalu bandingkan di sini dan hapus setelah dipakai. Sekarang memakai kode demo.
 */
function codeMatches(code: string): boolean {
  const a = Buffer.from(code);
  const b = Buffer.from(String(OTP_DEMO));
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  try {
    const ip = clientIp(req);
    const ipLimited = rateLimit('resetIp', ip);
    if (ipLimited) return ipLimited;

    const body = await parseBody(req, serverResetSchema);
    if (body instanceof NextResponse) return body;

    const limited = rateLimit('reset', `${ip}|${body.email}`);
    if (limited) return limited;

    // Kode salah ditolak sama persis apa pun emailnya → tidak membocorkan keberadaan akun.
    if (!codeMatches(body.code)) return fail(400, WRONG_CODE);

    const hash = await bcrypt.hash(body.newPassword, BCRYPT_ROUNDS);
    await prisma.user.updateMany({ where: { email: body.email }, data: { password: hash } });

    return NextResponse.json({ ok: true, message: NEUTRAL });
  } catch (error) {
    return handleError('auth/reset-password', error);
  }
}
