import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { listingFields, listingStatus, toListing } from '@/lib/server/listing';
import { safeImg } from '@/lib/server/product';
import { requireUser } from '@/lib/server/session';

/** Field yang boleh diubah pemilik. Field lain di body (views, owner, id, …) diabaikan. */
const patchSchema = z.object({ ...listingFields, status: listingStatus }).partial();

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
    if (Object.keys(data).length === 0) return fail(400, 'Tidak ada perubahan.');

    const row = await prisma.listing.update({ where: { id }, data });
    return NextResponse.json({ ok: true, listing: toListing(row) });
  } catch (error) {
    return handleError('listings/[id]:patch', error, 'Gagal memperbarui listing');
  }
}
