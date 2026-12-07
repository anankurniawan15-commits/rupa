import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export async function GET() {
  try {
    const users = await prisma.user.findMany({
      include: {
        shop: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const accounts = users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      role: u.role,
      status: u.status,
      joined: u.joined,
      shop: u.shop
        ? {
            name: u.shop.name,
            city: u.shop.city,
            desc: u.shop.desc,
            bank: u.shop.bank,
            acct: u.shop.acct,
            holder: u.shop.holder,
            status: u.shop.status,
            note: u.shop.note,
          }
        : null,
    }));

    return NextResponse.json({ ok: true, accounts });
  } catch (error) {
    console.error('Get users error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil data pengguna' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { userId, status } = await req.json();

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      return NextResponse.json({ ok: false, error: 'Pengguna tidak ditemukan' }, { status: 404 });
    }

    if (user.role === 'admin' && status === 'diblokir') {
      return NextResponse.json({ ok: false, error: 'Admin tidak dapat diblokir' }, { status: 400 });
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: { status },
    });

    return NextResponse.json({ ok: true, user: updated });
  } catch (error) {
    console.error('Update user status error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal memperbarui status pengguna' }, { status: 500 });
  }
}
