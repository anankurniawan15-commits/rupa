'use client';
/**
 * ProductService — katalog, detail, ulasan, dan listing penjual.
 * Sekarang membaca lib/data + store mock. TODO(Supabase): ganti isi fungsi dengan
 * supabase.from('products')... tanpa mengubah tanda tangan fungsi.
 */
import { useEffect, useMemo } from 'react';
import { CATEGORIES, CONDITIONS, MATERIALS, PRODUCTS, REVIEWS, SELLERS } from '@/lib/data';
import { HOME } from '@/lib/data/home';
import { useDb, dbPatch, db } from '@/lib/store/db';
import { remoteCatalog, remotePatch, useRemoteCatalog } from '@/lib/store/catalog';
import type { CategoryKey, ConditionKey, Listing, ListingStatus, MaterialKey, PriceFilter, Product, ProductFilter, Seller, SortKey } from '@/types/product';

export const emptyFilter = (): ProductFilter => ({ q: '', cat: '', mats: [], price: '', conds: [], city: '', r47: false, avail: false, sort: 'rel', seller: '' });

export const PRICE_LABEL: Record<Exclude<PriceFilter, ''>, string> = { lt100: 'Di bawah Rp100.000', '100-200': 'Rp100.000–Rp200.000', gt200: 'Di atas Rp200.000' };
export const SORT_OPTIONS: [SortKey, string][] = [['rel', 'Urutkan: Paling relevan'], ['new', 'Urutkan: Terbaru'], ['asc', 'Urutkan: Harga terendah'], ['desc', 'Urutkan: Harga tertinggi'], ['pop', 'Urutkan: Terpopuler']];

/** Filter murni (port dari prototipe filterProducts). */
export function filterProducts(all: Product[], ex: ProductFilter): Product[] {
  let list = all;
  const q = (ex.q || '').trim().toLowerCase();
  if (q) {
    const toks = q.split(/\s+/).filter(Boolean);
    list = list
      .map((p) => {
        const hay = (p.title + ' ' + p.kw + ' ' + p.matShort + ' ' + (CATEGORIES[p.cat] || '') + ' ' + getSeller(p.seller).name + ' ' + p.uses.join(' ')).toLowerCase();
        return { p, sc: toks.filter((t) => hay.indexOf(t) >= 0).length };
      })
      .filter((x) => x.sc > 0)
      .sort((a, b) => b.sc - a.sc)
      .map((x) => x.p);
  }
  if (ex.cat) list = list.filter((p) => p.cat === ex.cat);
  if (ex.mats.length) list = list.filter((p) => p.mats.some((m) => ex.mats.indexOf(m) >= 0));
  if (ex.price === 'lt100') list = list.filter((p) => p.price < 100000);
  if (ex.price === '100-200') list = list.filter((p) => p.price >= 100000 && p.price <= 200000);
  if (ex.price === 'gt200') list = list.filter((p) => p.price > 200000);
  if (ex.conds.length) list = list.filter((p) => ex.conds.indexOf(p.cond) >= 0);
  if (ex.city) list = list.filter((p) => getSeller(p.seller).city === ex.city);
  if (ex.r47) list = list.filter((p) => getSeller(p.seller).rating >= 4.7);
  if (ex.avail) list = list.filter((p) => p.stock > 0);
  if (ex.seller) list = list.filter((p) => p.seller === ex.seller);
  const sorters: Partial<Record<SortKey, (a: Product, b: Product) => number>> = {
    new: (a, b) => b.date - a.date, asc: (a, b) => a.price - b.price, desc: (a, b) => b.price - a.price, pop: (a, b) => b.sold - a.sold,
  };
  const sorter = sorters[ex.sort];
  if (sorter) list = list.slice().sort(sorter);
  return list;
}

/** Filter ⇄ query string URL (Jelajahi menyimpan filter di URL). */
export function filterFromParams(sp: URLSearchParams): ProductFilter {
  const f = emptyFilter();
  f.q = sp.get('q') || '';
  const cat = sp.get('kategori') || '';
  f.cat = (cat in CATEGORIES ? cat : '') as CategoryKey | '';
  f.mats = (sp.get('material') || '').split(',').filter((m) => m in MATERIALS) as MaterialKey[];
  const price = sp.get('harga') || '';
  f.price = (['lt100', '100-200', 'gt200'].indexOf(price) >= 0 ? price : '') as PriceFilter;
  f.conds = (sp.get('kondisi') || '').split(',').filter((c) => c in CONDITIONS) as ConditionKey[];
  f.city = sp.get('lokasi') || '';
  f.r47 = sp.get('rating') === '4.7';
  f.avail = sp.get('tersedia') === '1';
  const sort = sp.get('urut') || 'rel';
  f.sort = (SORT_OPTIONS.some(([k]) => k === sort) ? sort : 'rel') as SortKey;
  // Penjual katalog DB belum tentu sudah dimuat saat URL dibaca, jadi cukup cek bentuk id-nya.
  const seller = sp.get('penjual') || '';
  f.seller = SELLERS[seller] || /^[A-Za-z0-9_-]{1,40}$/.test(seller) ? seller : '';
  return f;
}

