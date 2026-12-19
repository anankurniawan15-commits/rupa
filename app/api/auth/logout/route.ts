import { NextResponse } from 'next/server';
import { clearSessionCookie } from '@/lib/server/session';

export async function POST() {
  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res);
  // Cookie gating halaman (tidak tepercaya, ditulis klien) ikut dibersihkan.
  res.cookies.set('rupa_uid', '', { path: '/', maxAge: 0 });
  res.cookies.set('rupa_role', '', { path: '/', maxAge: 0 });
  return res;
}
