import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export async function GET() {
  try {
    const shops = await prisma.sellerProfile.findMany({
      include: {
        user: true,
      },
    });

    return NextResponse.json({ ok: true, shops });
  } catch (error) {
    console.error('Get shops error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil data verifikasi toko' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { userId, approved, reason } = await req.json();

    const shop = await prisma.sellerProfile.findUnique({
      where: { userId },
    });

    if (!shop) {
      return NextResponse.json({ ok: false, error: 'Toko tidak ditemukan' }, { status: 404 });
    }

    const updated = await prisma.sellerProfile.update({
      where: { userId },
      data: {
        status: approved ? 'verified' : 'rejected',
        note: approved ? '' : (reason || '').trim(),
      },
    });

    return NextResponse.json({ ok: true, shop: updated });
  } catch (error) {
    console.error('Verify shop error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal memverifikasi toko' }, { status: 500 });
  }
}
