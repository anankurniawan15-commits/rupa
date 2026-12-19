import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { addressId as newAddressId } from '@/lib/server/ids';
import { requireUser } from '@/lib/server/session';

/** ID alamat yang dibuat klien ("a" + angka) atau oleh server. */
const ADDRESS_ID_RE = /^a[0-9]{1,24}$/;

const postSchema = z.object({
  id: z.string().regex(ADDRESS_ID_RE, 'ID alamat tidak valid.').optional(),
  label: z.string().trim().min(1, 'Data alamat tidak lengkap').max(40, 'Label maksimal 40 karakter.'),
  text: z.string().trim().min(5, 'Data alamat tidak lengkap').max(300, 'Alamat maksimal 300 karakter.'),
});

export async function POST(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, postSchema);
    if (body instanceof NextResponse) return body;

    const bp = await prisma.buyerProfile.upsert({ where: { userId: session.uid }, update: {}, create: { userId: session.uid }, select: { id: true } });
    const id = body.id ?? newAddressId();
    const taken = await prisma.address.findUnique({ where: { id }, select: { id: true } });
    if (taken) return fail(409, 'ID alamat sudah dipakai.');

    const address = await prisma.address.create({
      data: { id, buyerProfileId: bp.id, label: body.label, text: body.text, main: false },
      select: { id: true, label: true, text: true, main: true },
    });
    return NextResponse.json({ ok: true, address });
  } catch (error) {
    return handleError('profile/addresses:post', error, 'Gagal menambah alamat');
  }
}

const patchSchema = z.object({ addressId: z.string().min(1).max(64) });

export async function PATCH(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, patchSchema);
    if (body instanceof NextResponse) return body;

    const bp = await prisma.buyerProfile.findUnique({ where: { userId: session.uid }, select: { id: true } });
    if (!bp) return fail(404, 'Alamat tidak ditemukan');

    const found = await prisma.$transaction(async (tx) => {
      const own = await tx.address.findFirst({ where: { id: body.addressId, buyerProfileId: bp.id }, select: { id: true } });
      if (!own) return false;
      await tx.address.updateMany({ where: { buyerProfileId: bp.id }, data: { main: false } });
      await tx.address.update({ where: { id: own.id }, data: { main: true } });
      return true;
    });
    if (!found) return fail(404, 'Alamat tidak ditemukan');
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleError('profile/addresses:patch', error, 'Gagal mengatur alamat utama');
  }
}

export async function DELETE(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const addressId = req.nextUrl.searchParams.get('id');
    if (!addressId) return fail(400, 'ID alamat diperlukan');

    const bp = await prisma.buyerProfile.findUnique({ where: { userId: session.uid }, select: { id: true } });
    if (!bp) return fail(404, 'Alamat tidak ditemukan');

    const r = await prisma.address.deleteMany({ where: { id: addressId, buyerProfileId: bp.id } });
    if (r.count === 0) return fail(404, 'Alamat tidak ditemukan');
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleError('profile/addresses:delete', error, 'Gagal menghapus alamat');
  }
}
