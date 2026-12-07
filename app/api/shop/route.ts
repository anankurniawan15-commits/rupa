import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { SellerProfile } from '@/types/user';

export async function GET(req: NextRequest) {
  try {
    const uid = req.nextUrl.searchParams.get('userId') || req.cookies.get('rupa_uid')?.value;
    if (!uid) {
      return NextResponse.json({ ok: false, error: 'User ID diperlukan' }, { status: 400 });
    }

    const shop = await prisma.sellerProfile.findUnique({
      where: { userId: uid },
    });

    return NextResponse.json({ ok: true, shop });
  } catch (error) {
    console.error('Get shop error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil data toko' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { userId, name, city, desc, bank, acct, holder } = await req.json();

    if (!userId || !name || !bank || !acct || !holder) {
      return NextResponse.json({ ok: false, error: 'Formulir buka toko belum lengkap' }, { status: 400 });
    }

    const existingShop = await prisma.sellerProfile.findFirst({
      where: {
        name: {
          equals: name.trim(),
        },
      },
    });

    if (existingShop) {
      return NextResponse.json({ ok: false, error: 'Nama toko ini sudah dipakai. Coba variasi lain.' }, { status: 409 });
    }

    const shop = await prisma.sellerProfile.create({
      data: {
        userId,
        name: name.trim(),
        city: city || 'Bandung',
        desc: desc?.trim() || '',
        bank,
        acct: acct.replace(/[\s-]/g, ''),
        holder: holder.trim(),
        status: 'pending',
        note: '',
        rating: 0,
        nrev: 0,
        resp: '± 1 jam',
        accepts: '',
      },
    });

    const resShop: SellerProfile = {
      name: shop.name,
      city: shop.city,
      desc: shop.desc,
      bank: shop.bank,
      acct: shop.acct,
      holder: shop.holder,
      status: shop.status as any,
      note: shop.note,
    };

    return NextResponse.json({ ok: true, shop: resShop });
  } catch (error) {
    console.error('Open shop error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal membuka toko' }, { status: 500 });
  }
}
