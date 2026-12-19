import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { CITIES } from '@/lib/data';
import { bankSchema, shopInfoSchema } from '@/lib/validation';
import { shopSelect, toShop } from '@/lib/server/account';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/session';

const NAME_TAKEN = 'Nama toko ini sudah dipakai. Coba variasi lain.';

/** Toko milik pemilik sesi (null bila belum punya). */
export async function GET(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const shop = await prisma.sellerProfile.findUnique({ where: { userId: session.uid }, select: shopSelect });
    return NextResponse.json({ ok: true, shop: shop ? toShop(shop, true) : null });
  } catch (error) {
    return handleError('shop:get', error, 'Gagal mengambil data toko');
  }
}

const postSchema = z.object({
  name: shopInfoSchema.shape.name,
  city: z.string().refine((c) => CITIES.includes(c), 'Pilih kota asal pengiriman.'),
  desc: z.string().trim().max(160, 'Deskripsi maksimal 160 karakter.').optional().default(''),
  bank: bankSchema.shape.bank.max(40),
  acct: bankSchema.shape.acct,
  holder: bankSchema.shape.holder.max(80),
});

/** Buka toko untuk pemilik sesi (userId di body diabaikan). */
export async function POST(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, postSchema);
    if (body instanceof NextResponse) return body;

    const user = await prisma.user.findUnique({ where: { id: session.uid }, select: { role: true, shop: { select: { id: true } } } });
    if (!user) return fail(401, 'Masuk dulu untuk melanjutkan.');
    if (user.role === 'admin') return fail(403, 'Akun admin tidak dapat membuka toko.');
    if (user.shop) return fail(409, 'Kamu sudah punya toko.');

    // SQLite: bandingkan nama tanpa memperhatikan huruf besar/kecil.
    const lower = body.name.toLowerCase();
    const names = await prisma.sellerProfile.findMany({ select: { name: true } });
    if (names.some((s) => s.name.toLowerCase() === lower)) return fail(409, NAME_TAKEN);

    const shop = await prisma.sellerProfile.create({
      data: { userId: session.uid, name: body.name, city: body.city, desc: body.desc, bank: body.bank, acct: body.acct, holder: body.holder, status: 'pending' },
      select: shopSelect,
    });
    return NextResponse.json({ ok: true, shop: toShop(shop, true) });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return fail(409, NAME_TAKEN);
    return handleError('shop:post', error, 'Gagal membuka toko');
  }
}
