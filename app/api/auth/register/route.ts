import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import bcrypt from 'bcryptjs';

export async function POST(req: NextRequest) {
  try {
    const { name, email, phone, password } = await req.json();

    if (!name || !email || !password) {
      return NextResponse.json({ ok: false, error: 'Data registrasi tidak lengkap.' }, { status: 400 });
    }

    const cleanEmail = email.toLowerCase().trim();
    const existing = await prisma.user.findUnique({
      where: { email: cleanEmail },
    });

    if (existing) {
      return NextResponse.json(
        { ok: false, error: 'Email ini sudah terdaftar. Masuk, atau atur ulang kata sandi jika lupa.' },
        { status: 409 }
      );
    }

    const hashedPassword = bcrypt.hashSync(password, 10);
    const user = await prisma.user.create({
      data: {
        name: name.trim(),
        email: cleanEmail,
        phone: phone?.trim() || '',
        password: hashedPassword,
        role: 'user',
        status: 'aktif',
        joined: 'Oktober 2026',
        buyerProfile: {
          create: {
            city: 'Bandung',
            bio: '',
            notifOrder: true,
            notifChat: true,
            notifSortir: true,
            notifPromo: false,
            delPhoto: false,
            personal: true,
          },
        },
      },
    });

    const account = {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      joined: user.joined,
      shop: null,
    };

    const res = NextResponse.json({ ok: true, account });
    res.cookies.set('rupa_uid', user.id, {
      path: '/',
      httpOnly: false,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
    });
    res.cookies.set('rupa_role', user.role, {
      path: '/',
      httpOnly: false,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
    });

    return res;
  } catch (error) {
    console.error('Register error:', error);
    return NextResponse.json({ ok: false, error: 'Terjadi kesalahan pada server.' }, { status: 500 });
  }
}
