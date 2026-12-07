import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { BuyerProfile } from '@/types/user';

export async function GET(req: NextRequest) {
  try {
    const uid = req.nextUrl.searchParams.get('userId') || req.cookies.get('rupa_uid')?.value;
    if (!uid) {
      return NextResponse.json({ ok: false, error: 'User ID diperlukan' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { id: uid },
      include: {
        buyerProfile: {
          include: {
            addresses: true,
            savedAnalyses: true,
          },
        },
      },
    });

    if (!user) {
      return NextResponse.json({ ok: false, error: 'Pengguna tidak ditemukan' }, { status: 404 });
    }

    const bp = user.buyerProfile;
    const profile: BuyerProfile = {
      name: user.name,
      email: user.email,
      phone: user.phone,
      city: bp?.city || '',
      bio: bp?.bio || '',
      notif: {
        order: bp?.notifOrder ?? true,
        chat: bp?.notifChat ?? true,
        sortir: bp?.notifSortir ?? true,
        promo: bp?.notifPromo ?? false,
      },
      privacy: {
        delPhoto: bp?.delPhoto ?? false,
        personal: bp?.personal ?? true,
      },
      addresses: (bp?.addresses || []).map((a) => ({
        id: a.id,
        label: a.label,
        text: a.text,
        main: a.main,
      })),
      saved: (bp?.savedAnalyses || []).map((s) => ({
        id: s.id,
        title: s.title,
        date: s.date,
        scen: s.scen,
      })),
    };

    return NextResponse.json({ ok: true, profile });
  } catch (error) {
    console.error('Get profile error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil profil' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const { userId, name, email, phone, city, bio, notif, privacy } = await req.json();
    const uid = userId || req.cookies.get('rupa_uid')?.value;

    if (!uid) {
      return NextResponse.json({ ok: false, error: 'User ID diperlukan' }, { status: 400 });
    }

    await prisma.$transaction(async (tx) => {
      if (name || email || phone !== undefined) {
        await tx.user.update({
          where: { id: uid },
          data: {
            name: name !== undefined ? name : undefined,
            email: email !== undefined ? email.toLowerCase().trim() : undefined,
            phone: phone !== undefined ? phone : undefined,
          },
        });
      }

      const bp = await tx.buyerProfile.findUnique({ where: { userId: uid } });
      if (bp) {
        await tx.buyerProfile.update({
          where: { userId: uid },
          data: {
            city: city !== undefined ? city : bp.city,
            bio: bio !== undefined ? bio : bp.bio,
            notifOrder: notif?.order !== undefined ? notif.order : bp.notifOrder,
            notifChat: notif?.chat !== undefined ? notif.chat : bp.notifChat,
            notifSortir: notif?.sortir !== undefined ? notif.sortir : bp.notifSortir,
            notifPromo: notif?.promo !== undefined ? notif.promo : bp.notifPromo,
            delPhoto: privacy?.delPhoto !== undefined ? privacy.delPhoto : bp.delPhoto,
            personal: privacy?.personal !== undefined ? privacy.personal : bp.personal,
          },
        });
      }
    });

    return NextResponse.json({ ok: true, message: 'Profil berhasil diperbarui' });
  } catch (error) {
    console.error('Update profile error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal memperbarui profil' }, { status: 500 });
  }
}
