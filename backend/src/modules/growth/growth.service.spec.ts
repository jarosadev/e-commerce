import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { DiscountType, OrderStatus, PlatformRole, TenantStatus } from '@prisma/client';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { PrismaService } from '../../database/prisma.service';
import { GrowthService } from './growth.service';

describe('GrowthService (Coupons, Wishlist, Verified Reviews & CSV Reports)', () => {
  const tenant: ResolvedTenantContext = {
    id: 'tenant-1',
    slug: 'moda-mayorista',
    name: 'Moda Mayorista',
    status: TenantStatus.ACTIVE,
    currency: 'USD',
    ownerId: 'owner-1',
  };
  const ownerUser: AuthenticatedUserContext = {
    sub: 'owner-1',
    actorType: 'PLATFORM',
    role: PlatformRole.STORE_OWNER,
    email: 'owner@test.local',
  };
  const buyerUser: AuthenticatedUserContext = {
    sub: 'cust-1',
    actorType: 'CUSTOMER',
    role: 'CUSTOMER',
    email: 'buyer@test.local',
    tenantId: 'tenant-1',
  };

  let service: GrowthService;
  let dbMock: Record<string, Record<string, jest.Mock>>;

  beforeEach(() => {
    dbMock = {
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({ id: 'm1', role: 'OWNER' }),
      },
      coupon: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      order: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
      productReview: {
        findUnique: jest.fn(),
        create: jest.fn(),
      },
      storeCustomer: {
        findMany: jest.fn(),
      },
    };

    const prismaMock = {
      forTenant: jest.fn().mockReturnValue(dbMock),
    };

    service = new GrowthService(prismaMock as unknown as PrismaService);
  });

  it('rejects percentage coupon > 100% and duplicate coupon codes', async () => {
    await expect(
      service.createCoupon(tenant, ownerUser, {
        code: 'LOCO150',
        discountType: DiscountType.PERCENTAGE,
        value: 150,
      }),
    ).rejects.toThrow(BadRequestException);

    dbMock.coupon.findUnique.mockResolvedValue({ id: 'existing' });
    await expect(
      service.createCoupon(tenant, ownerUser, {
        code: 'BIENVENIDA10',
        discountType: DiscountType.PERCENTAGE,
        value: 10,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces CUSTOMER actor for wishlist and DELIVERED status for verified reviews', async () => {
    await expect(service.listWishlist(tenant, ownerUser)).rejects.toThrow(ForbiddenException);

    dbMock.order.findFirst.mockResolvedValue({
      id: 'ord-1',
      status: OrderStatus.PENDING_PAYMENT,
      items: [{ variant: { productId: 'prod-1' } }],
    });

    await expect(
      service.createVerifiedReview(tenant, buyerUser, {
        orderId: 'ord-1',
        productId: 'prod-1',
        rating: 5,
        comment: 'Muy bueno',
      }),
    ).rejects.toThrow(BadRequestException);

    dbMock.order.findFirst.mockResolvedValue({
      id: 'ord-1',
      status: OrderStatus.DELIVERED,
      items: [{ variant: { productId: 'prod-1' } }],
    });
    dbMock.productReview.findUnique.mockResolvedValue(null);
    dbMock.productReview.create.mockResolvedValue({
      id: 'rev-1',
      rating: 5,
      comment: 'Excelente',
    });

    const created = await service.createVerifiedReview(tenant, buyerUser, {
      orderId: 'ord-1',
      productId: 'prod-1',
      rating: 5,
      comment: 'Excelente',
    });
    expect(created.rating).toBe(5);
  });

  it('exports sales CSV with UTF-8 BOM and protects against CSV formula injection', async () => {
    dbMock.order.findMany.mockResolvedValue([
      {
        orderNumber: 'ORD-2026-0099',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
        status: OrderStatus.DELIVERED,
        checkoutChannel: 'MANUAL_PAYMENT',
        customer: {
          fullName: '=IMPORTXML("http://evil")',
          email: 'a@b.com',
          customerTier: 'RETAIL',
        },
        _count: { items: 2 },
        subtotal: 100,
        discountTotal: 10,
        shippingTotal: 5,
        grandTotal: 95,
        currency: 'USD',
        couponCodeApplied: 'PROMO10',
        paymentMethodTitle: 'Transferencia',
        trackingCode: 'TRK-1',
      },
    ]);

    const report = await service.exportSalesCsv(tenant, ownerUser, {});
    expect(report.content.startsWith('\uFEFF')).toBe(true);
    expect(report.content).toContain('ORD-2026-0099');
    expect(report.content).toContain("'=IMPORTXML");
  });
});
