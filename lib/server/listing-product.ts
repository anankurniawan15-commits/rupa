import 'server-only';
import { z } from 'zod';
import type { Listing as ListingRow, Prisma, PrismaClient } from '@prisma/client';
import { CATEGORIES, MATERIALS } from '@/lib/data';
import type { CategoryKey, ConditionKey, MaterialKey, PlaceholderKind } from '@/types/product';

/**
 * Listing penjual → baris `Product` katalog publik (id sama dengan id listing).
 * Katalog (Jelajahi, detail, checkout) membaca tabel Product; tabel Listing hanya untuk dashboard.
 */

const str = (max: number) => z.string().trim().max(max).optional();
const words = z.array(z.string().trim().max(40)).max(20).optional();

/** Isian formulir Jual Produk yang ikut dikirim saat terbit/edit (semua opsional). */
export const catalogFields = {
  /** Label kategori formulir ("Tas dan Dompet", …) atau CategoryKey katalog. */
  cat: str(60),
  matOrigin: str(300),
  /** Kunci kondisi formulir: baru | rekon | bekas | bahan. */
  cond: str(20),
  dims: str(200),
  process: str(1500),
  desc: str(3000),
  tags: words,
  keywords: words,
};

export type CatalogForm = z.infer<z.ZodObject<typeof catalogFields>>;

/** Kategori formulir Jual → kategori katalog. */
const SELL_CAT_TO_KEY: Record<string, CategoryKey> = {
  'Tas dan Dompet': 'tekstil',
  Pakaian: 'tekstil',
  Aksesori: 'aksesori',
  'Dekorasi Rumah': 'aksesori',
  Furnitur: 'kayu',
  'Organizer dan Alat Tulis': 'plastik',
  'Bahan dan Material': 'lainnya',
};

/** Tipe produk (dipakai referensi harga & asisten) per kategori formulir. */
const SELL_CAT_TYPES: Record<string, string[]> = {
  'Tas dan Dompet': ['tas', 'dompet'],
  Pakaian: ['celana', 'jaket', 'sepatu', 'baju', 'kemeja', 'topi'],
  Aksesori: ['aksesori', 'gelang', 'kalung', 'anting', 'sepatu'],
  'Dekorasi Rumah': ['lampu', 'dekorasi', 'pot'],
  Furnitur: ['kursi', 'meja', 'rak', 'furnitur'],
  'Organizer dan Alat Tulis': ['organizer'],
  'Bahan dan Material': ['bahan'],
};

export function categoryKeyOf(cat: string | undefined): CategoryKey {
  if (!cat) return 'lainnya';
  if (cat in CATEGORIES) return cat as CategoryKey;
  return SELL_CAT_TO_KEY[cat] ?? 'lainnya';
}

export function typeOf(cat: string | undefined, title: string): string {
  const types = (cat && SELL_CAT_TYPES[cat]) || [];
  const t = title.toLowerCase();
  return types.find((x) => t.includes(x)) || types[0] || 'lainnya';
}

export function conditionKeyOf(cond: string | undefined): ConditionKey {
  if (cond === 'rekon' || cond === 'bekas') return 'rekon';
  if (cond === 'bahan') return 'bahan';
  return 'baru';
}

const MAT_PATTERNS: [RegExp, MaterialKey][] = [
  [/denim|jeans|jins/i, 'denim'],
  [/kain|perca|kanvas|katun|tekstil|batik|kaos|sarung|goni|benang|wol/i, 'kain'],
  [/kayu|palet|bambu|rotan|triplek/i, 'kayu'],
  [/plastik|botol|kemasan|sachet|galon|pet\b|kresek|akrilik/i, 'plastik'],
  [/logam|kaleng|besi|alumunium|aluminium|tembaga|seng|kuningan/i, 'logam'],
  [/karet|ban\b|ban bekas|sandal|sol\b/i, 'karet'],
];

export function materialsOf(text: string): MaterialKey[] {
  const out = MAT_PATTERNS.filter(([re]) => re.test(text)).map(([, m]) => m);
  return out.length ? out.filter((m) => m in MATERIALS) : ['kain'];
}

const PH_OF: Record<MaterialKey, PlaceholderKind> = { denim: 'textile', kain: 'textile', kayu: 'wood', plastik: 'plastic', logam: 'metal', karet: 'rubber' };

/**
 * Foto katalog hanya path aset situs ("/products/…"). blob:/data: dari peramban tidak bisa disimpan,
 * dan URL https luar belum didaftarkan di images.remotePatterns (next/image akan galat).
 */
