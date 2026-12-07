import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import bcrypt from 'bcryptjs';

export async function POST(req: NextRequest) {
  try {
    const { email, password } = await req.json();

    if (!email || !password) {
      return NextResponse.json({ ok: false, error: 'Email dan kata sandi wajib diisi.' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: {
        shop: true,
        buyerProfile: {
          include: {
            addresses: true,
            savedAnalyses: true,
          },
        },
      },
    });

    if (!user) {
      return NextResponse.json({ ok: false, error: 'Email atau kata sandi salah.' }, { status: 401 });
    }

    const isMatch = bcrypt.compareSync(password, user.password);
    if (!isMatch) {
      return NextResponse.json({ ok: false, error: 'Email atau kata sandi salah.' }, { status: 401 });
    }

    if (user.status === 'diblokir') {
      return NextResponse.json(
        { ok: false, error: 'Akun ini dinonaktifkan karena melanggar aturan marketplace. Hubungi tim bantuan Rupa.' },
        { status: 403 }
      );
    }

    const account = {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      joined: user.joined,
      shop: user.shop
        ? {
            name: user.shop.name,
            city: user.shop.city,
            desc: user.shop.desc,
            bank: user.shop.bank,
            acct: user.shop.acct,
            holder: user.shop.holder,
            status: user.shop.status,
            note: user.shop.note,
          }
        : null,
    };

    const res = NextResponse.json({ ok: true, account });
    // Set cookies for session
    res.cookies.set('rupa_uid', user.id, {
      path: '/',
      httpOnly: false,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7, // 7 days
    });
    res.cookies.set('rupa_role', user.role, {
      path: '/',
      httpOnly: false,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
    });

    return res;
  } catch (error) {
    console.error('Login error:', error);
    return NextResponse.json({ ok: false, error: 'Terjadi kesalahan pada server.' }, { status: 500 });
  }
}
