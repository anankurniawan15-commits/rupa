import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

/* ---------- bentuk data JSON di lib/data ---------- */
interface ShopJson { name: string; city: string; desc: string; bank: string; acct: string; holder: string; status?: string; note?: string }
interface AccountJson { id: string; name: string; email: string; phone?: string; pass: string; role?: string; status?: string; joined?: string; shop: ShopJson | null }
interface SellerJson { name: string; city: string; rating: number; nrev: number; initials: string; resp: string; accepts: string }
interface ProductJson {
  id: string; title: string; price: number; seller: string; cat: string; type: string; mats?: string[]; matShort?: string; cond: string;
  origin?: string; originShort?: string; made?: string; finished?: string; comp?: string; dims?: string; care?: string; note?: string;
  stock: number; sold?: number; rating?: number; nrev?: number; date?: number; img?: string | null; gallery?: string[]; ph?: string | null; uses?: string[]; kw?: string;
}
interface ReviewJson { n: string; d: string; s: number; t: string }
interface AddressJson { id: string; label: string; text: string; main?: boolean }
interface SavedJson { id: string; title: string; date: string; scen: string }
interface BuyerOrderJson { id: string; date: string; seller: string; items: { id: string; qty: number }[]; ship: number; status: string; note?: string; resi?: string; reviewed?: boolean }
interface BuyerJson {
  profile: { name: string; email: string; phone: string; city: string; bio: string; addresses: AddressJson[]; savedAnalyses: SavedJson[] };
  orders: BuyerOrderJson[];
}
interface DashJson {
  listings: { id: string; title: string; price: number; stock: number; status: string; views?: number; img?: string | null; ph?: string | null }[];
  sellerOrders: { id: string; buyer: string; items: string; total: number; status: string; date: string; resi?: string }[];
  reviews: { n: string; s: number; t: string; p?: string; reply?: string }[];
}
interface AdminJson {
  reports: { id: string; pid: string; reason: string; reporter: string; date: string; detail: string; status: string }[];
  disputes: { id: string; order: string; buyer: string; seller: string; date: string; reason: string; detail: string; amount: number; status: string; decision?: string }[];
}

function readJson<T>(relPath: string): T {
  const fullPath = path.join(process.cwd(), 'lib/data', relPath);
  return JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as T;
}

/** Status SellerOrder yang setara dengan status Order pembeli (lihat lib/server/order.ts). */
const sellerStatusOf = (s: string) => (s === 'menunggu' ? 'baru' : s);

