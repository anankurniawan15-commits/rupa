import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export async function GET(req: NextRequest) {
  try {
    const cookieUid = req.cookies.get('rupa_uid')?.value;
    const urlUid = req.nextUrl.searchParams.get('userId');
    const uid = cookieUid || urlUid;

    if (!uid) {
      return NextResponse.json({ ok: false, user: null }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { id: uid },
      include: {
        shop: true,
        buyerProfile: {
          include: {
            addresses: true,
            savedAnalyses: true,
          },
        },
      },
    });

    if (!user) {
      return NextResponse.json({ ok: false, user: null }, { status: 404 });
    }

    const account = {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      joined: user.joined,
      shop: user.shop
        ? {
            name: user.shop.name,
            city: user.shop.city,
            desc: user.shop.desc,
            bank: user.shop.bank,
            acct: user.shop.acct,
            holder: user.shop.holder,
            status: user.shop.status,
            note: user.shop.note,
          }
        : null,
    };

    return NextResponse.json({ ok: true, account, profile: user.buyerProfile });
  } catch (error) {
    console.error('Auth me error:', error);
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500 });
  }
}
