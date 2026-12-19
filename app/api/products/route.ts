import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { CATEGORIES, CONDITIONS, MATERIALS } from '@/lib/data';
import { fail, handleError, parseBody } from '@/lib/server/http';
import { listingId as newListingId } from '@/lib/server/ids';
import { formatProduct, formatSeller, safeImg, sellerSelect } from '@/lib/server/product';
import { getSession, requireUser } from '@/lib/server/session';
import type { CategoryKey, ConditionKey, MaterialKey } from '@/types/product';

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const q = (sp.get('q') || '').trim().toLowerCase();
    const cat = sp.get('kategori') || sp.get('cat') || '';
    const mats = (sp.get('material') || sp.get('mats') || '').split(',').filter(Boolean);
    const price = sp.get('harga') || sp.get('price') || '';
    const conds = (sp.get('kondisi') || sp.get('conds') || '').split(',').filter(Boolean);
    const city = sp.get('lokasi') || sp.get('city') || '';
    const r47 = sp.get('rating') === '4.7';
    const avail = sp.get('tersedia') === '1' || sp.get('avail') === 'true';
    const sort = sp.get('urut') || sp.get('sort') || 'rel';
    const seller = sp.get('penjual') || sp.get('seller') || '';
    const includeHidden = sp.get('includeHidden') === 'true';

    if (includeHidden) {
      const session = await getSession(req);
      if (!session) return fail(401, 'Masuk dulu untuk melanjutkan.');
      if (session.role !== 'admin') return fail(403, 'Kamu tidak punya akses ke halaman ini.');
    }

    const where: Prisma.ProductWhereInput = {};
    if (!includeHidden) where.hidden = false;
    if (cat) where.cat = cat;
    if (seller) where.sellerId = seller;
    if (avail) where.stock = { gt: 0 };
    if (price === 'lt100') where.price = { lt: 100000 };
    else if (price === '100-200') where.price = { gte: 100000, lte: 200000 };
    else if (price === 'gt200') where.price = { gt: 200000 };

    let orderBy: Prisma.ProductOrderByWithRelationInput | undefined;
    if (sort === 'new') orderBy = { date: 'desc' };
    else if (sort === 'asc') orderBy = { price: 'asc' };
    else if (sort === 'desc') orderBy = { price: 'desc' };
    else if (sort === 'pop') orderBy = { sold: 'desc' };

    let products = (await prisma.product.findMany({ where, orderBy })).map(formatProduct);

    if (mats.length > 0) products = products.filter((p) => p.mats.some((m) => mats.includes(m)));
    if (conds.length > 0) products = products.filter((p) => conds.includes(p.cond));

    // Lokasi & rating dari profil toko penjual (penjual katalog di-seed sebagai User + SellerProfile).
    if (city || r47) {
      const sellers = await prisma.sellerProfile.findMany({
        where: { userId: { in: [...new Set(products.map((p) => p.seller))] } },
        select: { userId: true, city: true, rating: true },
      });
      const sellerMap = new Map(sellers.map((s) => [s.userId, s]));
      if (city) products = products.filter((p) => sellerMap.get(p.seller)?.city === city);
      if (r47) products = products.filter((p) => (sellerMap.get(p.seller)?.rating || 0) >= 4.7);
    }

    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean);
      products = products
        .map((p) => {
          const haystack = `${p.title} ${p.kw} ${p.matShort} ${p.cat} ${p.uses.join(' ')}`.toLowerCase();
          return { p, score: tokens.filter((t) => haystack.includes(t)).length };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.p);
    }

    // Info toko penjual (nama, kota, rating, inisial) untuk kartu produk di klien.
    const profiles = await prisma.sellerProfile.findMany({
      where: { userId: { in: [...new Set(products.map((p) => p.seller))] } },
      select: sellerSelect,
    });
    const sellers = Object.fromEntries(profiles.map((s) => [s.userId, formatSeller(s)]));

    return NextResponse.json({ ok: true, products, sellers });
  } catch (error) {
    return handleError('products:get', error, 'Gagal mengambil katalog produk');
  }
}

const catKeys = Object.keys(CATEGORIES) as [CategoryKey, ...CategoryKey[]];
const condKeys = Object.keys(CONDITIONS) as [ConditionKey, ...ConditionKey[]];
const matKeys = Object.keys(MATERIALS) as [MaterialKey, ...MaterialKey[]];
const text = (max: number) => z.string().trim().max(max).optional();

const createSchema = z.object({
  title: z.string().trim().min(1, 'Data produk belum lengkap').max(120, 'Judul maksimal 120 karakter.'),
  price: z.number().int().min(1000, 'Harga minimal Rp1.000.').max(100_000_000),
  stock: z.number().int().min(0).max(9999),
  cat: z.enum(catKeys).optional(),
  type: text(60),
  mats: z.array(z.enum(matKeys)).max(6).optional(),
  matShort: text(120),
  cond: z.enum(condKeys).optional(),
  origin: text(1000),
  dims: text(200),
  care: text(500),
  note: text(1000),
  img: z.string().max(5000).nullable().optional(),
  ph: z.enum(['wood', 'plastic', 'textile', 'rubber', 'metal', 'screen']).nullable().optional(),
});

/** Penjual (pemilik toko terverifikasi) menerbitkan produk ke katalog + listing dashboard. */
export async function POST(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, createSchema);
    if (body instanceof NextResponse) return body;

    const shop = await prisma.sellerProfile.findUnique({ where: { userId: session.uid }, select: { status: true } });
    if (!shop) return fail(403, 'Buka toko dulu untuk mulai berjualan.');
    if (shop.status !== 'verified') return fail(403, 'Toko kamu masih menunggu verifikasi admin.');

    const img = safeImg(body.img);
    const id = 'P-' + Date.now();
    const lid = newListingId();
    const product = await prisma.$transaction(async (tx) => {
      const p = await tx.product.create({
        data: {
          id,
          title: body.title,
          price: body.price,
          stock: body.stock,
          sellerId: session.uid,
          cat: body.cat || 'lainnya',
          type: body.type || 'Karya Upcycle',
          mats: JSON.stringify(body.mats?.length ? body.mats : ['kain']),
          matShort: body.matShort || 'Material upcycle',
          cond: body.cond || 'baru',
          origin: body.origin || 'Lokal',
          originShort: 'Lokal',
          made: 'Tangan',
          finished: 'Koleksi baru',
          comp: '100% Upcycle',
          dims: body.dims || 'Standar',
          care: body.care || 'Cuci lembut',
          note: body.note || '',
          date: Math.floor(Date.now() / 1000),
          img,
          gallery: JSON.stringify(img ? [img] : []),
          ph: body.ph ?? null,
          uses: JSON.stringify([]),
          kw: body.title.toLowerCase(),
        },
      });
      await tx.listing.create({
        data: { id: lid, ownerId: session.uid, title: body.title, price: body.price, stock: body.stock, status: 'aktif', img, ph: body.ph ?? null },
      });
      return p;
    });

    return NextResponse.json({ ok: true, product: formatProduct(product), listingId: lid });
  } catch (error) {
    return handleError('products:post', error, 'Gagal menyimpan produk');
  }
}