export function catalogImg(img: string | null | undefined): string | null {
  if (!img) return null;
  const s = img.trim();
  return /^\/products\/[A-Za-z0-9._~\-/]+$/.test(s) && !s.includes('..') ? s : null;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const firstPart = (s: string) => s.split(/[+,;\n]| dan /)[0].trim();

type Tx = Prisma.TransactionClient | PrismaClient;

/**
 * Samakan baris Product dengan listing. Dipanggil setelah listing dibuat/diubah (dalam transaksi).
 * `form` = isian formulir yang dikirim (bila ada); `stockChanged` = stok dikirim penjual (bila tidak,
 * stok Product yang sudah berkurang karena pesanan tidak ditimpa).
 */
export async function syncListingProduct(tx: Tx, l: ListingRow, form: CatalogForm, stockChanged: boolean): Promise<void> {
  const existing = await tx.product.findUnique({ where: { id: l.id }, select: { sellerId: true, stock: true, mats: true } });
  // Jangan menimpa produk milik orang lain (id bentrok — seharusnya tidak terjadi).
  if (existing && existing.sellerId !== l.ownerId) return;

  const [shop, takedown] = await Promise.all([
    tx.sellerProfile.findUnique({ where: { userId: l.ownerId }, select: { status: true } }),
    tx.report.findFirst({ where: { pid: l.id, status: 'down' }, select: { id: true } }),
  ]);
  const stock = existing && !stockChanged ? existing.stock : l.stock;
  // Tidak tampil di katalog bila dijeda/draf/habis, stok 0, toko belum terverifikasi, atau diturunkan admin.
  const hidden = l.status !== 'aktif' || stock <= 0 || shop?.status !== 'verified' || !!takedown;

  const img = catalogImg(l.img);
  const formText = [l.title, form.matOrigin, ...(form.tags || [])].filter(Boolean).join(' ');
  const hasMatInfo = !!(form.matOrigin || form.tags?.length);
  const mats = hasMatInfo || !existing ? materialsOf(formText) : (JSON.parse(existing.mats || '[]') as MaterialKey[]);
  const ph: PlaceholderKind = (l.ph as PlaceholderKind | null) || PH_OF[mats[0]] || 'textile';

  const base = {
    title: l.title,
    price: l.price,
    stock,
    hidden,
    img,
    gallery: JSON.stringify(img ? [img] : []),
    ph: img ? null : ph,
  };

  // Field dari formulir: hanya ditulis bila dikirim, supaya PATCH status saja tidak menghapusnya.
  const fromForm: Partial<Prisma.ProductUncheckedCreateInput> = {};
  if (form.cat !== undefined) {
    fromForm.cat = categoryKeyOf(form.cat);
    fromForm.type = typeOf(form.cat, l.title);
  }
  if (hasMatInfo) fromForm.mats = JSON.stringify(mats);
  if (form.matOrigin) {
    fromForm.origin = form.matOrigin;
    fromForm.originShort = clip(firstPart(form.matOrigin) || form.matOrigin, 60);
    fromForm.matShort = clip(firstPart(form.matOrigin) || form.matOrigin, 60);
    fromForm.comp = clip(form.matOrigin, 200);
  }
  if (form.cond !== undefined) fromForm.cond = conditionKeyOf(form.cond);
  if (form.dims !== undefined) fromForm.dims = form.dims || '—';
  if (form.process !== undefined) fromForm.made = form.process || 'Diolah ulang oleh penjual dari bahan bekas.';
  if (form.desc !== undefined) fromForm.finished = form.desc || l.title;
  if (form.tags !== undefined || form.keywords !== undefined || form.cat !== undefined || form.matOrigin !== undefined) {
    fromForm.kw = [l.title, form.matOrigin, form.cat, ...(form.tags || []), ...(form.keywords || [])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .slice(0, 1000);
  }

  if (existing) {
    await tx.product.update({ where: { id: l.id }, data: { ...base, ...fromForm } });
    return;
  }

  await tx.product.create({
    data: {
      id: l.id,
      sellerId: l.ownerId,
      cat: 'lainnya',
      type: 'lainnya',
      mats: JSON.stringify(mats),
      matShort: 'Material upcycle',
      cond: 'baru',
      origin: 'Belum diisi penjual.',
      originShort: 'Material upcycle',
      made: 'Diolah ulang oleh penjual dari bahan bekas.',
      finished: l.title,
      comp: 'Belum diisi penjual.',
      dims: '—',
      care: 'Tanyakan cara perawatan ke penjual.',
      note: '',
      date: Math.floor(Date.now() / 1000),
      uses: JSON.stringify([]),
      kw: l.title.toLowerCase(),
      ...base,
      ...fromForm,
    },
  });
}
