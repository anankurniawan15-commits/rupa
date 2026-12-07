import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { Order, OrderStatus } from '@/types/order';
import type { Payment } from '@/types/payment';

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const buyerId = sp.get('buyerId') || req.cookies.get('rupa_uid')?.value;
    const sellerId = sp.get('sellerId');
    const role = sp.get('role');

    if (role === 'seller' || sellerId) {
      const sId = sellerId || buyerId;
      const sellerOrders = await prisma.sellerOrder.findMany({
        where: sId ? { ownerId: sId } : undefined,
        orderBy: { createdAt: 'desc' },
      });
      return NextResponse.json({ ok: true, sellerOrders });
    }

    if (!buyerId) {
      return NextResponse.json({ ok: false, error: 'User ID diperlukan' }, { status: 400 });
    }

    const rawOrders = await prisma.order.findMany({
      where: { buyerId },
      include: {
        items: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const orders: Order[] = rawOrders.map((o) => ({
      id: o.id,
      date: o.date,
      seller: o.sellerId,
      buyer: o.buyerId,
      ship: o.ship,
      status: o.status as OrderStatus,
      note: o.note || undefined,
      resi: o.resi || undefined,
      reviewed: o.reviewed,
      items: o.items.map((it) => ({
        id: it.productId,
        qty: it.qty,
      })),
    }));

    return NextResponse.json({ ok: true, orders });
  } catch (error) {
    console.error('Get orders error:', error);
    return NextResponse.json({ ok: false, error: 'Gagal mengambil pesanan' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { groups, checkoutForm, buyerId } = await req.json();

    if (!groups || !checkoutForm || !buyerId) {
      return NextResponse.json({ ok: false, error: 'Data pesanan tidak lengkap' }, { status: 400 });
    }

    const cod = checkoutForm.pay === 'cod';
    const baseId = 'UPL-2610-0' + (500 + Math.floor(Math.random() * 400));
    const now = Date.now();
    const today = '19 Okt 2026';

    const createdOrders: Order[] = [];
    let totalAmount = 0;

    // Use transaction to ensure stock consistency and atomic creation
    const result = await prisma.$transaction(async (tx) => {
      const orderIds: string[] = [];

      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        const orderId = `${baseId}-${String.fromCharCode(65 + i)}`;
        orderIds.push(orderId);

        let subtotal = 0;
        const itemNames: string[] = [];

        for (const item of g.items) {
          const product = await tx.product.findUnique({
            where: { id: item.p.id },
          });

          if (!product || product.stock < item.qty) {
            throw new Error(`Stok untuk produk ${product?.title || item.p.id} tidak mencukupi.`);
          }

          // Deduct stock and increment sold
          await tx.product.update({
            where: { id: item.p.id },
            data: {
              stock: { decrement: item.qty },
              sold: { increment: item.qty },
            },
          });

          subtotal += product.price * item.qty;
          itemNames.push(`${item.qty}x ${product.title}`);
        }

        const shipCost = Number(g.shipCost || 15000);
        const orderTotal = subtotal + shipCost;
        totalAmount += orderTotal;

        const dbOrder = await tx.order.create({
          data: {
            id: orderId,
            buyerId,
            sellerId: g.sid,
            date: today,
            ship: shipCost,
            status: cod ? 'dikemas' : 'menunggu',
            note: cod ? 'Bayar di tempat (COD): siapkan uang tunai saat kurir tiba.' : '',
            items: {
              create: g.items.map((it: any) => ({
                productId: it.p.id,
                qty: it.qty,
                price: it.p.price,
                title: it.p.title,
              })),
            },
          },
          include: {
            items: true,
          },
        });

        // Also create a SellerOrder for the seller dashboard
        await tx.sellerOrder.create({
          data: {
            id: orderId,
            ownerId: g.sid,
            buyer: checkoutForm.name || 'Pembeli',
            items: itemNames.join(', '),
            total: orderTotal,
            status: cod ? 'dikemas' : 'baru',
            date: today,
          },
        });

        createdOrders.push({
          id: dbOrder.id,
          date: dbOrder.date,
          seller: dbOrder.sellerId,
          buyer: dbOrder.buyerId,
          ship: dbOrder.ship,
          status: dbOrder.status as OrderStatus,
          note: dbOrder.note || undefined,
          items: dbOrder.items.map((it) => ({ id: it.productId, qty: it.qty })),
        });
      }

      let payment: Payment | null = null;

      if (!cod) {
        const paymentId = 'PAY-' + now;
        const deadline = now + (checkoutForm.pay === 'va' ? 86400000 : 1800000);
        const vaNumber = '8808 ' + String(Math.floor(100000000000 + Math.random() * 900000000000));

        await tx.payment.create({
          data: {
            id: paymentId,
            amount: totalAmount,
            method: checkoutForm.pay,
            bank: checkoutForm.bank || '',
            wallet: checkoutForm.wallet || '',
            va: vaNumber,
            createdAt: String(now),
            deadline: String(deadline),
            status: 'pending',
          },
        });

        // Link paymentId to orders
        for (const oid of orderIds) {
          await tx.order.update({
            where: { id: oid },
            data: { paymentId },
          });
        }

        payment = {
          id: paymentId,
          orderIds,
          amount: totalAmount,
          method: checkoutForm.pay,
          bank: checkoutForm.bank || '',
          wallet: checkoutForm.wallet || '',
          va: vaNumber,
          createdAt: now,
          deadline,
          status: 'pending',
        };
      }

      return { orders: createdOrders, payment };
    });

    return NextResponse.json({ ok: true, orders: result.orders, payment: result.payment });
  } catch (error: any) {
    console.error('Create order error:', error);
    return NextResponse.json({ ok: false, error: error.message || 'Gagal membuat pesanan' }, { status: 400 });
  }
}
