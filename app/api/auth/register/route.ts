import { NextResponse, type NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { accountSelect, toAccount } from '@/lib/server/account';
import { BCRYPT_ROUNDS, serverRegisterSchema } from '@/lib/server/auth';
import { clientIp, fail, handleError, parseBody, rateLimit } from '@/lib/server/http';
import { setSessionCookie } from '@/lib/server/session';

const EMAIL_TAKEN = 'Email ini sudah terdaftar. Masuk, atau atur ulang kata sandi jika lupa.';

export async function POST(req: NextRequest) {
  try {
    const limited = rateLimit('register', clientIp(req));
    if (limited) return limited;

    const body = await parseBody(req, serverRegisterSchema);
    if (body instanceof NextResponse) return body;

    const existing = await prisma.user.findUnique({ where: { email: body.email }, select: { id: true } });
    if (existing) return fail(409, EMAIL_TAKEN);

    const user = await prisma.user.create({
      data: {
        name: body.name,
        email: body.email,
        phone: body.phone,
        password: await bcrypt.hash(body.password, BCRYPT_ROUNDS),
        role: 'user',
        status: 'aktif',
        joined: 'Oktober 2026',
        buyerProfile: { create: { city: 'Bandung' } },
      },
      select: accountSelect,
    });

    const res = NextResponse.json({ ok: true, account: toAccount(user, true) });
    setSessionCookie(res, user);
    return res;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return fail(409, EMAIL_TAKEN);
    return handleError('auth/register', error);
  }
}
