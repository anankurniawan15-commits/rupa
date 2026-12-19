import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { ApiError, fail, handleError, parseBody } from '@/lib/server/http';
import { formatPayment, restoreStock, SELLER_CANCELLED } from '@/lib/server/order';
import { requireUser, type Session } from '@/lib/server/session';

type Ctx = { params: Promise<{ id: string }> };

/** Tagihan + pemeriksaan akses: pembeli pemilik pesanan, atau admin. */
async function loadOwned(id: string, session: Session) {
  const payment = await prisma.payment.findUnique({ where: { id }, include: { orders: { select: { id: true, buyerId: true } } } });
  if (!payment) return null;
  const owner = payment.orders.length > 0 && payment.orders.every((o) => o.buyerId === session.uid);
  if (!owner && session.role !== 'admin') return null;
  return payment;
}

export async function GET(req: NextRequest, { params }: Ctx) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const { id } = await params;
    const payment = await loadOwned(id, session);
    if (!payment) return fail(404, 'Tagihan tidak ditemukan');
    return NextResponse.json({ ok: true, payment: formatPayment(payment, payment.orders.map((o) => o.id)) });
  } catch (error) {
    return handleError('payments/[id]:get', error, 'Gagal mengambil tagihan');
  }
}

const patchSchema = z.object({ status: z.enum(['paid', 'expired'], 'Status tidak valid') });

const payLabel = (p: { method: string; bank: string; wallet: string }) =>
  p.method === 'va' ? 'Virtual account ' + p.bank : p.method === 'qris' ? 'QRIS' : 'E-wallet ' + p.wallet;

/**
 * Simulasi hasil pembayaran (TODO: diganti webhook payment gateway + verifikasi tanda tangan).
 * Hanya dari "pending"; semua perubahan dalam satu transaksi yang dijaga updateMany.
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const { id } = await params;
    const body = await parseBody(req, patchSchema);
    if (body instanceof NextResponse) return body;

    const payment = await loadOwned(id, session);
    if (!payment) return fail(404, 'Tagihan tidak ditemukan');
    if (body.status === 'paid' && Date.now() > Number(payment.deadline)) return fail(409, 'Batas waktu pembayaran sudah lewat.');

    await prisma.$transaction(async (tx) => {
      const claim = await tx.payment.updateMany({ where: { id, status: 'pending' }, data: { status: body.status } });
      if (claim.count === 0) throw new ApiError(409, 'Tagihan ini sudah tidak aktif.');

      for (const o of payment.orders) {
        if (body.status === 'paid') {
          // Hanya pesanan yang masih menunggu; SellerOrder tetap "baru" (siap diterima penjual).
          await tx.order.updateMany({ where: { id: o.id, status: 'menunggu' }, data: { status: 'dikemas', note: 'Dibayar lewat ' + payLabel(payment) + '.' } });
        } else {
          const r = await tx.order.updateMany({
            where: { id: o.id, status: 'menunggu' },
            data: { status: 'dibatalkan', note: 'Dibatalkan otomatis karena batas waktu pembayaran habis. Stok dikembalikan ke penjual.' },
          });
          if (r.count > 0) {
            const items = await tx.orderItem.findMany({ where: { orderId: o.id }, select: { productId: true, qty: true } });
            await restoreStock(tx, items);
            await tx.sellerOrder.updateMany({ where: { id: o.id }, data: { status: SELLER_CANCELLED } });
          }
        }
      }
    });

    return NextResponse.json({ ok: true, status: body.status });
  } catch (error) {
    return handleError('payments/[id]:patch', error, 'Gagal memproses pembayaran');
  }
}
