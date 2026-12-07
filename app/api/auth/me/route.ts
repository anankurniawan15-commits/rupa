import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { accountSelect, toAccount } from '@/lib/server/account';
import { handleError } from '@/lib/server/http';
import { getSession } from '@/lib/server/session';

/** Akun pemilik sesi. Hanya dari cookie sesi bertanda tangan; parameter query diabaikan. */
export async function GET(req: NextRequest) {
  try {
    const session = await getSession(req);
    if (!session) return NextResponse.json({ ok: false, user: null }, { status: 401 });

    const user = await prisma.user.findUnique({
      where: { id: session.uid },
      select: {
        ...accountSelect,
        buyerProfile: {
          select: {
            city: true, bio: true, notifOrder: true, notifChat: true, notifSortir: true, notifPromo: true, delPhoto: true, personal: true,
            addresses: { select: { id: true, label: true, text: true, main: true } },
            savedAnalyses: { select: { id: true, title: true, date: true, scen: true } },
          },
        },
      },
    });
    if (!user) return NextResponse.json({ ok: false, user: null }, { status: 401 });

    const { buyerProfile, ...row } = user;
    return NextResponse.json({ ok: true, account: toAccount(row, true), profile: buyerProfile });
  } catch (error) {
    return handleError('auth/me', error);
  }
}
