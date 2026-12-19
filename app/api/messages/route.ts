import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handleError, parseBody, parseValue } from '@/lib/server/http';
import { requireUser } from '@/lib/server/session';

/** Kunci thread: id penjual ("laras") atau "buyer-<id pesanan>". */
const threadKeySchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,80}$/, 'Thread tidak valid.');

/** Balasan otomatis prototipe — disimpan server, tidak lagi diterima dari klien. */
const AUTO_REPLY = 'Terima kasih, pesanmu sudah kami terima. Kami balas secepatnya ya. (balasan otomatis prototipe)';

const toMsg = (m: { from: string; text: string; time: string }) => ({ from: (m.from === 'them' ? 'them' : 'me') as 'me' | 'them', text: m.text, time: m.time });

/** Thread milik pemilik sesi saja. */
export async function GET(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const threadKey = parseValue(req.nextUrl.searchParams.get('threadKey') ?? 'laras', threadKeySchema);
    if (threadKey instanceof NextResponse) return threadKey;

    const messages = await prisma.chatMessage.findMany({
      where: { userId: session.uid, threadKey },
      orderBy: { createdAt: 'asc' },
      select: { from: true, text: true, time: true },
    });
    return NextResponse.json({ ok: true, messages: messages.map(toMsg) });
  } catch (error) {
    return handleError('messages:get', error, 'Gagal mengambil pesan');
  }
}

const postSchema = z.object({
  threadKey: threadKeySchema,
  text: z.string().trim().min(1, 'Pesan tidak boleh kosong').max(1000, 'Pesan maksimal 1000 karakter.'),
});

/** Pengirim selalu pemilik sesi ("me"); field `from` dari klien diabaikan. */
export async function POST(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, postSchema);
    if (body instanceof NextResponse) return body;

    const now = Date.now();
    const [message, reply] = await prisma.$transaction([
      prisma.chatMessage.create({ data: { userId: session.uid, threadKey: body.threadKey, from: 'me', text: body.text, time: 'Baru saja', createdAt: new Date(now) }, select: { from: true, text: true, time: true } }),
      prisma.chatMessage.create({ data: { userId: session.uid, threadKey: body.threadKey, from: 'them', text: AUTO_REPLY, time: 'Baru saja', createdAt: new Date(now + 1) }, select: { from: true, text: true, time: true } }),
    ]);
    return NextResponse.json({ ok: true, message: toMsg(message), reply: toMsg(reply) });
  } catch (error) {
    return handleError('messages:post', error, 'Gagal mengirim pesan');
  }
}
