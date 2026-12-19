'use client';
/**
 * CheckoutService — ongkir simulasi, validasi, dan pembuatan pesanan.
 * Terhubung ke Route Handler POST /api/orders (database SQLite).
 */
import { BANKS, CITIES, TODAY, WALLETS } from '@/lib/data';
import { shipOptions } from '@/lib/shipping';
import { toast } from '@/lib/store/toast';
import { dbPatch } from '@/lib/store/db';
import { addressSchema, fieldErrors } from '@/lib/validation';
import { delay } from './util';
import { cartService, type CartGroup } from './cart.service';
import { paymentService } from './payment.service';
import { orderTotal } from './order.service';
import type { CheckoutForm, Order, PayMethod, ShipOption } from '@/types/order';
import type { Payment } from '@/types/payment';

export { BANKS, WALLETS, shipOptions };

/** Pilihan kota di form alamat checkout (urut abjad seperti prototipe). */
export const CHECKOUT_CITIES: string[] = [...CITIES].sort();

export function shipFor(g: CartGroup, form: Pick<CheckoutForm, 'city' | 'ship'>): ShipOption {
  return shipOptions(g.seller.city, form.city).find((o) => o.id === (form.ship[g.sid] || 'reg'))!;
}

export const calcShipping = (groups: CartGroup[], form: Pick<CheckoutForm, 'city' | 'ship'>) => groups.reduce((a, g) => a + shipFor(g, form).cost, 0);

export const PAY_OPTIONS = (multiSeller: boolean): { id: PayMethod; label: string; desc: string; disabled: boolean }[] => [
  { id: 'va', label: 'Transfer virtual account', desc: 'BCA, BNI, BRI, Mandiri, atau Permata', disabled: false },
  { id: 'ewallet', label: 'E-wallet', desc: 'GoPay, OVO, DANA, atau ShopeePay', disabled: false },
  { id: 'qris', label: 'QRIS', desc: 'Pindai kode QR dari aplikasi bank atau e-wallet apa pun', disabled: false },
  { id: 'cod', label: 'Bayar di tempat (COD)', desc: multiSeller ? 'Tidak tersedia untuk pesanan dari lebih dari satu penjual' : 'Bayar tunai ke kurir saat paket tiba', disabled: multiSeller },
];

/** Pesanan ditolak server karena data (bukan gangguan jaringan) — tidak boleh di-fallback ke lokal. */
class OrderRejected extends Error {}

export const CHECKOUT_STEPS = ['Pengiriman', 'Pembayaran', 'Tinjau dan bayar'];

export function validateStep(step: number, c: CheckoutForm): Record<string, string> {
  if (step === 1) return fieldErrors(addressSchema.safeParse(c));
  const e: Record<string, string> = {};
  if (step === 2 && !c.pay) e.pay = 'Pilih metode pembayaran.';
  else if (step === 2 && c.pay === 'va' && !c.bank) e.pay = 'Pilih bank untuk virtual account.';
  else if (step === 2 && c.pay === 'ewallet' && !c.wallet) e.pay = 'Pilih e-wallet yang kamu pakai.';
  if (step === 3 && !c.agree) e.agree = 'Centang persetujuan terlebih dahulu.';
  return e;
}

export const checkoutInit = (name = 'Dinda Pratiwi', phone = '0812 3456 7890'): CheckoutForm => ({
  name, phone, addr: 'Jl. Cihampelas No. 21, RT 02/RW 05, Kel. Cipaganti, Kec. Coblong', city: 'Bandung', zip: '40131', ship: {}, pay: '', bank: '', wallet: '', agree: false,
});

export const checkoutService = {
  calcShipping,
  /**
   * Buat satu pesanan per penjual. Non-COD → satu tagihan untuk semua paket.
   * COD → pesanan langsung "Dikemas penjual".
   */
  async placeOrder(groups: CartGroup[], c: CheckoutForm, buyerId: string): Promise<{ orders: Order[]; payment: Payment | null }> {
    try {
      // Server menghitung ulang harga, ongkir, dan penjual dari DB; pembeli diambil dari sesi.
      const payload = {
        groups: groups.map((g) => ({ sid: g.sid, items: g.items.map((it) => ({ p: { id: it.p.id }, qty: it.qty })) })),
        checkoutForm: c,
      };
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        const orders: Order[] = data.orders;
        const payment: Payment | null = data.payment;
        const ids = orders.map((o) => o.id);
        dbPatch((s) => ({ orders: [...orders, ...s.orders] }));
        if (payment) dbPatch((s) => ({ payments: [payment, ...s.payments.filter((p) => p.id !== payment.id)] }));
        await cartService.clear();
        if (c.pay === 'cod') {
          dbPatch(() => ({ lastSuccess: { title: 'Pesanan dibuat', text: 'Bayar tunai ke kurir saat paket tiba. Penjual sudah diberi tahu dan mulai mengemas pesananmu.', orderIds: ids } }));
          return { orders, payment: null };
        }
        return { orders, payment };
      }
      // Ditolak server karena data (stok habis, produk tidak tersedia, dst.) → tampilkan, jangan buat pesanan lokal.
      if (res.status === 400 || res.status === 409) {
        toast(data.error || 'Pesanan belum bisa dibuat. Periksa keranjangmu.', { kind: 'warn' });
        throw new OrderRejected(data.error || 'order-rejected');
      }
    } catch (e) {
      if (e instanceof OrderRejected) throw e;
      // Fallback lokal jika terjadi gangguan jaringan
    }

    await delay(1300);
    const base = 'UPL-2610-0' + (500 + Math.floor(Math.random() * 400));
    const cod = c.pay === 'cod';
    const made: Order[] = groups.map((g, i) => ({
      id: base + '-' + String.fromCharCode(65 + i), date: TODAY, seller: g.sid, buyer: buyerId,
      items: g.items.map((it) => ({ id: it.p.id, qty: it.qty })), ship: shipFor(g, c).cost,
      status: cod ? 'dikemas' : 'menunggu', note: cod ? 'Bayar di tempat (COD): siapkan uang tunai saat kurir tiba.' : '',
    }));
    const ids = made.map((o) => o.id);
    dbPatch((s) => ({ orders: [...made, ...s.orders] }));
    await cartService.clear();
    if (cod) {
      dbPatch(() => ({ lastSuccess: { title: 'Pesanan dibuat', text: 'Bayar tunai ke kurir saat paket tiba. Penjual sudah diberi tahu dan mulai mengemas pesananmu.', orderIds: ids } }));
      return { orders: made, payment: null };
    }
    const payment = await paymentService.createCharge(ids, made.reduce((a, o) => a + orderTotal(o), 0), c.pay as Exclude<PayMethod, 'cod'>, c.bank, c.wallet);
    return { orders: made, payment };
  },
};
