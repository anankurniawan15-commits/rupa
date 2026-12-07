import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { accountSelect, toAccount } from '@/lib/server/account';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { requireAdmin } from '@/lib/server/session';

export async function GET(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const users = await prisma.user.findMany({ select: accountSelect, orderBy: { createdAt: 'desc' } });
    // Admin hanya melihat nomor rekening yang disamarkan.
    return NextResponse.json({ ok: true, accounts: users.map((u) => toAccount(u, false)) });
  } catch (error) {
    return handleError('admin/users:get', error, 'Gagal mengambil data pengguna');
  }
}

const patchSchema = z.object({
  userId: z.string().min(1).max(64),
  status: z.enum(['aktif', 'diblokir'], 'Status akun tidak valid.'),
});

export async function PATCH(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const body = await parseBody(req, patchSchema);
    if (body instanceof NextResponse) return body;

    const user = await prisma.user.findUnique({ where: { id: body.userId }, select: { id: true, role: true } });
    if (!user) return fail(404, 'Pengguna tidak ditemukan');
    if (user.role === 'admin' && body.status === 'diblokir') return fail(400, 'Admin tidak dapat diblokir');

    const updated = await prisma.user.update({ where: { id: body.userId }, data: { status: body.status }, select: accountSelect });
    return NextResponse.json({ ok: true, user: toAccount(updated, false) });
  } catch (error) {
    return handleError('admin/users:patch', error, 'Gagal memperbarui status pengguna');
  }
}
