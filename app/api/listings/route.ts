import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { listingId as newListingId } from '@/lib/server/ids';
import { LISTING_ID_RE, listingFields, toListing } from '@/lib/server/listing';
import { safeImg } from '@/lib/server/product';
import { requireUser } from '@/lib/server/session';

/** Listing milik pemilik sesi (dashboard penjual). */
export async function GET(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const rows = await prisma.listing.findMany({ where: { ownerId: session.uid }, orderBy: { createdAt: 'desc' } });
    return NextResponse.json({ ok: true, listings: rows.map(toListing) });
  } catch (error) {
    return handleError('listings:get', error, 'Gagal mengambil listing');
  }
}

const createSchema = z.object({
  /** ID yang dibuat klien ("L" + angka) supaya store lokal & server memakai ID yang sama. */
  id: z.string().regex(LISTING_ID_RE, 'ID listing tidak valid.').optional(),
  ...listingFields,
});

/** Listing baru (status "aktif") untuk penjual yang punya toko. */
export async function POST(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, createSchema);
    if (body instanceof NextResponse) return body;

    const shop = await prisma.sellerProfile.findUnique({ where: { userId: session.uid }, select: { id: true } });
    if (!shop) return fail(403, 'Buka toko dulu untuk mulai berjualan.');

    const id = body.id ?? newListingId();
    const taken = await prisma.listing.findUnique({ where: { id }, select: { id: true } });
    if (taken) return fail(409, 'ID listing sudah dipakai.');

    const row = await prisma.listing.create({
      data: { id, ownerId: session.uid, title: body.title, price: body.price, stock: body.stock, status: 'aktif', img: safeImg(body.img), ph: body.ph ?? null },
    });
    return NextResponse.json({ ok: true, listing: toListing(row) });
  } catch (error) {
    return handleError('listings:post', error, 'Gagal menyimpan listing');
  }
}
