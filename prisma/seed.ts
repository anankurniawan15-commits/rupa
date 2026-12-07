import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

function readJson<T>(relPath: string): T {
  const fullPath = path.join(process.cwd(), 'lib/data', relPath);
  const content = fs.readFileSync(fullPath, 'utf-8');
  return JSON.parse(content) as T;
}

async function main() {
  console.log('🌱 Starting database seeding...');

  // 1. Load data
  const accountsData = readJson<{ accounts: any[] }>('accounts-demo.json').accounts;
  const productsData = readJson<any[]>('products.json');
  const sellersData = readJson<Record<string, any>>('sellers.json');
  const reviewsData = readJson<Record<string, any[]>>('reviews.json');
  const adminData = readJson<{ reports: any[]; disputes: any[] }>('admin.json');
  const buyerData = readJson<any>('buyer.json');
  const dashData = readJson<{ listings: any[]; orders: any[]; reviews: any[] }>('seller-dashboard.json');

  // 2. Clean up existing records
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

  console.log('🧹 Cleaned existing data.');

  // 3. Seed Users & Profiles
  for (const acc of accountsData) {
    const hashedPassword = bcrypt.hashSync(acc.pass, 10);
    const user = await prisma.user.create({
      data: {
        id: acc.id,
        name: acc.name,
        email: acc.email.toLowerCase(),
        phone: acc.phone || '',
        password: hashedPassword,
        role: acc.role || 'user',
        status: acc.status || 'aktif',
        joined: acc.joined || 'Oktober 2026',
      },
    });

    if (acc.shop) {
      await prisma.sellerProfile.create({
        data: {
          userId: user.id,
          name: acc.shop.name,
          city: acc.shop.city,
          desc: acc.shop.desc,
          bank: acc.shop.bank,
          acct: acc.shop.acct,
          holder: acc.shop.holder,
          status: acc.shop.status || 'pending',
          note: acc.shop.note || '',
          rating: sellersData[acc.id]?.rating || 4.8,
          nrev: sellersData[acc.id]?.nrev || 61,
          resp: sellersData[acc.id]?.resp || '± 1 jam',
          accepts: sellersData[acc.id]?.accepts || 'denim, tekstil',
        },
      });
    }

    if (acc.id === 'dinda') {
      const bp = await prisma.buyerProfile.create({
        data: {
          userId: user.id,
          city: buyerData.city || 'Bandung',
          bio: buyerData.bio || '',
          notifOrder: buyerData.notif?.order ?? true,
          notifChat: buyerData.notif?.chat ?? true,
          notifSortir: buyerData.notif?.sortir ?? true,
          notifPromo: buyerData.notif?.promo ?? false,
          delPhoto: buyerData.privacy?.delPhoto ?? false,
          personal: buyerData.privacy?.personal ?? true,
        },
      });

      if (buyerData.addresses) {
        for (const addr of buyerData.addresses) {
          await prisma.address.create({
            data: {
              id: addr.id,
              buyerProfileId: bp.id,
              label: addr.label,
              text: addr.text,
              main: addr.main || false,
            },
          });
        }
      }

      if (buyerData.saved) {
        for (const sv of buyerData.saved) {
          await prisma.savedAnalysis.create({
            data: {
              id: sv.id,
              buyerProfileId: bp.id,
              title: sv.title,
              date: sv.date,
              scen: sv.scen,
            },
          });
        }
      }
    }
  }
  console.log(`👤 Seeded ${accountsData.length} users and profiles.`);

  // 4. Seed Products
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

    // Reviews for product
    const pReviews = reviewsData[p.id] || [];
    for (const r of pReviews) {
      await prisma.review.create({
        data: {
          productId: p.id,
          authorName: r.n,
          rating: r.s,
          text: r.t,
          date: r.d,
        },
      });
    }
  }
  console.log(`📦 Seeded ${productsData.length} products with reviews.`);

  // 5. Seed Seller Dashboard data (Listings, Orders, Reviews)
  if (dashData.listings) {
    for (const l of dashData.listings) {
      await prisma.listing.create({
        data: {
          id: l.id,
          ownerId: 'dinda',
          title: l.title,
          price: l.price,
          stock: l.stock,
          status: l.status,
          views: l.views || 0,
          img: l.img || null,
          ph: l.ph || null,
        },
      });
    }
  }

  if (dashData.orders) {
    for (const so of dashData.orders) {
      await prisma.sellerOrder.create({
        data: {
          id: so.id,
          ownerId: 'dinda',
          buyer: so.buyer,
          items: so.items,
          total: so.total,
          status: so.status,
          date: so.date,
          resi: so.resi || null,
        },
      });
    }
  }

  if (dashData.reviews) {
    for (const sr of dashData.reviews) {
      await prisma.review.create({
        data: {
          sellerId: 'dinda',
          authorName: sr.n,
          rating: sr.s,
          text: sr.t,
          date: 'Okt 2026',
          productTitle: sr.p || '',
          reply: sr.reply || '',
        },
      });
    }
  }
  console.log('📊 Seeded seller dashboard data.');

  // 6. Seed Admin Reports and Disputes
  if (adminData.reports) {
    for (const r of adminData.reports) {
      await prisma.report.create({
        data: {
          id: r.id,
          pid: r.pid,
          reason: r.reason,
          reporter: r.reporter,
          date: r.date,
          detail: r.detail,
          status: r.status,
        },
      });
    }
  }

  if (adminData.disputes) {
    for (const d of adminData.disputes) {
      await prisma.dispute.create({
        data: {
          id: d.id,
          orderId: d.order,
          buyer: d.buyer,
          seller: d.seller,
          date: d.date,
          reason: d.reason,
          detail: d.detail,
          amount: d.amount,
          status: d.status,
          decision: d.decision || '',
        },
      });
    }
  }
  console.log('🛡️ Seeded admin moderation data.');

  // 7. Seed initial thread
  await prisma.chatMessage.create({
    data: {
      threadKey: 'laras',
      from: 'them',
      text: 'Halo! Ada yang bisa dibantu soal produknya?',
      time: 'Kemarin',
    },
  });

  console.log('✅ Seeding completed successfully!');
}

main()
  .catch((e) => {
    console.error('❌ Seeding error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
