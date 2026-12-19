import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PRODUCTS } from '@/lib/data';
import { ProductDetail } from '@/components/product/ProductDetail';
import { RemoteProductDetail } from '@/components/product/RemoteProductDetail';

/** Produk contoh di-prerender; id lain (listing penjual di database) dirender saat diminta. */
export function generateStaticParams() {
  return PRODUCTS.map((p) => ({ id: p.id }));
}

export async function generateMetadata({ params }: PageProps<'/produk/[id]'>): Promise<Metadata> {
  const { id } = await params;
  const p = PRODUCTS.find((x) => x.id === id);
  return { title: p ? p.title : 'Detail produk' };
}

/** Bentuk id produk yang mungkin ada (contoh "p1", listing "L1729…", produk API "P-…"). */
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

async function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (PRODUCTS.some((p) => p.id === id)) return <ProductDetail key={id} id={id} />;
  if (!ID_RE.test(id)) notFound();
  // Listing penjual: dimuat di klien dari cache katalog / GET /api/products/[id].
  return <RemoteProductDetail key={id} id={id} />;
}

export default function Page({ params }: PageProps<'/produk/[id]'>) {
  return (
    <Suspense fallback={null}>
      <Detail params={params} />
    </Suspense>
  );
}
