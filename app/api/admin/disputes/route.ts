import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { TODAY } from '@/lib/data';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { disputeId } from '@/lib/server/ids';
import { requireAdmin, requireUser } from '@/lib/server/session';

const disputeSelect = {
  id: true, orderId: true, buyer: true, seller: true, date: true, reason: true, detail: true, amount: true, status: true, decision: true, createdAt: true,
} as const;

export async function GET(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const disputes = await prisma.dispute.findMany({ select: disputeSelect, orderBy: { createdAt: 'desc' } });
    return NextResponse.json({ ok: true, disputes });
  } catch (error) {
    return handleError('admin/disputes:get', error, 'Gagal mengambil sengketa');
  }
}

const postSchema = z.object({
  orderId: z.string().trim().min(1, 'Data pengajuan sengketa tidak lengkap').max(64),
  reason: z.string().trim().min(1, 'Data pengajuan sengketa tidak lengkap').max(200),
});

/** Pembeli mengajukan bantuan atas pesanannya sendiri. Nominal & nama dihitung di server. */
export async function POST(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, postSchema);
    if (body instanceof NextResponse) return body;

    const order = await prisma.order.findUnique({
      where: { id: body.orderId },
      select: { id: true, buyerId: true, sellerId: true, ship: true, status: true, items: { select: { price: true, qty: true } }, buyer: { select: { name: true } } },
    });
    if (!order || order.buyerId !== session.uid) return fail(404, 'Pesanan tidak ditemukan');
    if (order.status !== 'dikirim' && order.status !== 'selesai') return fail(409, 'Pesanan ini belum bisa diajukan bantuan.');

    const open = await prisma.dispute.findFirst({ where: { orderId: order.id, status: 'open' }, select: { id: true } });
    if (open) return fail(409, 'Pengajuan bantuan untuk pesanan ini masih diproses.');

    const seller = await prisma.sellerProfile.findUnique({ where: { userId: order.sellerId }, select: { name: true } });
    const amount = order.items.reduce((a, it) => a + it.price * it.qty, 0) + order.ship;

    const dispute = await prisma.dispute.create({
      data: {
        id: disputeId(),
        orderId: order.id,
        buyer: order.buyer.name,
        seller: seller?.name || order.sellerId,
        userId: session.uid,
        date: TODAY,
        reason: body.reason,
        detail: 'Diajukan pembeli dari halaman Pesanan Saya.',
        amount,
        status: 'open',
        decision: '',
      },
      select: disputeSelect,
    });
    return NextResponse.json({ ok: true, dispute });
  } catch (error) {
    return handleError('admin/disputes:post', error, 'Gagal membuat sengketa');
  }
}

const patchSchema = z.object({
  disputeId: z.string().min(1).max(64),
  decision: z.string().trim().max(500).optional(),
});

export async function PATCH(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const body = await parseBody(req, patchSchema);
    if (body instanceof NextResponse) return body;

    const r = await prisma.dispute.updateMany({
      where: { id: body.disputeId, status: 'open' },
      data: { status: 'closed', decision: body.decision || 'Diputuskan oleh admin.' },
    });
    if (r.count === 0) {
      const exists = await prisma.dispute.findUnique({ where: { id: body.disputeId }, select: { id: true } });
      return exists ? fail(409, 'Sengketa ini sudah diputuskan.') : fail(404, 'Sengketa tidak ditemukan');
    }
    const dispute = await prisma.dispute.findUnique({ where: { id: body.disputeId }, select: disputeSelect });
    return NextResponse.json({ ok: true, dispute });
  } catch (error) {
    return handleError('admin/disputes:patch', error, 'Gagal menyelesaikan sengketa');
  }
}
