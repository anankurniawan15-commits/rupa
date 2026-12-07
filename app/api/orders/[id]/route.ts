import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { OrderStatus } from '@/types/order';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            product: true,
          },
        },
        payment: true,
      },
    });

    if (!order) {
      return NextResponse.json({ ok: false, error: 'Pesanan tidak ditemukan' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, order });
  } catch (error) {
    console.error('Get order detail error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil detail pesanan' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await req.json();
    const { action, status, resi, note, stars, text, reply, reviewIndex } = body;

    const existing = await prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!existing) {
      // Check if it's a seller order
      const sellerOrder = await prisma.sellerOrder.findUnique({
        where: { id },
      });

      if (sellerOrder) {
        if (action === 'pack' || status === 'dikemas') {
          const updated = await prisma.sellerOrder.update({
            where: { id },
            data: { status: 'dikemas' },
          });
          return NextResponse.json({ ok: true, sellerOrder: updated });
        }
        if (action === 'ship' || status === 'dikirim') {
          const updated = await prisma.sellerOrder.update({
            where: { id },
            data: { status: 'dikirim', resi: (resi || '').trim().toUpperCase() },
          });
          return NextResponse.json({ ok: true, sellerOrder: updated });
        }
      }

      return NextResponse.json({ ok: false, error: 'Pesanan tidak ditemukan' }, { status: 404 });
    }

    // Buyer actions
    if (action === 'cancel' || status === 'dibatalkan') {
      // Restore product stock
      for (const item of existing.items) {
        await prisma.product.update({
          where: { id: item.productId },
          data: {
            stock: { increment: item.qty },
            sold: { decrement: item.qty },
          },
        });
      }

      const updated = await prisma.order.update({
        where: { id },
        data: {
          status: 'dibatalkan',
          note: note || 'Dibatalkan olehmu sebelum paket dikirim. Dana dikembalikan (simulasi).',
        },
      });

      return NextResponse.json({ ok: true, order: updated });
    }

    if (action === 'confirm' || status === 'selesai') {
      const updated = await prisma.order.update({
        where: { id },
        data: { status: 'selesai' },
      });
      return NextResponse.json({ ok: true, order: updated });
    }

    if (action === 'review') {
      await prisma.order.update({
        where: { id },
        data: { reviewed: true },
      });

      if (stars && existing.items.length > 0) {
        const firstItem = existing.items[0];
        const buyer = await prisma.user.findUnique({ where: { id: existing.buyerId } });
        await prisma.review.create({
          data: {
            productId: firstItem.productId,
            sellerId: existing.sellerId,
            authorName: buyer?.name || 'Pembeli',
            rating: Number(stars),
            text: text || '',
            date: 'Hari ini',
            productTitle: firstItem.title,
          },
        });
      }

      return NextResponse.json({ ok: true, message: 'Ulasan berhasil disimpan' });
    }

    // Default status update
    const updated = await prisma.order.update({
      where: { id },
      data: {
        status: (status as OrderStatus) || existing.status,
        resi: resi !== undefined ? resi : existing.resi,
        note: note !== undefined ? note : existing.note,
      },
    });

    return NextResponse.json({ ok: true, order: updated });
  } catch (error) {
    console.error('Update order error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal memperbarui pesanan' }, { status: 500 });
  }
}
