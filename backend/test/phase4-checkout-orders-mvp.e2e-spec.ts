import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderCheckoutChannel, OrderStatus, PaymentReviewStatus } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';

describe('Phase 4: Smart B2B Cart, Dual Checkout, Stock Concurrency & Orders State Machine (E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ownerCookie: string[];
  let customerCookie: string[];
  let tenantId: string;
  let paymentMethodId: string;
  let shippingZoneId: string;
  let variantMId: string;
  let variantLId: string;
  let initialStockM: number;
  let initialStockL: number;
  const createdOrderIds: string[] = [];

  const tenantSlug = 'moda-mayorista';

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

    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: tenantSlug } });
    tenantId = tenant.id;

    // Owner login
    const ownerLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/platform/login')
      .send({ email: 'carlos@urbanthreads.local', password: 'Owner1234!' })
      .expect(200);
    ownerCookie = ownerLogin.headers['set-cookie'] as unknown as string[];

    // Customer login
    const custLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/store/login')
      .set('x-tenant-slug', tenantSlug)
      .send({ email: 'comprador@cliente.local', password: 'Buyer1234!' })
      .expect(200);
    customerCookie = custLogin.headers['set-cookie'] as unknown as string[];

    // Fetch storefront config for paymentMethodId, shippingZoneId, and seeded Hoodie variants
    const configRes = await request(app.getHttpServer())
      .get('/api/v1/storefront/config')
      .set('x-tenant-slug', tenantSlug)
      .expect(200);

    expect(configRes.body.categories.length).toBeGreaterThanOrEqual(1);
    paymentMethodId = configRes.body.paymentMethods[0].id as string;
    shippingZoneId = configRes.body.shippingZones[0].id as string;

    const hoodie = await prisma.product.findFirstOrThrow({
      where: { tenantId, slug: 'hoodie-boxy-heavyweight-450gsm' },
      include: { variants: { orderBy: { sku: 'asc' } } },
    });
    variantMId = hoodie.variants[0].id;
    variantLId = hoodie.variants[1].id;
    initialStockM = hoodie.variants[0].stockOnHand;
    initialStockL = hoodie.variants[1].stockOnHand;

    // Clear customer cart before tests
    await request(app.getHttpServer())
      .delete('/api/v1/cart')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .expect(200);
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    // Restore original seeded stock so repeated test runs stay clean
    await prisma.productVariant.update({
      where: { id: variantMId },
      data: { stockOnHand: initialStockM, stockReserved: 0 },
    });
    await prisma.productVariant.update({
      where: { id: variantLId },
      data: { stockOnHand: initialStockL, stockReserved: 0 },
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    await app.close();
  });

  it('recalculates multi-variant B2B wholesale tiers live in cart and applies coupon', async () => {
    // 3x Variant M + 3x Variant L = 6 total hoodies -> triggers Media Docena ($33 instead of $42)!
    await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ variantId: variantMId, quantity: 3 })
      .expect(201);

    const cartRes = await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ variantId: variantLId, quantity: 3 })
      .expect(201);

    expect(cartRes.body.totalUnits).toBe(6);
    expect(cartRes.body.retailSubtotal).toBe(252);
    expect(cartRes.body.subtotal).toBe(198);
    expect(cartRes.body.wholesaleSavings).toBe(54);
    expect(
      cartRes.body.items.every(
        (i: { isWholesaleTierApplied: boolean }) => i.isWholesaleTierApplied,
      ),
    ).toBe(true);

    // Apply coupon BIENVENIDA10 (10% off 198 = 19.80 -> 178.20)
    const couponRes = await request(app.getHttpServer())
      .post('/api/v1/cart/coupon')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ code: 'BIENVENIDA10' })
      .expect(200);
    expect(couponRes.body.couponCode).toBe('BIENVENIDA10');
    expect(couponRes.body.couponDiscount).toBe(19.8);
    expect(couponRes.body.estimatedTotal).toBe(178.2);
  });

  it('executes full Manual Checkout -> stock reservation -> receipt upload/reject/approve -> SHIPPED -> DELIVERED', async () => {
    // Checkout with the 6-item B2B cart built in previous test
    const checkoutRes = await request(app.getHttpServer())
      .post('/api/v1/orders/checkout')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({
        checkoutChannel: OrderCheckoutChannel.MANUAL_PAYMENT,
        paymentMethodId,
        shippingZoneId,
        shippingAddress: {
          recipientName: 'Sofía Ramírez',
          phone: '+5491167778899',
          country: 'Argentina',
          stateProvince: 'Buenos Aires',
          city: 'CABA',
          streetLine1: 'Av. Corrientes 1234',
        },
      })
      .expect(201);

    const orderId = checkoutRes.body.id as string;
    createdOrderIds.push(orderId);
    expect(checkoutRes.body.status).toBe(OrderStatus.PENDING_PAYMENT);
    expect(checkoutRes.body.grandTotal).toBe(178.2); // Free shipping reached (>= 120)!

    // Stock reserved incremented by 3 on both variants
    const varAfterCheckout = await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantMId },
    });
    expect(varAfterCheckout.stockReserved).toBe(3);
    expect(varAfterCheckout.stockOnHand).toBe(initialStockM);

    // Buyer uploads receipt 1 -> PAYMENT_UNDER_REVIEW
    const receiptKey1 = `tenants/${tenantId}/receipt/test-blurry.jpg`;
    const upload1 = await request(app.getHttpServer())
      .post(`/api/v1/orders/${orderId}/receipts`)
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ fileKey: receiptKey1, referenceNumber: 'OP-BAD-01' })
      .expect(201);
    expect(upload1.body.status).toBe(OrderStatus.PAYMENT_UNDER_REVIEW);

    // Seller fetches detail and gets signed URL for private receipt
    const detailRes = await request(app.getHttpServer())
      .get(`/api/v1/orders/manage/${orderId}`)
      .set('Cookie', ownerCookie)
      .set('x-tenant-slug', tenantSlug)
      .expect(200);
    expect(detailRes.body.receipts[0].signedUrl).toContain('receipts-private');

    // Seller rejects receipt 1 -> returns to PENDING_PAYMENT
    const rejectRes = await request(app.getHttpServer())
      .patch(
        `/api/v1/orders/manage/${orderId}/receipts/${upload1.body.receipt.id as string}/review`,
      )
      .set('Cookie', ownerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ reviewStatus: PaymentReviewStatus.REJECTED, rejectionReason: 'Imagen borrosa' })
      .expect(200);
    expect(rejectRes.body.status).toBe(OrderStatus.PENDING_PAYMENT);

    // Buyer uploads valid receipt 2 -> Seller approves -> stockOnHand deducted & stockReserved released!
    const receiptKey2 = `tenants/${tenantId}/receipt/test-valid.pdf`;
    const upload2 = await request(app.getHttpServer())
      .post(`/api/v1/orders/${orderId}/receipts`)
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ fileKey: receiptKey2, referenceNumber: 'OP-OK-02' })
      .expect(201);

    const approveRes = await request(app.getHttpServer())
      .patch(
        `/api/v1/orders/manage/${orderId}/receipts/${upload2.body.receipt.id as string}/review`,
      )
      .set('Cookie', ownerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ reviewStatus: PaymentReviewStatus.APPROVED })
      .expect(200);
    expect(approveRes.body.status).toBe(OrderStatus.PAYMENT_VERIFIED);

    const varAfterApprove = await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantMId },
    });
    expect(varAfterApprove.stockOnHand).toBe(initialStockM - 3);
    expect(varAfterApprove.stockReserved).toBe(0);

    // State machine: PAYMENT_VERIFIED -> PREPARING -> SHIPPED (with tracking) -> DELIVERED
    await request(app.getHttpServer())
      .patch(`/api/v1/orders/manage/${orderId}/status`)
      .set('Cookie', ownerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ status: OrderStatus.PREPARING })
      .expect(200);

    const shippedRes = await request(app.getHttpServer())
      .patch(`/api/v1/orders/manage/${orderId}/status`)
      .set('Cookie', ownerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({
        status: OrderStatus.SHIPPED,
        carrierName: 'Andreani',
        trackingCode: 'AND-998877',
        trackingUrl: 'https://seguimiento.andreani.com/AND-998877',
      })
      .expect(200);
    expect(shippedRes.body.trackingCode).toBe('AND-998877');

    await request(app.getHttpServer())
      .patch(`/api/v1/orders/manage/${orderId}/status`)
      .set('Cookie', ownerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ status: OrderStatus.DELIVERED })
      .expect(200);

    // Invalid transition after DELIVERED blocked (400)
    await request(app.getHttpServer())
      .patch(`/api/v1/orders/manage/${orderId}/status`)
      .set('Cookie', ownerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({ status: OrderStatus.CANCELLED })
      .expect(400);
  });

  it('executes WhatsApp B2B checkout, returns wa.me link, and auto-releases expired stock reservations', async () => {
    const guestToken = `guest-wa-${Date.now()}`;
    await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set('x-tenant-slug', tenantSlug)
      .set('x-guest-token', guestToken)
      .send({ variantId: variantMId, quantity: 2 })
      .expect(201);

    const waRes = await request(app.getHttpServer())
      .post('/api/v1/orders/checkout')
      .set('x-tenant-slug', tenantSlug)
      .set('x-guest-token', guestToken)
      .send({
        checkoutChannel: OrderCheckoutChannel.WHATSAPP_B2B,
        guestEmail: 'mayorista-guest@test.local',
        guestFullName: 'Distribuidora Sur',
      })
      .expect(201);

    const waOrderId = waRes.body.id as string;
    createdOrderIds.push(waOrderId);
    expect(waRes.body.whatsappUrl).toContain('https://wa.me/5491145550199?text=');
    expect(waRes.body.status).toBe(OrderStatus.PENDING_PAYMENT);

    // Backdate reservationExpiresAt and trigger sweep
    await prisma.order.update({
      where: { id: waOrderId },
      data: { reservationExpiresAt: new Date(Date.now() - 60_000) },
    });

    const sweepRes = await request(app.getHttpServer())
      .post('/api/v1/orders/manage/expire-reservations')
      .set('Cookie', ownerCookie)
      .set('x-tenant-slug', tenantSlug)
      .expect(200);
    expect(sweepRes.body.expiredCount).toBeGreaterThanOrEqual(1);

    const expiredOrder = await prisma.order.findUniqueOrThrow({ where: { id: waOrderId } });
    expect(expiredOrder.status).toBe(OrderStatus.CANCELLED);

    const variantAfterExpire = await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantMId },
    });
    expect(variantAfterExpire.stockReserved).toBe(0);
  });

  it('supports buyer /orders/my and /orders/my-addresses CRUD', async () => {
    const myOrdersRes = await request(app.getHttpServer())
      .get('/api/v1/orders/my')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .expect(200);
    expect(myOrdersRes.body.length).toBeGreaterThanOrEqual(1);

    const createdAddr = await request(app.getHttpServer())
      .post('/api/v1/orders/my-addresses')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .send({
        label: 'Depósito Norte',
        recipientName: 'Sofía Ramírez',
        phone: '+5491167778899',
        country: 'Argentina',
        stateProvince: 'Buenos Aires',
        city: 'Vicente López',
        streetLine1: 'Av. Maipú 1500',
        isDefault: true,
      })
      .expect(201);

    const addrList = await request(app.getHttpServer())
      .get('/api/v1/orders/my-addresses')
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .expect(200);
    expect(addrList.body.some((a: { id: string }) => a.id === createdAddr.body.id)).toBe(true);

    await request(app.getHttpServer())
      .delete(`/api/v1/orders/my-addresses/${createdAddr.body.id as string}`)
      .set('Cookie', customerCookie)
      .set('x-tenant-slug', tenantSlug)
      .expect(200);
  });
});
