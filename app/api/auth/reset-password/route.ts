import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import bcrypt from 'bcryptjs';

export async function POST(req: NextRequest) {
  try {
    const { email, newPassword } = await req.json();

    if (!email || !newPassword) {
      return NextResponse.json({ ok: false, error: 'Email dan kata sandi baru wajib diisi.' }, { status: 400 });
    }

    const cleanEmail = email.toLowerCase().trim();
    const user = await prisma.user.findUnique({
      where: { email: cleanEmail },
    });

    if (!user) {
      // Netral, tidak membocorkan keberadaan email
      return NextResponse.json({ ok: true, message: 'Kata sandi berhasil diatur ulang.' });
    }

    const hashedPassword = bcrypt.hashSync(newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    return NextResponse.json({ ok: true, message: 'Kata sandi berhasil diatur ulang.' });
  } catch (error) {
    console.error('Reset password error:', error);
    return NextResponse.json({ ok: false, error: 'Terjadi kesalahan pada server.' }, { status: 500 });
  }
}
