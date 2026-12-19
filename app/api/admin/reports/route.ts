import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { TODAY } from '@/lib/data';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { reportId } from '@/lib/server/ids';
import { requireAdmin, requireUser } from '@/lib/server/session';

const reportSelect = { id: true, pid: true, reason: true, reporter: true, date: true, detail: true, status: true, createdAt: true } as const;

export async function GET(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const reports = await prisma.report.findMany({ select: reportSelect, orderBy: { createdAt: 'desc' } });
    return NextResponse.json({ ok: true, reports });
  } catch (error) {
    return handleError('admin/reports:get', error, 'Gagal mengambil laporan');
  }
}

const postSchema = z.object({
  pid: z.string().trim().min(1, 'Data laporan tidak lengkap').max(64),
  reason: z.string().trim().min(1, 'Data laporan tidak lengkap').max(200),
});

/** Pengguna yang masuk melaporkan listing. Nama pelapor diambil dari akun, bukan dari body. */
export async function POST(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, postSchema);
    if (body instanceof NextResponse) return body;

    const product = await prisma.product.findUnique({ where: { id: body.pid }, select: { id: true } });
    if (!product) return fail(404, 'Produk tidak ditemukan');
    const user = await prisma.user.findUnique({ where: { id: session.uid }, select: { name: true } });

    const report = await prisma.report.create({
      data: {
        id: reportId(),
        pid: body.pid,
        reason: body.reason,
        reporter: user?.name || 'Pengguna',
        userId: session.uid,
        date: TODAY,
        detail: 'Dilaporkan dari halaman produk.',
        status: 'open',
      },
      select: reportSelect,
    });
    return NextResponse.json({ ok: true, report });
  } catch (error) {
    return handleError('admin/reports:post', error, 'Gagal membuat laporan');
  }
}

const patchSchema = z.object({
  reportId: z.string().min(1).max(64),
  status: z.enum(['open', 'down', 'dismissed'], 'Status laporan tidak valid.'),
});

export async function PATCH(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  try {
    const body = await parseBody(req, patchSchema);
    if (body instanceof NextResponse) return body;

    const report = await prisma.report.findUnique({ where: { id: body.reportId }, select: { pid: true } });
    if (!report) return fail(404, 'Laporan tidak ditemukan');

    await prisma.$transaction(async (tx) => {
      await tx.report.update({ where: { id: body.reportId }, data: { status: body.status } });
      if (body.status === 'down') {
        await tx.product.updateMany({ where: { id: report.pid }, data: { hidden: true } });
      } else {
        // Tampilkan lagi hanya bila tidak ada laporan "down" lain untuk produk ini.
        const otherDown = await tx.report.findFirst({ where: { pid: report.pid, status: 'down', id: { not: body.reportId } }, select: { id: true } });
        // Produk dari listing penjual tetap tersembunyi bila listingnya tidak aktif / stok habis.
        const listing = await tx.listing.findUnique({ where: { id: report.pid }, select: { status: true, stock: true } });
        const listingOff = !!listing && (listing.status !== 'aktif' || listing.stock <= 0);
        if (!otherDown && !listingOff) await tx.product.updateMany({ where: { id: report.pid }, data: { hidden: false } });
      }
    });

    return NextResponse.json({ ok: true, status: body.status });
  } catch (error) {
    return handleError('admin/reports:patch', error, 'Gagal memperbarui laporan');
  }
}
