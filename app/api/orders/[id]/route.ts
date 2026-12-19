import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { resiSchema } from '@/lib/validation';
import { ApiError, fail, handleError, parseBody } from '@/lib/server/http';
import { formatOrder, formatPayment, formatSellerOrder, restoreStock, SELLER_CANCELLED } from '@/lib/server/order';
import { requireUser } from '@/lib/server/session';

type Ctx = { params: Promise<{ id: string }> };

/** Detail pesanan untuk pembelinya, penjualnya, atau admin. */
export async function GET(req: NextRequest, { params }: Ctx) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const { id } = await params;
    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: { select: { productId: true, qty: true, price: true, title: true } },
        payment: { include: { orders: { select: { id: true } } } },
      },
    });
    if (!order) return fail(404, 'Pesanan tidak ditemukan');
    const allowed = session.role === 'admin' || order.buyerId === session.uid || order.sellerId === session.uid;
    if (!allowed) return fail(404, 'Pesanan tidak ditemukan');

    return NextResponse.json({
      ok: true,
      order: { ...formatOrder(order), lines: order.items },
      payment: order.payment ? formatPayment(order.payment, order.payment.orders.map((o) => o.id)) : null,
    });
  } catch (error) {
    return handleError('orders/[id]:get', error, 'Gagal mengambil detail pesanan');
  }
}

const actionSchema = z.discriminatedUnion(
  'action',
  [
    z.object({ action: z.literal('cancel') }),
    z.object({ action: z.literal('confirm') }),
    z.object({
      action: z.literal('review'),
      stars: z.number().int('Pilih rating 1–5 bintang.').min(1, 'Pilih rating 1–5 bintang.').max(5, 'Pilih rating 1–5 bintang.'),
      text: z.string().trim().min(10, 'Tulis ulasan minimal 10 karakter.').max(1000, 'Ulasan maksimal 1000 karakter.'),
    }),
    z.object({ action: z.literal('pack') }),
    z.object({ action: z.literal('ship'), resi: resiSchema.transform((v) => v.toUpperCase()) }),
  ],
  'Aksi tidak dikenal.',
);

const CANCEL_NOTE = 'Dibatalkan olehmu sebelum paket dikirim. Dana dikembalikan (simulasi).';
const conflict = (msg = 'Status pesanan sudah berubah. Muat ulang halaman.') => new ApiError(409, msg);

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const { id } = await params;
    const body = await parseBody(req, actionSchema);
    if (body instanceof NextResponse) return body;
    const isAdmin = session.role === 'admin';

    /* ---------- aksi penjual: pack / ship ---------- */
    if (body.action === 'pack' || body.action === 'ship') {
      const so = await prisma.sellerOrder.findUnique({ where: { id }, select: { ownerId: true } });
      if (!so) return fail(404, 'Pesanan tidak ditemukan');
      if (so.ownerId !== session.uid && !isAdmin) return fail(403, 'Kamu tidak punya akses ke pesanan ini.');

      const updated = await prisma.$transaction(async (tx) => {
        const order = await tx.order.findUnique({ where: { id }, select: { status: true } });
        if (body.action === 'pack') {
          // Pesanan non-COD harus sudah dibayar (Order "dikemas") sebelum diterima penjual.
          if (order && order.status !== 'dikemas') throw conflict('Pesanan belum dibayar atau sudah diproses.');
          const r = await tx.sellerOrder.updateMany({ where: { id, status: 'baru' }, data: { status: 'dikemas' } });
          if (r.count === 0) throw conflict();
        } else {
          const r = await tx.sellerOrder.updateMany({ where: { id, status: 'dikemas' }, data: { status: 'dikirim', resi: body.resi } });
          if (r.count === 0) throw conflict();
          if (order) {
            const o = await tx.order.updateMany({ where: { id, status: 'dikemas' }, data: { status: 'dikirim', resi: body.resi } });
            if (o.count === 0) throw conflict();
          }
        }
        return tx.sellerOrder.findUniqueOrThrow({ where: { id } });
      });
      return NextResponse.json({ ok: true, sellerOrder: formatSellerOrder(updated) });
    }

    /* ---------- aksi pembeli: cancel / confirm / review ---------- */
    const order = await prisma.order.findUnique({ where: { id }, select: { buyerId: true } });
    if (!order) return fail(404, 'Pesanan tidak ditemukan');
    if (order.buyerId !== session.uid && !isAdmin) return fail(403, 'Kamu tidak punya akses ke pesanan ini.');

    const result = await prisma.$transaction(async (tx) => {
      if (body.action === 'cancel') {
        const r = await tx.order.updateMany({ where: { id, status: { in: ['menunggu', 'dikemas'] } }, data: { status: 'dibatalkan', note: CANCEL_NOTE } });
        if (r.count === 0) throw conflict('Pesanan ini tidak bisa dibatalkan lagi.');
        const full = await tx.order.findUniqueOrThrow({ where: { id }, include: { items: { select: { productId: true, qty: true } } } });
        await restoreStock(tx, full.items);
        await tx.sellerOrder.updateMany({ where: { id }, data: { status: SELLER_CANCELLED } });
        // Tagihan yang tidak lagi punya pesanan menunggu → tidak bisa dibayar.
        if (full.paymentId) {
          const waiting = await tx.order.count({ where: { paymentId: full.paymentId, status: 'menunggu' } });
          if (waiting === 0) await tx.payment.updateMany({ where: { id: full.paymentId, status: 'pending' }, data: { status: 'expired' } });
        }
        return full;
      }

      if (body.action === 'confirm') {
        const r = await tx.order.updateMany({ where: { id, status: 'dikirim' }, data: { status: 'selesai' } });
        if (r.count === 0) throw conflict('Pesanan belum dikirim atau sudah selesai.');
        await tx.sellerOrder.updateMany({ where: { id }, data: { status: 'selesai' } });
        return tx.order.findUniqueOrThrow({ where: { id }, include: { items: { select: { productId: true, qty: true } } } });
      }

      // review: hanya sekali, dan hanya untuk pesanan selesai.
      const r = await tx.order.updateMany({ where: { id, status: 'selesai', reviewed: false }, data: { reviewed: true } });
      if (r.count === 0) throw conflict('Pesanan ini belum selesai atau sudah diulas.');
      const full = await tx.order.findUniqueOrThrow({
        where: { id },
        include: { items: { select: { productId: true, qty: true, title: true } }, buyer: { select: { name: true } } },
      });
      const seen = new Set<string>();
      for (const it of full.items) {
        if (seen.has(it.productId)) continue;
        seen.add(it.productId);
        await tx.review.create({
          data: { productId: it.productId, sellerId: full.sellerId, authorName: full.buyer.name, rating: body.stars, text: body.text, date: 'Hari ini', productTitle: it.title },
        });
        const p = await tx.product.findUnique({ where: { id: it.productId }, select: { rating: true, nrev: true } });
        if (p) {
          const nrev = p.nrev + 1;
          const rating = Math.round(((p.rating * p.nrev + body.stars) / nrev) * 10) / 10;
          await tx.product.update({ where: { id: it.productId }, data: { rating, nrev } });
        }
      }
      return full;
    });

    return NextResponse.json({ ok: true, order: formatOrder(result) });
  } catch (error) {
    return handleError('orders/[id]:patch', error, 'Gagal memperbarui pesanan');
  }
}
