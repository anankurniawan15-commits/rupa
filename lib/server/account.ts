import 'server-only';
/** Pemetaan baris User/SellerProfile → tipe publik Account/SellerProfile. Kata sandi tidak pernah dipilih. */
import type { Prisma } from '@prisma/client';
import type { Account, AccountStatus, Role, SellerProfile, ShopStatus } from '@/types/user';

export const shopSelect = {
  name: true,
  city: true,
  desc: true,
  bank: true,
  acct: true,
  holder: true,
  status: true,
  note: true,
} satisfies Prisma.SellerProfileSelect;

/** Kolom User yang aman dikirim ke klien (TANPA password). */
export const accountSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  status: true,
  joined: true,
  shop: { select: shopSelect },
} satisfies Prisma.UserSelect;

export type AccountRow = Prisma.UserGetPayload<{ select: typeof accountSelect }>;
export type ShopRow = Prisma.SellerProfileGetPayload<{ select: typeof shopSelect }>;

/** "1234567890" → "••••••7890". */
export const maskAcct = (acct: string) => {
  const d = acct.replace(/\D/g, '');
  return d.length <= 4 ? '••••' : '•'.repeat(Math.min(d.length - 4, 8)) + d.slice(-4);
};

/** `owner` = pemilik rekening melihat nomor lengkap; selain itu (termasuk admin) disamarkan. */
export function toShop(s: ShopRow, owner: boolean): SellerProfile {
  return {
    name: s.name,
    city: s.city,
    desc: s.desc,
    bank: s.bank,
    acct: owner ? s.acct : maskAcct(s.acct),
    holder: s.holder,
    status: (['pending', 'verified', 'rejected'].includes(s.status) ? s.status : 'pending') as ShopStatus,
    note: s.note,
  };
}

export function toAccount(u: AccountRow, owner: boolean): Account {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    role: (u.role === 'admin' ? 'admin' : 'user') as Role,
    status: (u.status === 'diblokir' ? 'diblokir' : 'aktif') as AccountStatus,
    joined: u.joined,
    shop: u.shop ? toShop(u.shop, owner) : null,
  };
}
