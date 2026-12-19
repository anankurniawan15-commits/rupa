import 'server-only';
import type { Prisma } from '@prisma/client';
import type { Order, OrderStatus, SellerOrder, SellerOrderStatus } from '@/types/order';
import type { Payment, PaymentStatus } from '@/types/payment';

type Tx = Prisma.TransactionClient;

/**
 * Status pesanan pembeli (Order) ⇄ pesanan masuk penjual (SellerOrder, id sama):
 *  - dibuat non-COD : Order "menunggu"  · SellerOrder "baru" (penjual belum boleh mengemas)
 *  - dibayar / COD  : Order "dikemas"   · SellerOrder "baru"  → penjual "Terima dan kemas"
 *  - penjual kemas  : Order "dikemas"   · SellerOrder "dikemas"
 *  - penjual kirim  : Order "dikirim"   · SellerOrder "dikirim" (+ resi di keduanya)
 *  - pembeli terima : Order "selesai"   · SellerOrder "selesai"
 *  - batal/kedaluwarsa: Order "dibatalkan" · SellerOrder "dibatalkan" (status tambahan khusus server)
 */
export const SELLER_CANCELLED = 'dibatalkan';

export function formatOrder(o: {
  id: string; date: string; sellerId: string; buyerId: string; ship: number; status: string;
  note: string | null; resi: string | null; reviewed: boolean; items: { productId: string; qty: number }[];
}): Order {
  return {
    id: o.id,
    date: o.date,
    seller: o.sellerId,
    buyer: o.buyerId,
    ship: o.ship,
    status: o.status as OrderStatus,
    note: o.note || undefined,
    resi: o.resi || undefined,
    reviewed: o.reviewed,
    items: o.items.map((it) => ({ id: it.productId, qty: it.qty })),
  };
}

export function formatSellerOrder(o: { id: string; ownerId: string; buyer: string; items: string; total: number; status: string; date: string; resi: string | null }): SellerOrder {
  return { id: o.id, owner: o.ownerId, buyer: o.buyer, items: o.items, total: o.total, status: o.status as SellerOrderStatus, date: o.date, resi: o.resi || undefined };
}

export function formatPayment(p: { id: string; amount: number; method: string; bank: string; wallet: string; va: string; createdAt: string; deadline: string; status: string }, orderIds: string[]): Payment {
  return {
    id: p.id,
    orderIds,
    amount: p.amount,
    method: p.method as Payment['method'],
    bank: p.bank,
    wallet: p.wallet,
    va: p.va,
    createdAt: Number(p.createdAt),
    deadline: Number(p.deadline),
    status: p.status as PaymentStatus,
  };
}

/** Kembalikan stok & kurangi "terjual" untuk item pesanan yang dibatalkan. Panggil sekali per transisi. */
export async function restoreStock(tx: Tx, items: { productId: string; qty: number }[]): Promise<void> {
  for (const it of items) {
    await tx.product.update({ where: { id: it.productId }, data: { stock: { increment: it.qty }, sold: { decrement: it.qty } } });
    await tx.listing.updateMany({ where: { id: it.productId }, data: { stock: { increment: it.qty } } });
  }
}
