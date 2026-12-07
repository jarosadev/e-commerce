import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderCheckoutChannel, StorePaymentType, TenantMemberRole } from '@prisma/client';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';

describe('Phase 6: Custom Domains + SSL, Staff RBAC, Concurrency Anti-Overselling & OWASP Isolation (E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let adminCookie: string[];
  let proOwnerCookie: string[];
  let starterOwnerCookie: string[];

  let proTenantId: string;
  let shippingZoneId: string;

  const proSlug = 'moda-mayorista';
  const starterSlug = 'electro-hogar';
  const customHost = 'www.modamayorista-e2e.com';
  const staffEmail = 'staff-phase6-e2e@urbanthreads.local';

  let stressProductId: string | null = null;
  const createdOrderIds: string[] = [];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(
      helmet({ contentSecurityPolicy: false, frameguard: { action: 'deny' }, noSniff: true }),
    );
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

    const proTenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: proSlug } });
    proTenantId = proTenant.id;

    // Login SuperAdmin, Pro Owner, Starter Owner
    const [adminRes, proRes, starterRes] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/auth/platform/login')
        .send({ email: 'admin@vendexa.local', password: 'Admin1234!' })
        .expect(200),
      request(app.getHttpServer())
        .post('/api/v1/auth/platform/login')
        .send({ email: 'carlos@urbanthreads.local', password: 'Owner1234!' })
        .expect(200),
      request(app.getHttpServer())
        .post('/api/v1/auth/platform/login')
        .send({ email: 'lucia@electrohogar.local', password: 'Owner1234!' })
        .expect(200),
    ]);

    adminCookie = adminRes.headers['set-cookie'] as unknown as string[];
    proOwnerCookie = proRes.headers['set-cookie'] as unknown as string[];
    starterOwnerCookie = starterRes.headers['set-cookie'] as unknown as string[];

    const cfg = await request(app.getHttpServer())
      .get('/api/v1/storefront/config')
      .set('x-tenant-slug', proSlug)
      .expect(200);
    shippingZoneId = cfg.body.shippingZones[0].id as string;

    // Clean any leftover test artifacts
    await prisma.customDomain.deleteMany({ where: { hostname: customHost } });
    await prisma.platformUser.deleteMany({ where: { email: staffEmail } });
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (stressProductId) {
      await prisma.product.deleteMany({ where: { id: stressProductId } });
    }
    await prisma.customDomain.deleteMany({ where: { hostname: customHost } });
    await prisma.platformUser.deleteMany({ where: { email: staffEmail } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await app.close();
  });

  it('enforces plan gating on Custom Domains, Caddy TLS ask hook, and live custom-host tenant resolution', async () => {
    // 1. Starter store (allowCustomDomain=false) -> 403
    await request(app.getHttpServer())
      .post('/api/v1/domains')
      .set('Cookie', starterOwnerCookie)
      .set('x-tenant-slug', starterSlug)
      .send({ hostname: 'www.electro-blocked.com' })
      .expect(403);

    // 2. Pro store registers custom domain
    const addRes = await request(app.getHttpServer())
      .post('/api/v1/domains')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .send({ hostname: customHost })
      .expect(201);

    const domainId = addRes.body.id as string;
    expect(addRes.body.hostname).toBe(customHost);
    expect(addRes.body.isVerified).toBe(false);
    expect(addRes.body.dnsInstructions.txtRecord.value).toContain('vendexa-verify=');

    // 3. Before verification, Caddy TLS ask must DENY (403)
    await request(app.getHttpServer())
      .get(`/api/v1/domains/tls/ask?domain=${customHost}`)
      .expect(403);

    // 4. SuperAdmin verifies DNS/SSL -> Caddy TLS ask ALLOWS (200) and custom host resolves store
    await request(app.getHttpServer())
      .patch(`/api/v1/domains/${domainId}/admin-verify`)
      .set('Cookie', adminCookie)
      .send({ isVerified: true, sslActive: true })
      .expect(200);

    const askRes = await request(app.getHttpServer())
      .get(`/api/v1/domains/tls/ask?domain=${customHost}`)
      .expect(200);
    expect(askRes.body.allowed).toBe(true);

    const resolvedStore = await request(app.getHttpServer())
      .get('/api/v1/storefront/config')
      .set('x-tenant-host', customHost)
      .expect(200);
    expect(resolvedStore.body.slug).toBe(proSlug);

    // 5. Deleting custom domain invalidates cache and denies Caddy TLS ask again
    await request(app.getHttpServer())
      .delete(`/api/v1/domains/${domainId}`)
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/api/v1/domains/tls/ask?domain=${customHost}`)
      .expect(403);
  });

  it('enforces maxStaff plan quota and restricts STAFF role from admin-only store mutations', async () => {
    // 1. Starter store has maxStaff=1 (already has 1 OWNER) -> inviting 2nd returns 403 PLAN_QUOTA_EXCEEDED
    const starterInvite = await request(app.getHttpServer())
      .post('/api/v1/tenants/current/members')
      .set('Cookie', starterOwnerCookie)
      .set('x-tenant-slug', starterSlug)
      .send({
        email: 'extra-staff@electro.local',
        fullName: 'Extra Staff',
        role: TenantMemberRole.STAFF,
      })
      .expect(403);
    expect(starterInvite.body.code).toBe('PLAN_QUOTA_EXCEEDED');

    // 2. Pro store (maxStaff=3) invites STAFF collaborator
    const inviteRes = await request(app.getHttpServer())
      .post('/api/v1/tenants/current/members')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .send({
        email: staffEmail,
        fullName: 'Diego Despachos',
        role: TenantMemberRole.STAFF,
        temporaryPassword: 'StaffPassword123!',
      })
      .expect(201);
    const memberId = inviteRes.body.id as string;

    // 3. STAFF logs in: CAN read orders, CANNOT create payment methods (OWNER/ADMIN only)
    const staffLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/platform/login')
      .send({ email: staffEmail, password: 'StaffPassword123!' })
      .expect(200);
    const staffCookie = staffLogin.headers['set-cookie'] as unknown as string[];

    await request(app.getHttpServer())
      .get('/api/v1/orders/manage')
      .set('Cookie', staffCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/store-ops/payment-methods')
      .set('Cookie', staffCookie)
      .set('x-tenant-slug', proSlug)
      .send({
        type: StorePaymentType.BANK_TRANSFER,
        title: 'Cuenta No Autorizada',
      })
      .expect(403);

    // 4. Primary OWNER cannot be deleted
    const membersList = await request(app.getHttpServer())
      .get('/api/v1/tenants/current/members')
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
    const ownerMember = membersList.body.items.find(
      (m: { isPrimaryOwner: boolean }) => m.isPrimaryOwner,
    ) as { id: string };

    await request(app.getHttpServer())
      .delete(`/api/v1/tenants/current/members/${ownerMember.id}`)
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(403);

    // Clean up invited member
    await request(app.getHttpServer())
      .delete(`/api/v1/tenants/current/members/${memberId}`)
      .set('Cookie', proOwnerCookie)
      .set('x-tenant-slug', proSlug)
      .expect(200);
  });

  it('prevents overselling under 10 simultaneous parallel checkouts competing for 5 units of stock (RNF-02)', async () => {
    // Create dedicated test product with stockOnHand = 5
    const stressProduct = await prisma.product.create({
      data: {
        tenantId: proTenantId,
        name: 'Edición Limitada Concurrencia',
        slug: `stress-concurrency-${Date.now()}`,
        isActive: true,
        variants: {
          create: {
            tenantId: proTenantId,
            sku: `STRESS-SKU-${Date.now()}`,
            title: 'Única',
            attributes: {},
            retailPrice: 25.0,
            stockOnHand: 5,
            stockReserved: 0,
            isActive: true,
          },
        },
      },
      include: { variants: true },
    });
    stressProductId = stressProduct.id;
    const stressVariantId = stressProduct.variants[0].id;

    // Prepare 10 independent guest carts with qty = 1 each
    const guestTokens: string[] = [];
    for (let i = 0; i < 10; i++) {
      const token = `stress-guest-${Date.now()}-${i}`;
      await request(app.getHttpServer())
        .post('/api/v1/cart/items')
        .set('x-tenant-slug', proSlug)
        .set('x-guest-token', token)
        .send({ variantId: stressVariantId, quantity: 1 })
        .expect(201);
      guestTokens.push(token);
    }

    // Fire 10 checkouts in parallel!
    const responses = await Promise.all(
      guestTokens.map((token, idx) =>
        request(app.getHttpServer())
          .post('/api/v1/orders/checkout')
          .set('x-tenant-slug', proSlug)
          .set('x-guest-token', token)
          .send({
            checkoutChannel: OrderCheckoutChannel.WHATSAPP_B2B,
            shippingZoneId,
            guestFullName: `Comprador Paralelo ${idx + 1}`,
            guestEmail: `parallel-${idx + 1}@stress.local`,
          }),
      ),
    );

    const succeeded = responses.filter((r) => r.status === 201);
    const rejected = responses.filter(
      (r) => r.status === 409 && r.body.code === 'INSUFFICIENT_STOCK',
    );

    for (const ok of succeeded) {
      createdOrderIds.push(ok.body.id as string);
    }

    expect(succeeded).toHaveLength(5);
    expect(rejected).toHaveLength(5);

    const finalVariant = await prisma.productVariant.findUniqueOrThrow({
      where: { id: stressVariantId },
    });
    expect(finalVariant.stockOnHand).toBe(5);
    expect(finalVariant.stockReserved).toBe(5);
    expect(finalVariant.stockOnHand - finalVariant.stockReserved).toBe(0);
  });

  it('enforces OWASP security headers, x-request-id correlation and strict cross-tenant isolation', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/health')
      .set('x-request-id', 'trace-phase6-check')
      .expect(200);

    expect(res.headers['x-request-id']).toBe('trace-phase6-check');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');

    // Cross-tenant attack: Starter owner (electro-hogar) attempting to read Pro store (moda-mayorista) resources -> 403
    for (const protectedPath of [
      '/api/v1/orders/manage',
      '/api/v1/coupons',
      '/api/v1/domains',
      '/api/v1/csv-imports',
      '/api/v1/abandoned-carts/analytics',
      '/api/v1/tenants/current/members',
    ]) {
      await request(app.getHttpServer())
        .get(protectedPath)
        .set('Cookie', starterOwnerCookie)
        .set('x-tenant-slug', proSlug)
        .expect(403);
    }
  });
});
