import 'server-only';
import { z } from 'zod';
import type { Listing as ListingRow } from '@prisma/client';
import type { Listing, ListingStatus, PlaceholderKind } from '@/types/product';

export const LISTING_ID_RE = /^L[0-9]{1,24}$/;
export const listingStatus = z.enum(['aktif', 'dijeda', 'habis', 'draf'], 'Status listing tidak valid.');
export const phKind = z.enum(['wood', 'plastic', 'textile', 'rubber', 'metal', 'screen']);

export const listingFields = {
  title: z.string().trim().min(1, 'Judul wajib diisi.').max(120, 'Judul maksimal 120 karakter.'),
  price: z.number().int().min(1000, 'Harga minimal Rp1.000.').max(100_000_000),
  stock: z.number().int().min(0).max(9999),
  img: z.string().max(5000).nullable().optional(),
  ph: phKind.nullable().optional(),
};

export const toListing = (l: ListingRow): Listing => ({
  id: l.id,
  title: l.title,
  price: l.price,
  stock: l.stock,
  status: l.status as ListingStatus,
  views: l.views,
  img: l.img,
  ph: (l.ph as PlaceholderKind | null) ?? null,
  owner: l.ownerId,
});
