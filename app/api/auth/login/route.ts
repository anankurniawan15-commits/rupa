import { NextResponse, type NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { accountSelect, toAccount } from '@/lib/server/account';
import { getDummyHash, serverLoginSchema } from '@/lib/server/auth';
import { clientIp, fail, handleError, parseBody, rateLimit, resetRateLimit } from '@/lib/server/http';
import { setSessionCookie } from '@/lib/server/session';

const WRONG = 'Email atau kata sandi salah.';

export async function POST(req: NextRequest) {
  try {
    const ip = clientIp(req);
    const ipLimited = rateLimit('loginIp', ip);
    if (ipLimited) return ipLimited;

    const body = await parseBody(req, serverLoginSchema);
    if (body instanceof NextResponse) return body;

    const limited = rateLimit('login', `${ip}|${body.email}`);
    if (limited) return limited;

    const user = await prisma.user.findUnique({
      where: { email: body.email },
      select: { ...accountSelect, password: true },
    });

    // Selalu jalankan bcrypt (hash pengganti bila email tak dikenal) supaya waktu respons setara.
    const match = await bcrypt.compare(body.password, user?.password ?? (await getDummyHash()));
    if (!user || !match) return fail(401, WRONG);

    if (user.status === 'diblokir') {
      return fail(403, 'Akun ini dinonaktifkan karena melanggar aturan marketplace. Hubungi tim bantuan Rupa.');
    }

    // Hanya percobaan gagal yang dihitung: login yang berhasil membersihkan hitungan email ini.
    resetRateLimit('login', `${ip}|${body.email}`);

    const { password: _password, ...row } = user;
    const res = NextResponse.json({ ok: true, account: toAccount(row, true) });
    setSessionCookie(res, user);
    return res;
  } catch (error) {
    return handleError('auth/login', error);
  }
}
