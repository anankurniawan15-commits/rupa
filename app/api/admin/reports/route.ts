import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { TODAY } from '@/lib/data';

export async function GET() {
  try {
    const reports = await prisma.report.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json({ ok: true, reports });
  } catch (error) {
    console.error('Get reports error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil laporan' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { pid, reason, reporterName } = await req.json();

    if (!pid || !reason) {
      return NextResponse.json({ ok: false, error: 'Data laporan tidak lengkap' }, { status: 400 });
    }

    const count = await prisma.report.count();
    const id = 'RPT-0' + (92 + count);

    const report = await prisma.report.create({
      data: {
        id,
        pid,
        reason,
        reporter: reporterName || 'Pengguna',
        date: TODAY,
        detail: 'Dilaporkan dari halaman produk.',
        status: 'open',
      },
    });

    return NextResponse.json({ ok: true, report });
  } catch (error) {
    console.error('Create report error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal membuat laporan' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { reportId, status } = await req.json();

    const report = await prisma.report.findUnique({
      where: { id: reportId },
    });

    if (!report) {
      return NextResponse.json({ ok: false, error: 'Laporan tidak ditemukan' }, { status: 404 });
    }

    await prisma.$transaction(async (tx) => {
      await tx.report.update({
        where: { id: reportId },
        data: { status },
      });

      if (status === 'down') {
        await tx.product.update({
          where: { id: report.pid },
          data: { hidden: true },
        });
      } else if (status === 'open' || status === 'dismissed') {
        // Only unhide if no other 'down' reports exist for this product
        const otherDown = await tx.report.findFirst({
          where: { pid: report.pid, status: 'down', id: { not: reportId } },
        });
        if (!otherDown) {
          await tx.product.update({
            where: { id: report.pid },
            data: { hidden: false },
          });
        }
      }
    });

    return NextResponse.json({ ok: true, status });
  } catch (error) {
    console.error('Update report error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal memperbarui laporan' }, { status: 500 });
  }
}
