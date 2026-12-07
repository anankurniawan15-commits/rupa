import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export async function POST(req: NextRequest) {
  try {
    const { userId, label, text } = await req.json();
    const uid = userId || req.cookies.get('rupa_uid')?.value;

    if (!uid || !label || !text) {
      return NextResponse.json({ ok: false, error: 'Data alamat tidak lengkap' }, { status: 400 });
    }

    let bp = await prisma.buyerProfile.findUnique({ where: { userId: uid } });
    if (!bp) {
      bp = await prisma.buyerProfile.create({ data: { userId: uid } });
    }

    const address = await prisma.address.create({
      data: {
        id: 'a' + Date.now(),
        buyerProfileId: bp.id,
        label: label.trim(),
        text: text.trim(),
        main: false,
      },
    });

    return NextResponse.json({ ok: true, address });
  } catch (error) {
    console.error('Add address error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal menambah alamat' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { addressId, userId } = await req.json();
    const uid = userId || req.cookies.get('rupa_uid')?.value;

    const bp = await prisma.buyerProfile.findUnique({ where: { userId: uid } });
    if (!bp) {
      return NextResponse.json({ ok: false, error: 'Profil tidak ditemukan' }, { status: 404 });
    }

    await prisma.$transaction([
      prisma.address.updateMany({
        where: { buyerProfileId: bp.id },
        data: { main: false },
      }),
      prisma.address.update({
        where: { id: addressId },
        data: { main: true },
      }),
    ]);

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Set main address error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengatur alamat utama' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const addressId = req.nextUrl.searchParams.get('id');
    if (!addressId) {
      return NextResponse.json({ ok: false, error: 'ID alamat diperlukan' }, { status: 400 });
    }

    await prisma.address.delete({
      where: { id: addressId },
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Delete address error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal menghapus alamat' }, { status: 500 });
  }
}
