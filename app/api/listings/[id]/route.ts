import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { listingFields, listingStatus, toListing } from '@/lib/server/listing';
import { catalogFields, syncListingProduct } from '@/lib/server/listing-product';
import { safeImg } from '@/lib/server/product';
import { requireUser } from '@/lib/server/session';

/** Field yang boleh diubah pemilik. Field lain di body (views, owner, id, …) diabaikan. */
const patchSchema = z.object({ ...listingFields, ...catalogFields, status: listingStatus }).partial();

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const { id } = await params;
    const body = await parseBody(req, patchSchema);
    if (body instanceof NextResponse) return body;

    const l = await prisma.listing.findUnique({ where: { id }, select: { ownerId: true } });
    if (!l) return fail(404, 'Listing tidak ditemukan');
    if (l.ownerId !== session.uid) return fail(403, 'Kamu tidak punya akses ke listing ini.');

    const data: Prisma.ListingUpdateInput = {};
    if (body.title !== undefined) data.title = body.title;
    if (body.price !== undefined) data.price = body.price;
    if (body.stock !== undefined) data.stock = body.stock;
    if (body.status !== undefined) data.status = body.status;
    if (body.img !== undefined) data.img = safeImg(body.img);
    if (body.ph !== undefined) data.ph = body.ph;
    const { title: _t, price: _p, stock: _s, status: _st, img: _i, ph: _ph, ...form } = body;
    const formChanged = Object.values(form).some((v) => v !== undefined);
    if (Object.keys(data).length === 0 && !formChanged) return fail(400, 'Tidak ada perubahan.');

    // Produk katalog (id sama) ikut diperbarui: judul/harga/stok/foto, isian formulir, dan visibilitas.
    const row = await prisma.$transaction(async (tx) => {
      const updated = Object.keys(data).length ? await tx.listing.update({ where: { id }, data }) : await tx.listing.findUniqueOrThrow({ where: { id } });
      await syncListingProduct(tx, updated, form, body.stock !== undefined);
      return updated;
    });
    return NextResponse.json({ ok: true, listing: toListing(row) });
  } catch (error) {
    return handleError('listings/[id]:patch', error, 'Gagal memperbarui listing');
  }
}