export function filterToParams(f: Partial<ProductFilter>): string {
  const sp = new URLSearchParams();
  if (f.q?.trim()) sp.set('q', f.q.trim());
  if (f.cat) sp.set('kategori', f.cat);
  if (f.mats?.length) sp.set('material', f.mats.join(','));
  if (f.price) sp.set('harga', f.price);
  if (f.conds?.length) sp.set('kondisi', f.conds.join(','));
  if (f.city) sp.set('lokasi', f.city);
  if (f.r47) sp.set('rating', '4.7');
  if (f.avail) sp.set('tersedia', '1');
  if (f.sort && f.sort !== 'rel') sp.set('urut', f.sort);
  if (f.seller) sp.set('penjual', f.seller);
  const s = sp.toString();
  return s ? '?' + s : '';
}

/** URL halaman Jelajahi dengan filter. */
export const exploreHref = (f: Partial<ProductFilter> = {}) => '/jelajahi' + filterToParams(f);

/** Id produk contoh statis (halaman detailnya di-prerender). */
const STATIC_IDS = new Set(PRODUCTS.map((p) => p.id));
export const isStaticProduct = (id: string) => STATIC_IDS.has(id);

/** Katalog = produk contoh statis lebih dulu, lalu produk DB (listing penjual), tanpa yang diturunkan admin. */
const visible = (hidden: string[], remote: Product[] = remoteCatalog().products) =>
  PRODUCTS.concat(remote).filter((p) => hidden.indexOf(p.id) < 0);

/* ---------- produk dari database (listing yang diterbitkan penjual) ---------- */

let loading: Promise<void> | null = null;

/**
 * Ambil produk DB (GET /api/products) ke cache klien. Sekali per muat halaman; `force` untuk
 * menyegarkan setelah penjual menerbitkan/menjeda listing.
 */
export function loadRemoteCatalog(force = false): Promise<void> {
  if (loading && !force) return loading;
  if (!force && remoteCatalog().status === 'ready') return Promise.resolve();
  remotePatch({ status: 'loading' });
  const run = (async () => {
    try {
      const res = await fetch('/api/products', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; products?: Product[]; sellers?: Record<string, Seller> } | null;
      if (!res.ok || !data?.ok || !Array.isArray(data.products)) throw new Error('catalog');
      const products = data.products.filter((p) => !STATIC_IDS.has(p.id));
      remotePatch((s) => ({ products, sellers: { ...s.sellers, ...(data.sellers || {}) }, status: 'ready' }));
    } catch {
      remotePatch({ status: 'error' });
    }
  })();
  loading = run;
  void run.finally(() => {
    if (loading === run) loading = null;
  });
  return run;
}

/**
 * Detail satu produk DB (GET /api/products/[id]) — untuk tautan langsung ke /produk/<id> sebelum
 * katalog termuat, atau produk milik sendiri yang sedang dijeda. 'missing' = server menjawab 404.
 */
export async function fetchRemoteProduct(id: string): Promise<'ok' | 'missing' | 'error'> {
  try {
    const res = await fetch('/api/products/' + encodeURIComponent(id), { cache: 'no-store' });
    if (res.status === 404) return 'missing';
    const data = (await res.json().catch(() => null)) as { ok?: boolean; product?: Product; seller?: Seller | null } | null;
    if (!res.ok || !data?.ok || !data.product) return 'error';
    const p = data.product;
    const seller = data.seller;
    remotePatch((s) => ({
      products: [...s.products.filter((x) => x.id !== p.id), p],
      sellers: seller ? { ...s.sellers, [seller.id]: seller } : s.sellers,
    }));
    return 'ok';
  } catch {
    return 'error';
  }
}

/** Panggil di komponen yang merender lewat getProduct/getSeller supaya ikut render ulang saat produk DB termuat. */
export function useRemoteCatalogVersion() {
  const products = useRemoteCatalog((s) => s.products);
  const sellers = useRemoteCatalog((s) => s.sellers);
  useEffect(() => {
    void loadRemoteCatalog();
  }, []);
  return [products, sellers] as const;
}

/** Isian formulir Jual yang ikut dikirim ke server supaya produk katalog lengkap. */
export type ListingCatalogFields = Partial<{ cat: string; matOrigin: string; cond: string; dims: string; process: string; desc: string; tags: string[]; keywords: string[] }>;

/** Kirim perubahan listing ke server, lalu segarkan katalog (listing langsung tampil/hilang di Jelajahi). */
function sendListing(url: string, method: 'POST' | 'PATCH', body: Record<string, unknown>) {
  fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((res) => (res.ok ? loadRemoteCatalog(true) : undefined))
    .catch(() => {});
}

