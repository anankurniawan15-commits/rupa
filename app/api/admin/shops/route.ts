import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { shopSelect, toShop } from '@/lib/server/account';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { requireAdmin } from '@/lib/server/session';

export async function GET(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const rows = await prisma.sellerProfile.findMany({
      select: {
        ...shopSelect,
        userId: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true, phone: true, status: true, joined: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    const shops = rows.map(({ user, userId, createdAt, ...s }) => ({ ...toShop(s, false), userId, createdAt, user }));
    return NextResponse.json({ ok: true, shops });
  } catch (error) {
    return handleError('admin/shops:get', error, 'Gagal mengambil data verifikasi toko');
  }
}

const patchSchema = z.object({
  userId: z.string().min(1).max(64),
  approved: z.boolean(),
  reason: z.string().max(500).optional().default(''),
});

export async function PATCH(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const body = await parseBody(req, patchSchema);
    if (body instanceof NextResponse) return body;

    const shop = await prisma.sellerProfile.findUnique({ where: { userId: body.userId }, select: { id: true } });
    if (!shop) return fail(404, 'Toko tidak ditemukan');

    const updated = await prisma.sellerProfile.update({
      where: { userId: body.userId },
      data: { status: body.approved ? 'verified' : 'rejected', note: body.approved ? '' : body.reason.trim() },
      select: shopSelect,
    });
    return NextResponse.json({ ok: true, shop: toShop(updated, false) });
  } catch (error) {
    return handleError('admin/shops:patch', error, 'Gagal memverifikasi toko');
  }
}
