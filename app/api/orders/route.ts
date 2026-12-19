import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { BANKS, TODAY, VA_PREFIX, WALLETS } from '@/lib/data';
import { addressSchema } from '@/lib/validation';
import { shipOptionFor } from '@/lib/shipping';
import { ApiError, fail, handleError, parseBody } from '@/lib/server/http';
import { orderBaseId, paymentId as newPaymentId, randomDigits } from '@/lib/server/ids';
import { formatOrder, formatPayment, formatSellerOrder } from '@/lib/server/order';
import { requireUser } from '@/lib/server/session';
import type { Order } from '@/types/order';
import type { Payment } from '@/types/payment';

/** Pembeli: pesanan miliknya. `?role=seller`: pesanan masuk untuk tokonya. Tanpa sesi → 401. */
export async function GET(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    if (req.nextUrl.searchParams.get('role') === 'seller') {
      const rows = await prisma.sellerOrder.findMany({ where: { ownerId: session.uid }, orderBy: { createdAt: 'desc' } });
      return NextResponse.json({ ok: true, sellerOrders: rows.map(formatSellerOrder) });
    }
    const rows = await prisma.order.findMany({
      where: { buyerId: session.uid },
      include: { items: { select: { productId: true, qty: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json({ ok: true, orders: rows.map(formatOrder) });
  } catch (error) {
    return handleError('orders:get', error, 'Gagal mengambil pesanan');
  }
}

const itemSchema = z.object({
  p: z.object({ id: z.string().min(1).max(64) }),
  qty: z.number().int('Jumlah barang tidak valid.').min(1, 'Jumlah barang minimal 1.').max(99, 'Jumlah barang maksimal 99.'),
});
const groupSchema = z.object({
  sid: z.string().min(1).max(64),
  items: z.array(itemSchema).min(1).max(50),
});
const formSchema = addressSchema.extend({
  name: z.string().trim().min(1, 'Nama penerima wajib diisi.').max(80),
  addr: z.string().trim().min(15, 'Tulis alamat lengkap: jalan, nomor, RT/RW, kelurahan.').max(300),
  city: z.string().trim().min(1).max(60),
  ship: z.record(z.string(), z.enum(['reg', 'exp'])).optional().default({}),
  pay: z.enum(['va', 'ewallet', 'qris', 'cod'], 'Pilih metode pembayaran.'),
  bank: z.string().max(40).optional().default(''),
  wallet: z.string().max(40).optional().default(''),
});
const bodySchema = z.object({
  groups: z.array(groupSchema, 'Data pesanan tidak lengkap').min(1, 'Data pesanan tidak lengkap').max(20),
  checkoutForm: formSchema,
});

const GROUP_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Buat satu pesanan per penjual + satu tagihan (non-COD). Harga, ongkir, dan penjual dihitung ulang dari DB. */
export async function POST(req: NextRequest) {
  const session = await requireUser(req);
  if (session instanceof NextResponse) return session;
  try {
    const body = await parseBody(req, bodySchema);
    if (body instanceof NextResponse) return body;
    const { groups, checkoutForm: form } = body;
    const buyerId = session.uid;

    const cod = form.pay === 'cod';
    if (cod && groups.length > 1) return fail(400, 'COD hanya untuk pesanan dari satu penjual.');
    if (form.pay === 'va' && !BANKS.includes(form.bank)) return fail(400, 'Pilih bank untuk virtual account.');
    if (form.pay === 'ewallet' && !WALLETS.includes(form.wallet)) return fail(400, 'Pilih e-wallet yang kamu pakai.');

    const now = Date.now();
    const baseId = orderBaseId(new Date(now));

    const result = await prisma.$transaction(async (tx) => {
      const orders: Order[] = [];
      let totalAmount = 0;

      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        const orderId = `${baseId}-${GROUP_LETTERS[i]}`;

        const seller = await tx.sellerProfile.findUnique({ where: { userId: g.sid }, select: { city: true } });
        if (!seller) throw new ApiError(400, 'Penjual tidak ditemukan.');
        if (g.sid === buyerId) throw new ApiError(400, 'Kamu tidak bisa membeli produk dari tokomu sendiri.');

        let subtotal = 0;
        const lines: { productId: string; qty: number; price: number; title: string }[] = [];
        for (const it of g.items) {
          const product = await tx.product.findUnique({ where: { id: it.p.id }, select: { id: true, title: true, price: true, sellerId: true, hidden: true } });
          if (!product || product.hidden || product.sellerId !== g.sid) throw new ApiError(400, 'Produk tidak tersedia.');
          // Atomik: hanya berkurang bila stok masih cukup.
          const dec = await tx.product.updateMany({
            where: { id: product.id, stock: { gte: it.qty }, hidden: false },
            data: { stock: { decrement: it.qty }, sold: { increment: it.qty } },
          });
          if (dec.count === 0) throw new ApiError(409, `Stok untuk produk ${product.title} tidak mencukupi.`);
          // Produk dari listing penjual: stok di dashboard ikut berkurang.
          await tx.listing.updateMany({ where: { id: product.id, stock: { gte: it.qty } }, data: { stock: { decrement: it.qty } } });
          subtotal += product.price * it.qty;
          lines.push({ productId: product.id, qty: it.qty, price: product.price, title: product.title });
        }

        const ship = shipOptionFor(seller.city, form.city, form.ship[g.sid]).cost;
        const total = subtotal + ship;
        totalAmount += total;

        const created = await tx.order.create({
          data: {
            id: orderId,
            buyerId,
            sellerId: g.sid,
            date: TODAY,
            ship,
            status: cod ? 'dikemas' : 'menunggu',
            note: cod ? 'Bayar di tempat (COD): siapkan uang tunai saat kurir tiba.' : '',
            items: { create: lines },
          },
          include: { items: { select: { productId: true, qty: true } } },
        });

        await tx.sellerOrder.create({
          data: {
            id: orderId,
            ownerId: g.sid,
            buyer: `${form.name}, ${form.city}`,
            items: lines.map((l) => `${l.title} × ${l.qty}`).join(', '),
            total,
            status: 'baru',
            date: TODAY,
          },
        });

        orders.push(formatOrder(created));
      }

      let payment: Payment | null = null;
      if (!cod) {
        const method = form.pay as Payment['method'];
        const bank = method === 'va' ? form.bank : '';
        const wallet = method === 'ewallet' ? form.wallet : '';
        let va = '';
        if (method === 'va') {
          const prefix = VA_PREFIX[bank] || '8800';
          va = prefix + randomDigits(16 - prefix.length);
        }
        const deadline = now + (method === 'va' ? 24 * 3600 * 1000 : 30 * 60 * 1000);
        const row = await tx.payment.create({
          data: {
            id: newPaymentId(),
            amount: totalAmount,
            method,
            bank,
            wallet,
            va,
            createdAt: String(now),
            deadline: String(deadline),
            status: 'pending',
            orders: { connect: orders.map((o) => ({ id: o.id })) },
          },
        });
        payment = formatPayment(row, orders.map((o) => o.id));
      }

      return { orders, payment };
    });

    return NextResponse.json({ ok: true, orders: result.orders, payment: result.payment });
  } catch (error) {
    return handleError('orders:post', error, 'Gagal membuat pesanan');
  }
}
