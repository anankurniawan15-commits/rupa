import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { Payment } from '@/types/payment';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const payment = await prisma.payment.findUnique({
      where: { id },
      include: {
        orders: true,
      },
    });

    if (!payment) {
      return NextResponse.json({ ok: false, error: 'Tagihan tidak ditemukan' }, { status: 404 });
    }

    const resPayment: Payment = {
      id: payment.id,
      orderIds: payment.orders.map((o) => o.id),
      amount: payment.amount,
      method: payment.method as any,
      bank: payment.bank,
      wallet: payment.wallet,
      va: payment.va,
      createdAt: Number(payment.createdAt),
      deadline: Number(payment.deadline),
      status: payment.status as any,
    };

    return NextResponse.json({ ok: true, payment: resPayment });
  } catch (error) {
    console.error('Get payment error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil tagihan' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await req.json();
    const { status } = body; // 'paid' | 'expired'

    const payment = await prisma.payment.findUnique({
      where: { id },
      include: {
        orders: {
          include: {
            items: true,
          },
        },
      },
    });

    if (!payment) {
      return NextResponse.json({ ok: false, error: 'Tagihan tidak ditemukan' }, { status: 404 });
    }

    if (status === 'paid') {
      await prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id },
          data: { status: 'paid' },
        });

        for (const order of payment.orders) {
          await tx.order.update({
            where: { id: order.id },
            data: { status: 'dikemas' },
          });

          // Update seller order if exists
          await tx.sellerOrder.updateMany({
            where: { id: order.id },
            data: { status: 'dikemas' },
          });
        }
      });

      return NextResponse.json({ ok: true, status: 'paid' });
    }

    if (status === 'expired') {
      await prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id },
          data: { status: 'expired' },
        });

        for (const order of payment.orders) {
          // Restore stock
          for (const item of order.items) {
            await tx.product.update({
              where: { id: item.productId },
              data: {
                stock: { increment: item.qty },
                sold: { decrement: item.qty },
              },
            });
          }

          await tx.order.update({
            where: { id: order.id },
            data: {
              status: 'dibatalkan',
              note: 'Pembayaran kedaluwarsa. Pesanan dibatalkan otomatis.',
            },
          });
        }
      });

      return NextResponse.json({ ok: true, status: 'expired' });
    }

    return NextResponse.json({ ok: false, error: 'Status tidak valid' }, { status: 400 });
  } catch (error) {
    console.error('Update payment error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal memproses pembayaran' }, { status: 500 });
  }
}
