'use client';
import { useEffect, useState } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { EmptyState, Spinner } from '@/components/ui/Boxes';
import { fetchRemoteProduct } from '@/lib/services/product.service';
import { useRemoteCatalog } from '@/lib/store/catalog';
import { ProductDetail } from './ProductDetail';
import { ProductNotFound } from './ProductNotFound';

/**
 * Detail produk dari listing penjual (database) — id yang tidak di-prerender.
 * Dipakai dari cache katalog bila sudah termuat, bila belum diambil lewat GET /api/products/[id].
 * "Produk tidak ditemukan" hanya bila server menjawab 404.
 */
export function RemoteProductDetail({ id }: { id: string }) {
  const p = useRemoteCatalog((s) => s.products.find((x) => x.id === id));
  const [state, setState] = useState<'loading' | 'missing' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (p) return;
    let alive = true;
    void fetchRemoteProduct(id).then((r) => {
      if (alive && r !== 'ok') setState(r);
    });
    return () => {
      alive = false;
    };
  }, [id, p, attempt]);

  useEffect(() => {
    if (p) document.title = p.title + ' · Rupa';
  }, [p]);

  if (p) return <ProductDetail id={id} />;
  if (state === 'missing') return <ProductNotFound />;
  if (state === 'error') {
    return (
      <div className="page wrap">
        <EmptyState
          icon="info"
          title="Produk belum bisa dimuat"
          actions={
            <>
              <Button onClick={() => { setState('loading'); setAttempt((n) => n + 1); }}>Coba lagi</Button>
              <ButtonLink variant="ghost" href="/jelajahi">Jelajahi Produk</ButtonLink>
            </>
          }
        >
          Periksa koneksi internetmu, lalu coba lagi.
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="page wrap">
      <Spinner label="Memuat produk…" />
    </div>
  );
}
