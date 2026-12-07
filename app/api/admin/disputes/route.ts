import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { TODAY } from '@/lib/data';

export async function GET() {
  try {
    const disputes = await prisma.dispute.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json({ ok: true, disputes });
  } catch (error) {
    console.error('Get disputes error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil sengketa' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { orderId, sellerName, amount, reason, buyerName } = await req.json();

    if (!orderId || !reason) {
      return NextResponse.json({ ok: false, error: 'Data pengajuan sengketa tidak lengkap' }, { status: 400 });
    }

    const count = await prisma.dispute.count();
    const id = 'DSP-00' + (15 + count);

    const dispute = await prisma.dispute.create({
      data: {
        id,
        orderId,
        buyer: buyerName || 'Pembeli',
        seller: sellerName || 'Penjual',
        date: TODAY,
        reason,
        detail: 'Diajukan pembeli dari halaman Pesanan Saya.',
        amount: Number(amount || 0),
        status: 'open',
        decision: '',
      },
    });

    return NextResponse.json({ ok: true, dispute });
  } catch (error) {
    console.error('Create dispute error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal membuat sengketa' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { disputeId, decision } = await req.json();

    const dispute = await prisma.dispute.update({
      where: { id: disputeId },
      data: {
        status: 'closed',
        decision: decision || 'Diputuskan oleh admin.',
      },
    });

    return NextResponse.json({ ok: true, dispute });
  } catch (error) {
    console.error('Resolve dispute error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal menyelesaikan sengketa' }, { status: 500 });
  }
}
