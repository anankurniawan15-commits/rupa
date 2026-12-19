import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { formatProduct, initialsOf } from '@/lib/server/product';
import { getSession, requireUser } from '@/lib/server/session';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const p = await prisma.product.findUnique({ where: { id }, include: { reviews: { orderBy: { createdAt: 'desc' } } } });
    if (!p) return fail(404, 'Produk tidak ditemukan');

    if (p.hidden) {
      // Listing yang diturunkan admin hanya terlihat oleh admin dan pemiliknya.
      const s = await getSession(req);
      if (!s || (s.role !== 'admin' && s.uid !== p.sellerId)) return fail(404, 'Produk tidak ditemukan');
    }

    const seller = await prisma.sellerProfile.findUnique({
      where: { userId: p.sellerId },
      select: { userId: true, name: true, city: true, rating: true, nrev: true, resp: true, accepts: true },
    });

    return NextResponse.json({
      ok: true,
      product: formatProduct(p),
      seller: seller
        ? { id: seller.userId, name: seller.name, city: seller.city, rating: seller.rating, nrev: seller.nrev, initials: initialsOf(seller.name), resp: seller.resp, accepts: seller.accepts }
        : null,
      reviews: p.reviews.map((r) => ({ n: r.authorName, d: r.date, s: r.rating, t: r.text })),
    });
  } catch (error) {
    return handleError('products/[id]:get', error, 'Gagal mengambil detail produk');
  }
}

/** Hanya field ini yang boleh diubah; field lain (hidden, sellerId, rating, …) ditolak. */
const patchSchema = z
  .object({
    title: z.string().trim().min(1, 'Judul wajib diisi.').max(120, 'Judul maksimal 120 karakter.'),
    price: z.number().int().min(1000, 'Harga minimal Rp1.000.').max(100_000_000),
    stock: z.number().int().min(0).max(9999),
  })
  .partial()
  .strict();

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const { id } = await params;
    const body = await parseBody(req, patchSchema);
    if (body instanceof NextResponse) return body;
    if (Object.keys(body).length === 0) return fail(400, 'Tidak ada perubahan.');

    const p = await prisma.product.findUnique({ where: { id }, select: { sellerId: true } });
    if (!p) return fail(404, 'Produk tidak ditemukan');
    if (p.sellerId !== session.uid && session.role !== 'admin') return fail(403, 'Kamu tidak punya akses ke produk ini.');

    const updated = await prisma.product.update({ where: { id }, data: body });
    return NextResponse.json({ ok: true, product: formatProduct(updated) });
  } catch (error) {
    return handleError('products/[id]:patch', error, 'Gagal memperbarui produk');
  }
}
