import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export async function GET(req: NextRequest) {
  try {
    const threadKey = req.nextUrl.searchParams.get('threadKey') || 'laras';
    const messages = await prisma.chatMessage.findMany({
      where: { threadKey },
      orderBy: { createdAt: 'asc' },
    });

    return NextResponse.json({
      ok: true,
      messages: messages.map((m) => ({
        from: m.from as 'me' | 'them',
        text: m.text,
        time: m.time,
      })),
    });
  } catch (error) {
    console.error('Get messages error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil pesan' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { threadKey, text, from = 'me' } = await req.json();

    if (!threadKey || !text) {
      return NextResponse.json({ ok: false, error: 'Pesan tidak boleh kosong' }, { status: 400 });
    }

    const userMsg = await prisma.chatMessage.create({
      data: {
        threadKey,
        from,
        text: text.trim(),
        time: 'Baru saja',
      },
    });

    return NextResponse.json({ ok: true, message: userMsg });
  } catch (error) {
    console.error('Send message error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengirim pesan' }, { status: 500 });
  }
}
