import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { CategoryKey, ConditionKey, MaterialKey } from '@/types/product';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const p = await prisma.product.findUnique({
      where: { id },
      include: {
        reviews: true,
      },
    });

    if (!p) {
      return NextResponse.json({ ok: false, error: 'Produk tidak ditemukan' }, { status: 404 });
    }

    const seller = await prisma.sellerProfile.findFirst({
      where: { userId: p.sellerId },
    });

    const product = {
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

    const reviews = p.reviews.map((r) => ({
      n: r.authorName,
      d: r.date,
      s: r.rating,
      t: r.text,
    }));

    return NextResponse.json({
      ok: true,
      product,
      seller: seller
        ? {
            id: seller.userId,
            name: seller.name,
            city: seller.city,
            rating: seller.rating,
            nrev: seller.nrev,
            initials: seller.name.substring(0, 2).toUpperCase(),
            resp: seller.resp,
            accepts: seller.accepts,
          }
        : null,
      reviews,
    });
  } catch (error) {
    console.error('Get product detail error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil detail produk' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await req.json();

    const updated = await prisma.product.update({
      where: { id },
      data: body,
    });

    return NextResponse.json({ ok: true, product: updated });
  } catch (error) {
    console.error('Update product error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal memperbarui produk' }, { status: 500 });
  }
}
