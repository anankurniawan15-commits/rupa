import 'server-only';
import type { Product as ProductRow } from '@prisma/client';
import type { CategoryKey, ConditionKey, MaterialKey, PlaceholderKind, Product, Seller } from '@/types/product';

function jsonArray<T = string>(s: string | null | undefined): T[] {
  if (!s) return [];
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

/** Baris Prisma Product → tipe publik Product (kolom JSON di-parse, `hidden` tidak dikirim). */
export function formatProduct(p: ProductRow): Product {
  return {
    id: p.id,
    title: p.title,
    price: p.price,
    seller: p.sellerId,
    cat: p.cat as CategoryKey,
    type: p.type,
    mats: jsonArray<MaterialKey>(p.mats),
    matShort: p.matShort,
    cond: p.cond as ConditionKey,
    origin: p.origin,
    originShort: p.originShort,
    made: p.made,
    finished: p.finished,
    comp: p.comp,
    dims: p.dims,
    care: p.care,
    note: p.note,
    stock: p.stock,
    sold: p.sold,
    rating: p.rating,
    nrev: p.nrev,
    date: p.date,
    img: p.img,
    gallery: jsonArray(p.gallery),
    ph: (p.ph as PlaceholderKind | null) ?? undefined,
    uses: jsonArray(p.uses),
    kw: p.kw,
  };
}

/** Gambar hanya disimpan bila path lokal ("/...") atau URL https; blob:/data: diabaikan. */
export function safeImg(img: string | null | undefined): string | null {
  if (!img) return null;
  const s = img.trim();
  if (s.length > 500) return null;
  if (/^\/[A-Za-z0-9._~\-/]+$/.test(s) || /^https:\/\/[^\s]+$/.test(s)) return s;
  return null;
}

/** Inisial penjual dari nama toko: huruf pertama kata pertama + kata terakhir. */
export function initialsOf(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '??';
  return (w[0][0] + (w.length > 1 ? w[w.length - 1][0] : w[0][1] || '')).toUpperCase();
}

/** Kolom SellerProfile yang dibutuhkan tampilan katalog. */
export const sellerSelect = { userId: true, name: true, city: true, rating: true, nrev: true, resp: true, accepts: true } as const;

/** SellerProfile → tipe publik Seller (id = id akun penjual = Product.seller). */
export function formatSeller(s: { userId: string; name: string; city: string; rating: number; nrev: number; resp: string; accepts: string }): Seller {
  return { id: s.userId, name: s.name, city: s.city, rating: s.rating, nrev: s.nrev, initials: initialsOf(s.name), resp: s.resp, accepts: s.accepts };
}