async function main() {
  console.log('Seeding database...');

  const accountsData = readJson<{ accounts: AccountJson[] }>('accounts-demo.json').accounts;
  const productsData = readJson<ProductJson[]>('products.json');
  const sellersData = readJson<Record<string, SellerJson>>('sellers.json');
  const reviewsData = readJson<Record<string, ReviewJson[]>>('reviews.json');
  const adminData = readJson<AdminJson>('admin.json');
  const buyerData = readJson<BuyerJson>('buyer.json');
  const dashData = readJson<DashJson>('seller-dashboard.json');

  // 1. Bersihkan (urut dari tabel anak ke induk)
  await prisma.chatMessage.deleteMany({});
  await prisma.cartItem.deleteMany({});
  await prisma.wishlistItem.deleteMany({});
  await prisma.dispute.deleteMany({});
  await prisma.report.deleteMany({});
  await prisma.review.deleteMany({});
  await prisma.orderItem.deleteMany({});
  await prisma.order.deleteMany({});
  await prisma.payment.deleteMany({});
  await prisma.sellerOrder.deleteMany({});
  await prisma.listing.deleteMany({});
  await prisma.product.deleteMany({});
  await prisma.savedAnalysis.deleteMany({});
  await prisma.address.deleteMany({});
  await prisma.buyerProfile.deleteMany({});
  await prisma.sellerProfile.deleteMany({});
  await prisma.user.deleteMany({});

  // 2. Penjual katalog (sellers.json) sebagai User + SellerProfile terverifikasi, supaya
  //    Product.sellerId / SellerOrder.ownerId menunjuk ke User yang ada.
  //    Akun ini tidak bisa dipakai masuk: kata sandinya acak dan tidak dicatat di mana pun.
  const takenShopNames = new Set<string>();
  for (const [id, s] of Object.entries(sellersData)) {
    await prisma.user.create({
      data: {
        id,
        name: s.name,
        email: `${id}@penjual.rupa.test`,
        password: bcrypt.hashSync(randomBytes(32).toString('hex'), 10),
        role: 'user',
        status: 'aktif',
        joined: '2025',
        shop: {
          create: {
            name: s.name,
            city: s.city,
            desc: `Kreator upcycle. Menerima ${s.accepts}.`,
            bank: 'BCA',
            acct: '0000000000',
            holder: s.name,
            status: 'verified',
            rating: s.rating,
            nrev: s.nrev,
            resp: s.resp,
            accepts: s.accepts,
          },
        },
      },
    });
    takenShopNames.add(s.name.toLowerCase());
  }
  console.log(`Seeded ${Object.keys(sellersData).length} catalog sellers.`);

  // 3. Akun demo
  for (const acc of accountsData) {
    const user = await prisma.user.create({
      data: {
        id: acc.id,
        name: acc.name,
        email: acc.email.toLowerCase(),
        phone: acc.phone || '',
        password: bcrypt.hashSync(acc.pass, 10),
        role: acc.role || 'user',
        status: acc.status || 'aktif',
        joined: acc.joined || 'Oktober 2026',
      },
    });

    if (acc.shop) {
      // SellerProfile.name unik: bila bentrok dengan penjual katalog (mis. "Studio Tambal"), beri akhiran.
      let shopName = acc.shop.name;
      if (takenShopNames.has(shopName.toLowerCase())) shopName = `${shopName} (${acc.name.split(' ')[0]})`;
      takenShopNames.add(shopName.toLowerCase());
      const stats = sellersData[acc.id];
      await prisma.sellerProfile.create({
        data: {
          userId: user.id,
          name: shopName,
          city: acc.shop.city,
          desc: acc.shop.desc,
          bank: acc.shop.bank,
          acct: acc.shop.acct,
          holder: acc.shop.holder,
          status: acc.shop.status || 'pending',
          note: acc.shop.note || '',
          rating: stats?.rating ?? 0,
          nrev: stats?.nrev ?? 0,
          resp: stats?.resp ?? '± 1 jam',
          accepts: stats?.accepts ?? '',
        },
      });
    }

    if (acc.id === 'dinda') {
      const p = buyerData.profile;
      const bp = await prisma.buyerProfile.create({
        data: { userId: user.id, city: p.city || 'Bandung', bio: p.bio || '', notifOrder: true, notifChat: true, notifSortir: true, notifPromo: false, delPhoto: true, personal: true },
      });
      for (const addr of p.addresses || []) {
        await prisma.address.create({ data: { id: addr.id, buyerProfileId: bp.id, label: addr.label, text: addr.text, main: addr.main || false } });
      }
      for (const sv of p.savedAnalyses || []) {
        await prisma.savedAnalysis.create({ data: { id: sv.id, buyerProfileId: bp.id, title: sv.title, date: sv.date, scen: sv.scen } });
      }
    } else if (acc.role !== 'admin') {
      await prisma.buyerProfile.create({ data: { userId: user.id, city: acc.shop?.city || 'Bandung' } });
    }
  }
  console.log(`Seeded ${accountsData.length} demo accounts.`);

  // 4. Produk + ulasan
  for (const p of productsData) {
    await prisma.product.create({
      data: {
        id: p.id,
        title: p.title,
        price: p.price,
        sellerId: p.seller,
        cat: p.cat,
        type: p.type,
        mats: JSON.stringify(p.mats || []),
        matShort: p.matShort || '',
        cond: p.cond,
        origin: p.origin || '',
        originShort: p.originShort || '',
        made: p.made || '',
        finished: p.finished || '',
        comp: p.comp || '',
        dims: p.dims || '',
        care: p.care || '',
        note: p.note || '',
        stock: p.stock,
        sold: p.sold || 0,
        rating: p.rating || 0,
        nrev: p.nrev || 0,
        date: p.date || 1,
        img: p.img || null,
        gallery: JSON.stringify(p.gallery || []),
        ph: p.ph || null,
        uses: JSON.stringify(p.uses || []),
        kw: p.kw || '',
        hidden: false,
      },
    });
    for (const r of reviewsData[p.id] || []) {
      await prisma.review.create({ data: { productId: p.id, sellerId: p.seller, authorName: r.n, rating: r.s, text: r.t, date: r.d, productTitle: p.title } });
    }
  }
  console.log(`Seeded ${productsData.length} products.`);

  // 5. Pesanan contoh milik dinda (buyer.json) + pasangan SellerOrder di toko penjualnya
  const productById = new Map(productsData.map((p) => [p.id, p]));
  for (const o of buyerData.orders || []) {
    const lines = o.items.map((it) => {
      const p = productById.get(it.id);
      return { productId: it.id, qty: it.qty, price: p?.price ?? 0, title: p?.title ?? it.id };
    });
    await prisma.order.create({
      data: {
        id: o.id, buyerId: 'dinda', sellerId: o.seller, date: o.date, ship: o.ship, status: o.status,
        note: o.note || null, resi: o.resi || null, reviewed: o.reviewed ?? false,
        items: { create: lines },
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: o.id, ownerId: o.seller, buyer: 'Dinda P., Bandung',
        items: lines.map((l) => `${l.title} × ${l.qty}`).join(', '),
        total: lines.reduce((a, l) => a + l.price * l.qty, 0) + o.ship,
        status: sellerStatusOf(o.status), date: o.date, resi: o.resi || null,
      },
    });
  }

  // 6. Dashboard penjual dinda (listing, pesanan masuk, ulasan)
  for (const l of dashData.listings || []) {
    await prisma.listing.create({ data: { id: l.id, ownerId: 'dinda', title: l.title, price: l.price, stock: l.stock, status: l.status, views: l.views || 0, img: l.img || null, ph: l.ph || null } });
  }
  for (const so of dashData.sellerOrders || []) {
    await prisma.sellerOrder.create({ data: { id: so.id, ownerId: 'dinda', buyer: so.buyer, items: so.items, total: so.total, status: so.status, date: so.date, resi: so.resi || null } });
  }
  for (const sr of dashData.reviews || []) {
    await prisma.review.create({ data: { sellerId: 'dinda', authorName: sr.n, rating: sr.s, text: sr.t, date: 'Okt 2026', productTitle: sr.p || '', reply: sr.reply || '' } });
  }
  console.log('Seeded seller dashboard data.');

  // 7. Moderasi admin
  for (const r of adminData.reports || []) {
    await prisma.report.create({ data: { id: r.id, pid: r.pid, reason: r.reason, reporter: r.reporter, date: r.date, detail: r.detail, status: r.status } });
    if (r.status === 'down') await prisma.product.updateMany({ where: { id: r.pid }, data: { hidden: true } });
  }
  for (const d of adminData.disputes || []) {
    await prisma.dispute.create({
      data: { id: d.id, orderId: d.order, buyer: d.buyer, seller: d.seller, date: d.date, reason: d.reason, detail: d.detail, amount: d.amount, status: d.status, decision: d.decision || '' },
    });
  }
  console.log('Seeded admin moderation data.');

  // 8. Thread chat awal milik dinda
  await prisma.chatMessage.create({ data: { userId: 'dinda', threadKey: 'laras', from: 'them', text: 'Halo! Ada yang bisa dibantu soal produknya?', time: 'Kemarin' } });

  console.log('Seeding completed.');
}

main()
  .catch((e) => {
    console.error('Seeding error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
