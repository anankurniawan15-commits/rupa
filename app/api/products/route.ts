import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { CategoryKey, ConditionKey, MaterialKey, Product } from '@/types/product';

function formatProduct(p: any): Product {
  return {
    id: p.id,
    title: p.title,
    price: p.price,
    seller: p.sellerId,
    cat: p.cat as CategoryKey,
    type: p.type,
    mats: JSON.parse(p.mats || '[]') as MaterialKey[],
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
    gallery: JSON.parse(p.gallery || '[]'),
    ph: p.ph,
    uses: JSON.parse(p.uses || '[]'),
    kw: p.kw,
  };
}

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

    const where: any = {};
    if (!includeHidden) {
      where.hidden = false;
    }
    if (cat) {
      where.cat = cat;
    }
    if (seller) {
      where.sellerId = seller;
    }
    if (avail) {
      where.stock = { gt: 0 };
    }
    if (price === 'lt100') {
      where.price = { lt: 100000 };
    } else if (price === '100-200') {
      where.price = { gte: 100000, lte: 200000 };
    } else if (price === 'gt200') {
      where.price = { gt: 200000 };
    }

    let orderBy: any = undefined;
    if (sort === 'new') {
      orderBy = { date: 'desc' };
    } else if (sort === 'asc') {
      orderBy = { price: 'asc' };
    } else if (sort === 'desc') {
      orderBy = { price: 'desc' };
    } else if (sort === 'pop') {
      orderBy = { sold: 'desc' };
    }

    const rawProducts = await prisma.product.findMany({
      where,
      orderBy,
    });

    let products = rawProducts.map(formatProduct);

    // Filter in-memory for array fields / search relevance / city / seller rating
    if (mats.length > 0) {
      products = products.filter((p) => p.mats.some((m) => mats.includes(m)));
    }
    if (conds.length > 0) {
      products = products.filter((p) => conds.includes(p.cond));
    }

    // City & seller rating filter
    if (city || r47) {
      const sellers = await prisma.sellerProfile.findMany();
      const sellerMap = new Map(sellers.map((s) => [s.userId, s]));
      if (city) {
        products = products.filter((p) => sellerMap.get(p.seller)?.city === city);
      }
      if (r47) {
        products = products.filter((p) => (sellerMap.get(p.seller)?.rating || 0) >= 4.7);
      }
    }

    // Keyword search scoring
    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean);
      products = products
        .map((p) => {
          const haystack = `${p.title} ${p.kw} ${p.matShort} ${p.cat} ${p.uses.join(' ')}`.toLowerCase();
          const score = tokens.filter((t) => haystack.includes(t)).length;
          return { p, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.p);
    }

    return NextResponse.json({ ok: true, products });
  } catch (error) {
    console.error('Get products error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil katalog produk' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { title, price, stock, cat, type, mats, matShort, cond, origin, dims, care, note, img, ph, ownerId } = body;

    if (!title || price === undefined || stock === undefined) {
      return NextResponse.json({ ok: false, error: 'Data produk belum lengkap' }, { status: 400 });
    }

    const id = 'P-' + Date.now();
    const product = await prisma.product.create({
      data: {
        id,
        title,
        price: Number(price),
        stock: Number(stock),
        sellerId: ownerId || 'dinda',
        cat: cat || 'lainnya',
        type: type || 'Karya Upcycle',
        mats: JSON.stringify(mats || ['kain']),
        matShort: matShort || 'Material upcycle',
        cond: cond || 'baru',
        origin: origin || 'Lokal',
        originShort: 'Lokal',
        made: 'Tangan',
        finished: 'Koleksi baru',
        comp: '100% Upcycle',
        dims: dims || 'Standar',
        care: care || 'Cuci lembut',
        note: note || '',
        date: Math.floor(Date.now() / 1000),
        img: img || null,
        gallery: JSON.stringify(img ? [img] : []),
        ph: ph || null,
        uses: JSON.stringify([]),
        kw: title.toLowerCase(),
      },
    });

    // Also record in seller's listings
    const listingId = 'L' + Date.now();
    await prisma.listing.create({
      data: {
        id: listingId,
        ownerId: ownerId || 'dinda',
        title,
        price: Number(price),
        stock: Number(stock),
        status: 'aktif',
        views: 0,
        img: img || null,
        ph: ph || null,
      },
    });

    return NextResponse.json({ ok: true, product: formatProduct(product), listingId });
  } catch (error) {
    console.error('Create product error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal menyimpan produk' }, { status: 500 });
  }
}
