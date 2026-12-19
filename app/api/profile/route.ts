import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { EMAIL_RE, PHONE_RE } from '@/lib/validation';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/session';
import type { BuyerProfile } from '@/types/user';

const EMAIL_TAKEN = 'Email ini sudah dipakai akun lain.';

export async function GET(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const user = await prisma.user.findUnique({
      where: { id: session.uid },
      select: {
        name: true, email: true, phone: true,
        buyerProfile: { include: { addresses: true, savedAnalyses: true } },
      },
    });
    if (!user) return fail(404, 'Pengguna tidak ditemukan');

    const bp = user.buyerProfile;
    const profile: BuyerProfile = {
      name: user.name,
      email: user.email,
      phone: user.phone,
      city: bp?.city || '',
      bio: bp?.bio || '',
      notif: { order: bp?.notifOrder ?? true, chat: bp?.notifChat ?? true, sortir: bp?.notifSortir ?? true, promo: bp?.notifPromo ?? false },
      privacy: { delPhoto: bp?.delPhoto ?? false, personal: bp?.personal ?? true },
      addresses: (bp?.addresses || []).map((a) => ({ id: a.id, label: a.label, text: a.text, main: a.main })),
      saved: (bp?.savedAnalyses || []).map((s) => ({ id: s.id, title: s.title, date: s.date, scen: s.scen })),
    };
    return NextResponse.json({ ok: true, profile });
  } catch (error) {
    return handleError('profile:get', error, 'Gagal mengambil profil');
  }
}

const putSchema = z.object({
  name: z.string().trim().min(1, 'Nama wajib diisi.').max(80, 'Nama maksimal 80 karakter.').optional(),
  email: z.string().trim().max(254).regex(EMAIL_RE, 'Format email belum benar.').transform((v) => v.toLowerCase()).optional(),
  phone: z.string().trim().max(20).refine((v) => v === '' || PHONE_RE.test(v), 'Gunakan nomor HP Indonesia, misalnya 0812 3456 7890.').optional(),
  city: z.string().trim().max(60).optional(),
  bio: z.string().trim().max(300, 'Bio maksimal 300 karakter.').optional(),
  notif: z.object({ order: z.boolean(), chat: z.boolean(), sortir: z.boolean(), promo: z.boolean() }).partial().optional(),
  privacy: z.object({ delPhoto: z.boolean(), personal: z.boolean() }).partial().optional(),
});

export async function PUT(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, putSchema);
    if (body instanceof NextResponse) return body;
    const uid = session.uid;

    if (body.email) {
      const other = await prisma.user.findUnique({ where: { email: body.email }, select: { id: true } });
      if (other && other.id !== uid) return fail(409, EMAIL_TAKEN);
    }

    await prisma.$transaction(async (tx) => {
      if (body.name !== undefined || body.email !== undefined || body.phone !== undefined) {
        await tx.user.update({ where: { id: uid }, data: { name: body.name, email: body.email, phone: body.phone } });
      }
      const n = body.notif;
      const pv = body.privacy;
      const data = {
        city: body.city,
        bio: body.bio,
        notifOrder: n?.order,
        notifChat: n?.chat,
        notifSortir: n?.sortir,
        notifPromo: n?.promo,
        delPhoto: pv?.delPhoto,
        personal: pv?.personal,
      };
      await tx.buyerProfile.upsert({ where: { userId: uid }, update: data, create: { userId: uid, ...data } });
    });

    return NextResponse.json({ ok: true, message: 'Profil berhasil diperbarui' });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return fail(409, EMAIL_TAKEN);
    return handleError('profile:put', error, 'Gagal memperbarui profil');
  }
}
