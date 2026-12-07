import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { CartStatus, DiscountType, OrderCheckoutChannel, OrderStatus } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { AbandonedCartsService } from '../src/modules/abandoned-carts/abandoned-carts.service';

describe('Phase 5: Bulk CSV Importer, Abandoned Carts, Coupons, Wishlist, Verified Reviews & Reports (E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let abandonedService: AbandonedCartsService;

  let proOwnerCookie: string[];
  let starterOwnerCookie: string[];
  let customerCookie: string[];

  let proTenantId: string;
  let productId: string;
  let variantId: string;
  let initialVariantStock: number;
  let shippingZoneId: string;

  const proSlug = 'moda-mayorista';
  const starterSlug = 'electro-hogar';
  const createdOrderIds: string[] = [];
  const createdProductSlugs = ['pantalon-cargo-csv-e2e'];
  const createdCouponCodes = ['FASE5PROMO'];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    abandonedService = app.get(AbandonedCartsService);

    const proTenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: proSlug } });
    proTenantId = proTenant.id;

    // Login Pro Owner (moda-mayorista -> allowCsvImport=true, allowAbandonedCart=true)
    const proLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/platform/login')
      .send({ email: 'carlos@urbanthreads.local', password: 'Owner1234!' })
      .expect(200);
    proOwnerCookie = proLogin.headers['set-cookie'] as unknown as string[];

    // Login Starter Owner (electro-hogar -> allowCsvImport=false, allowAbandonedCart=false)
    const starterLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/platform/login')
      .send({ email: 'lucia@electrohogar.local', password: 'Owner1234!' })
      .expect(200);
    starterOwnerCookie = starterLogin.headers['set-cookie'] as unknown as string[];

    // Login Buyer on moda-mayorista
    const custLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/store/login')
      .set('x-tenant-slug', proSlug)
      .send({ email: 'comprador@cliente.local', password: 'Buyer1234!' })
      .expect(200);
    customerCookie = custLogin.headers['set-cookie'] as unknown as string[];

    const hoodie = await prisma.product.findFirstOrThrow({
      where: { tenantId: proTenantId, slug: 'hoodie-boxy-heavyweight-450gsm' },
      include: { variants: { orderBy: { sku: 'asc' } } },
    });
    productId = hoodie.id;
    variantId = hoodie.variants[0].id;
    initialVariantStock = hoodie.variants[0].stockOnHand;

    const configRes = await request(app.getHttpServer())
      .get('/api/v1/storefront/config')
      .set('x-tenant-slug', proSlug)
      .expect(200);
    shippingZoneId = configRes.body.shippingZones[0].id as string;
  });

  afterAll(async () => {
    await prisma.productReview.deleteMany({
      where: { tenantId: proTenantId, orderId: { in: createdOrderIds } },
    });
    if (createdOrderIds.length > 0) {
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    await prisma.product.deleteMany({
      where: { tenantId: proTenantId, slug: { in: createdProductSlugs } },
    });
    await prisma.coupon.deleteMany({
      where: { tenantId: proTenantId, code: { in: createdCouponCodes } },
    });
    await prisma.csvImportJob.deleteMany({ where: { tenantId: proTenantId } });
    await prisma.wishlistItem.deleteMany({ where: { tenantId: proTenantId, productId } });
    await prisma.productVariant.update({
      where: { id: variantId },
      data: { stockOnHand: initialVariantStock, stockReserved: 0 },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await app.close();
  });

  it('enforces plan feature gating: Starter store blocked (403) on CSV Import & Abandoned Carts while Pro store succeeds', async () => {
    // Starter plan (allowCsvImport=false, allowAbandonedCart=false) -> 403
    await request(app.getHttpServer())
      .get('/api/v1/csv-imports/template')
      .set('Cookie', starterOwnerCookie)
      .set('x-tenant-slug', starterSlug)
      .expect(403);

    await request(app.getHttpServer())
      .get('/api/v1/abandoned-carts/analytics')
      .set('Cookie', starterOwnerCookie)
      .set('x-tenant-slug', starterSlug)
      .expect(403);

    // Pro plan -> downloads CSV and XLSX templates cleanly
    const csvTpl = await request(app.getHttpServer())
      .get('/api/v1/csv-imports/template?format=csv')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(csvTpl.text).toContain('product_slug,product_name');

    const xlsxTpl = await request(app.getHttpServer())
      .get('/api/v1/csv-imports/template?format=xlsx')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(xlsxTpl.headers['content-type']).toContain('spreadsheetml.sheet');
  });

  it('imports products, variants and wholesale B2B tiers from CSV and generates row-by-row error CSV', async () => {
    const csvPayload = [
      'product_slug,product_name,category_slug,brand,short_description,is_wholesale_only,min_order_qty,is_featured,variant_sku,variant_title,attributes_json,retail_price,compare_at_price,stock_on_hand,low_stock_threshold,wholesale_tiers',
      'pantalon-cargo-csv-e2e,Pantalón Cargo Ripstop,pantalones-e2e,Urban Threads,Ripstop resistente,false,1,true,CARGO-E2E-M,Talla M / Verde,"{""talla"":""M"",""color"":""Verde""}",55.00,65.00,40,5,6-11:44.00:Media Docena|12+:38.00:Docena',
      'pantalon-cargo-csv-e2e,Pantalón Cargo Ripstop,pantalones-e2e,Urban Threads,Ripstop resistente,false,1,true,CARGO-E2E-BAD,Talla L / Verde,{},INVALID_PRICE,,10,5,',
    ].join('\n');

    const createRes = await request(app.getHttpServer())
      .post('/api/v1/csv-imports')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ csvContent: csvPayload, fileName: 'lote-fase5.csv' })
      .expect(201);

    const jobId = createRes.body.id as string;

    // Trigger deterministic processing in NODE_ENV=test
    const processedRes = await request(app.getHttpServer())
      .post(`/api/v1/csv-imports/${jobId}/process`)
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);

    expect(processedRes.body.status).toBe('COMPLETED');
    expect(processedRes.body.totalRows).toBe(2);
    expect(processedRes.body.processedRows).toBe(1);
    expect(processedRes.body.failedRows).toBe(1);

    // Download error report CSV
    const errCsvRes = await request(app.getHttpServer())
      .get(`/api/v1/csv-imports/${jobId}/errors.csv`)
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(errCsvRes.text).toContain('CARGO-E2E-BAD');
    expect(errCsvRes.text).toContain('retail_price inválido');

    // Confirm imported product & B2B tiers exist in Storefront
    const prodRes = await request(app.getHttpServer())
      .get('/api/v1/storefront/products/pantalon-cargo-csv-e2e')
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(prodRes.body.variants).toHaveLength(1);
    expect(prodRes.body.wholesaleTiers).toHaveLength(2);
    expect(prodRes.body.lowestWholesalePrice).toBe(38);
  });

  it('detects abandoned cart once, recovers via HMAC magic link, converts order and reports recovery KPIs', async () => {
    // Clear existing buyer cart & add 2 hoodies
    await request(app.getHttpServer())
      .delete('/api/v1/cart')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);

    const addRes = await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ variantId, quantity: 2 })
      .expect(201);

    const cartId = addRes.body.cartId as string;

    // Backdate cart lastActivityAt by 5 hours to simulate abandonment
    await prisma.cart.update({
      where: { id: cartId },
      data: {
        lastActivityAt: new Date(Date.now() - 5 * 60 * 60 * 1000),
        abandonedEmailSentAt: null,
        status: CartStatus.ACTIVE,
      },
    });

    // Run scan -> must detect and notify 1 cart
    const scan1 = await abandonedService.scanAndNotifyAbandonedCarts({
      tenantId: proTenantId,
      inactiveMinutes: 180,
    });
    expect(scan1.notified).toBeGreaterThanOrEqual(1);
    const tokenEntry = scan1.recoveryTokens.find((t) => t.cartId === cartId);
    expect(tokenEntry).toBeDefined();

    // Second scan immediately -> 0 duplicates (HU-29 CA)
    const scan2 = await request(app.getHttpServer())
      .post('/api/v1/abandoned-carts/scan')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ inactiveMinutes: 180 })
      .expect(200);
    expect(scan2.body.notified).toBe(0);

    // Recover via magic link token
    const recoverRes = await request(app.getHttpServer())
      .post('/api/v1/abandoned-carts/recover')
      .set('x-tenant-slug', proSlug)
      .send({ token: tokenEntry!.token })
      .expect(200);
    expect(recoverRes.body.recovered).toBe(true);
    expect(recoverRes.body.cart.totalUnits).toBe(2);

    // Complete WhatsApp B2B checkout on recovered cart
    const orderRes = await request(app.getHttpServer())
      .post('/api/v1/orders/checkout')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .send({
        checkoutChannel: OrderCheckoutChannel.WHATSAPP_B2B,
        shippingZoneId,
        customerNotes: 'Recuperado por email',
      })
      .expect(201);
    createdOrderIds.push(orderRes.body.id as string);

    // Verify analytics shows recovered cart and revenue
    const analyticsRes = await request(app.getHttpServer())
      .get('/api/v1/abandoned-carts/analytics')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(analyticsRes.body.emailsSent).toBeGreaterThanOrEqual(1);
    expect(analyticsRes.body.recoveredCount).toBeGreaterThanOrEqual(1);
    expect(analyticsRes.body.recoveredRevenue).toBeGreaterThan(0);

    const listRes = await request(app.getHttpServer())
      .get('/api/v1/abandoned-carts')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(
      listRes.body.items.some(
        (c: { id: string; recovered: boolean }) => c.id === cartId && c.recovered,
      ),
    ).toBe(true);
  });

  it('manages coupons CRUD, buyer wishlist, DELIVERED-only verified reviews and CSV exports', async () => {
    // 1. Coupons CRUD
    const couponRes = await request(app.getHttpServer())
      .post('/api/v1/coupons')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .send({
        code: 'fase5promo',
        discountType: DiscountType.FIXED_AMOUNT,
        value: 15,
        minPurchaseAmount: 30,
        maxUses: 50,
      })
      .expect(201);
    expect(couponRes.body.code).toBe('FASE5PROMO');
    const couponId = couponRes.body.id as string;

    await request(app.getHttpServer())
      .patch(`/api/v1/coupons/${couponId}`)
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ value: 20 })
      .expect(200);

    const couponsList = await request(app.getHttpServer())
      .get('/api/v1/coupons')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(
      couponsList.body.some(
        (c: { code: string; value: number }) => c.code === 'FASE5PROMO' && c.value === 20,
      ),
    ).toBe(true);

    // 2. Buyer Wishlist
    await request(app.getHttpServer())
      .post(`/api/v1/wishlist/${productId}`)
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);

    const wlRes = await request(app.getHttpServer())
      .get('/api/v1/wishlist')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(wlRes.body.some((item: { productId: string }) => item.productId === productId)).toBe(
      true,
    );

    // 3. Verified Reviews (must fail on PENDING_PAYMENT, pass on DELIVERED)
    const orderId = createdOrderIds[0];
    await request(app.getHttpServer())
      .post('/api/v1/reviews')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ orderId, productId, rating: 5, comment: 'Antes de entregar' })
      .expect(400);

    // Mark order DELIVERED directly for review eligibility check
    await prisma.order.update({
      where: { id: orderId },
      data: { status: OrderStatus.DELIVERED },
    });

    const eligibleRes = await request(app.getHttpServer())
      .get('/api/v1/reviews/eligible')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(
      eligibleRes.body.some(
        (e: { orderId: string; productId: string }) =>
          e.orderId === orderId && e.productId === productId,
      ),
    ).toBe(true);

    const reviewRes = await request(app.getHttpServer())
      .post('/api/v1/reviews')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ orderId, productId, rating: 5, comment: 'Excelente tela pesada 450gsm' })
      .expect(201);
    const reviewId = reviewRes.body.id as string;

    // Duplicate review rejected with 409
    await request(app.getHttpServer())
      .post('/api/v1/reviews')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ orderId, productId, rating: 4, comment: 'Duplicada' })
      .expect(409);

    // Public storefront product reviews returns rating average and review
    const publicReviews = await request(app.getHttpServer())
      .get(`/api/v1/storefront/products/${productId}/reviews`)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    expect(publicReviews.body.reviewsCount).toBeGreaterThanOrEqual(1);
    expect(publicReviews.body.averageRating).toBeGreaterThanOrEqual(1);

    // Owner moderation: hide review -> disappears from public list
    await request(app.getHttpServer())
      .patch(`/api/v1/reviews/manage/${reviewId}/visibility`)
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ isPublished: false })
      .expect(200);

    // 4. CSV Reports Export (sales, customers, catalog)
    const [salesCsv, customersCsv, catalogCsv] = await Promise.all([
      request(app.getHttpServer())
        .get('/api/v1/reports/sales.csv')
        .set('Cookie', proOwnerCookie)
        .set('x-tenant-slug', proSlug)
        .expect(200),
      request(app.getHttpServer())
        .get('/api/v1/reports/customers.csv')
        .set('Cookie', proOwnerCookie)
        .set('x-tenant-slug', proSlug)
        .expect(200),
      request(app.getHttpServer())
        .get('/api/v1/reports/catalog.csv')
        .set('Cookie', proOwnerCookie)
        .set('x-tenant-slug', proSlug)
        .expect(200),
    ]);

    expect(salesCsv.text).toContain('order_number,created_at,status');
    expect(customersCsv.text).toContain('comprador@cliente.local');
    expect(catalogCsv.text).toContain('hoodie-boxy-heavyweight-450gsm');

    // Clean up coupon via DELETE endpoint
    await request(app.getHttpServer())
      .delete(`/api/v1/coupons/${couponId}`)
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
  });
});
