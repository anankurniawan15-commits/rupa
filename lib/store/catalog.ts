'use client';
import { create } from 'zustand';
import type { Product, Seller } from '@/types/product';

/**
 * Cache produk katalog dari database (listing yang diterbitkan penjual lewat /jual).
 * Tidak di-persist: selalu diambil ulang dari GET /api/products setelah halaman dimuat,
 * supaya listing yang dijeda / diturunkan tidak tertinggal di localStorage.
 * Produk contoh (lib/data/products.json) tetap dibaca statis oleh product.service.
 */
export interface CatalogState {
  /** Produk DB yang bukan produk contoh statis. */
  products: Product[];
  /** Info toko penjual produk DB (id akun → Seller). */
  sellers: Record<string, Seller>;
  status: 'idle' | 'loading' | 'ready' | 'error';
}

export const useRemoteCatalog = create<CatalogState>()(() => ({ products: [], sellers: {}, status: 'idle' }));

export const remoteCatalog = () => useRemoteCatalog.getState();
export const remotePatch = (patch: Partial<CatalogState> | ((s: CatalogState) => Partial<CatalogState>)) => useRemoteCatalog.setState(patch);