export const productService = {
  async search(filter: ProductFilter): Promise<Product[]> {
    return filterProducts(visible(db().hidden), filter);
  },
  async getDetail(id: string): Promise<Product | null> {
    return getProduct(id) || null;
  },
  /* ---- listing penjual (dashboard) ---- */
  async create(dto: Omit<Listing, 'id' | 'views' | 'status'>, catalog: ListingCatalogFields = {}): Promise<Listing> {
    const item: Listing = { ...dto, id: 'L' + Date.now(), status: 'aktif', views: 0 };
    dbPatch((s) => ({ listings: [item, ...s.listings] }));
    // Server menyimpan tabel Listing (dashboard) + Product (katalog publik) dengan ID yang sama.
    sendListing('/api/listings', 'POST', { id: item.id, title: dto.title, price: dto.price, stock: dto.stock, img: dto.img ?? null, ph: dto.ph ?? null, ...catalog });
    return item;
  },
  async update(id: string, dto: Partial<Listing>, catalog: ListingCatalogFields = {}): Promise<void> {
    dbPatch((s) => ({ listings: s.listings.map((l) => (l.id === id ? { ...l, ...dto, views: l.views } : l)) }));
    const { title, price, stock, status, img, ph } = dto;
    sendListing(`/api/listings/${encodeURIComponent(id)}`, 'PATCH', { title, price, stock, status, img, ph, ...catalog });
  },
  async setStatus(id: string, status: ListingStatus): Promise<void> {
    dbPatch((s) => ({ listings: s.listings.map((l) => (l.id === id ? { ...l, status } : l)) }));
    sendListing(`/api/listings/${encodeURIComponent(id)}`, 'PATCH', { status });
  },
};

/* ---------- selector sinkron untuk render (katalog lokal) ---------- */
export const getProduct = (id: string): Product | undefined => PRODUCTS.find((p) => p.id === id) || remoteCatalog().products.find((p) => p.id === id);
/** Penjual contoh statis, lalu toko dari database; cadangan netral bila belum termuat. */
export const getSeller = (id: string): Seller =>
  SELLERS[id] || remoteCatalog().sellers[id] || { id, name: 'Penjual', city: '', rating: 0, nrev: 0, initials: 'P', resp: '—', accepts: '' };
export const allSellers = () => ({ ...remoteCatalog().sellers, ...SELLERS });
/** Ulasan contoh hanya untuk produk contoh; produk dari listing baru belum punya ulasan. */
export const reviewsFor = (id: string) => REVIEWS[id] || (STATIC_IDS.has(id) ? REVIEWS.def : []);
/** Distribusi bintang contoh [5,4,3,2,1] dalam persen. */
export const ratingDistribution = (rating: number) => (rating >= 4.8 ? [84, 11, 3, 1, 1] : rating >= 4.6 ? [70, 20, 6, 2, 2] : [58, 26, 10, 4, 2]);
export const categoryLabel = (k: CategoryKey) => CATEGORIES[k];
export const conditionLabel = (k: ConditionKey) => CONDITIONS[k];
export const materialLabel = (k: MaterialKey) => MATERIALS[k];
export const CATEGORY_ENTRIES = Object.entries(CATEGORIES) as [CategoryKey, string][];
export const MATERIAL_ENTRIES = Object.entries(MATERIALS) as [MaterialKey, string][];
export const CONDITION_ENTRIES = Object.entries(CONDITIONS) as [ConditionKey, string][];
/** Jumlah produk per material (semua katalog, seperti prototipe). */
export const materialCount = (m: MaterialKey) => visible([]).filter((p) => p.mats.indexOf(m) >= 0).length;

/** Katalog yang terlihat (tanpa listing yang diturunkan admin). Reaktif. */
export function useCatalog(): Product[] {
  const hidden = useDb((s) => s.hidden);
  const [remote] = useRemoteCatalogVersion();
  return useMemo(() => visible(hidden, remote), [hidden, remote]);
}

export function useIsHidden(id: string) {
  return useDb((s) => s.hidden.indexOf(id) >= 0);
}

/** Produk terkait: kategori/material sama, lalu sisanya, maks 4. */
export function relatedProducts(p: Product, catalog: Product[]) {
  return catalog
    .filter((x) => x.id !== p.id && (x.cat === p.cat || x.mats.some((m) => p.mats.indexOf(m) >= 0)))
    .concat(catalog.filter((x) => x.id !== p.id))
    .filter((x, i, a) => a.indexOf(x) === i)
    .slice(0, 4);
}

/* ---------- tambahan untuk Beranda & Jelajahi ---------- */

/** Konten editorial Beranda (hero, cerita utama, minat, tile material, cerita transformasi). */
export const homeContent = () => HOME;

/** Daftar kota penjual (urut abjad) untuk filter "Lokasi penjual". */
export const SELLER_CITIES: string[] = Object.values(SELLERS)
  .map((s) => s.city)
  .filter((c, i, a) => a.indexOf(c) === i)
  .sort((a, b) => a.localeCompare(b, 'id'));

/** Opsi radio harga di panel filter (termasuk "Semua harga"). */
export const PRICE_OPTIONS: [PriceFilter, string][] = [['', 'Semua harga'], ['lt100', PRICE_LABEL.lt100], ['100-200', PRICE_LABEL['100-200']], ['gt200', PRICE_LABEL.gt200]];
