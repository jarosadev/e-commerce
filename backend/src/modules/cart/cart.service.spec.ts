import { DiscountType, Prisma, TenantStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CartService } from './cart.service';

describe('CartService (B2C & Wholesale B2B Pricing Engine)', () => {
  let service: CartService;
  let tenantDb: {
    shippingZone: { findMany: jest.Mock };
    coupon: { findUnique: jest.Mock };
  };
  let prisma: {
    forTenant: jest.Mock;
    tenant: { findUnique: jest.Mock };
  };

  const tenant = {
    id: 'tenant-1',
    slug: 'moda-mayorista',
    name: 'Urban Threads',
    status: TenantStatus.ACTIVE,
    currency: 'USD',
    ownerId: 'owner-1',
  };

  beforeEach(() => {
    tenantDb = {
      shippingZone: {
        findMany: jest.fn().mockResolvedValue([{ freeShippingThreshold: new Prisma.Decimal(120) }]),
      },
      coupon: {
        findUnique: jest.fn().mockResolvedValue({
          code: 'BIENVENIDA10',
          isActive: true,
          discountType: DiscountType.PERCENTAGE,
          value: new Prisma.Decimal(10),
          minPurchaseAmount: new Prisma.Decimal(50),
          maxUses: null,
          usedCount: 0,
          expiresAt: null,
        }),
      },
    };
    prisma = {
      forTenant: jest.fn().mockReturnValue(tenantDb),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          currency: 'USD',
          minWholesaleQty: 6,
          minWholesaleAmount: new Prisma.Decimal(120),
        }),
      },
    };

    service = new CartService(prisma as unknown as PrismaService);
  });

  it('aggregates quantities across variants of the same product to unlock B2B wholesale tiers + coupon + free shipping', async () => {
    const sharedProduct = {
      id: 'prod-hoodie',
      name: 'Hoodie Boxy 450gsm',
      slug: 'hoodie-boxy',
      images: [{ url: 'https://cdn.example/hoodie.jpg' }],
      wholesaleTiers: [
        {
          minQuantity: 6,
          maxQuantity: 11,
          unitPrice: new Prisma.Decimal(33),
          label: 'Media Docena (-21%)',
        },
        {
          minQuantity: 12,
          maxQuantity: null,
          unitPrice: new Prisma.Decimal(26.5),
          label: 'Docena (-37%)',
        },
      ],
    };

    const mockCart = {
      id: 'cart-1',
      tenantId: 'tenant-1',
      customerId: 'cust-1',
      guestToken: null,
      couponCode: 'BIENVENIDA10',
      items: [
        {
          id: 'ci-1',
          variantId: 'var-m',
          quantity: 3,
          variant: {
            id: 'var-m',
            productId: 'prod-hoodie',
            sku: 'HD-M',
            title: 'Talla M · Negro',
            retailPrice: new Prisma.Decimal(42),
            stockOnHand: 50,
            stockReserved: 0,
            product: sharedProduct,
          },
        },
        {
          id: 'ci-2',
          variantId: 'var-l',
          quantity: 3,
          variant: {
            id: 'var-l',
            productId: 'prod-hoodie',
            sku: 'HD-L',
            title: 'Talla L · Negro',
            retailPrice: new Prisma.Decimal(42),
            stockOnHand: 50,
            stockReserved: 0,
            product: sharedProduct,
          },
        },
      ],
    };

    const summary = await service.buildCartSummary(tenant, mockCart as never, null);

    // 3 + 3 = 6 units -> drops from $42 to $33 on BOTH variants!
    expect(summary.totalUnits).toBe(6);
    expect(summary.retailSubtotal).toBe(252);
    expect(summary.subtotal).toBe(198);
    expect(summary.wholesaleSavings).toBe(54);
    expect(summary.items[0].isWholesaleTierApplied).toBe(true);
    expect(summary.items[0].appliedUnitPrice).toBe(33);
    expect(summary.items[0].nextWholesaleTier).toEqual({
      minQuantity: 12,
      unitPrice: 26.5,
      unitsNeeded: 6,
      label: 'Docena (-37%)',
    });

    // 10% coupon on 198 = 19.80 -> estimatedTotal = 178.20 (exceeds 120 free shipping threshold -> 0 remaining)
    expect(summary.couponCode).toBe('BIENVENIDA10');
    expect(summary.couponDiscount).toBe(19.8);
    expect(summary.estimatedTotal).toBe(178.2);
    expect(summary.amountToFreeShipping).toBe(0);
    expect(summary.wholesaleRules.meetsMinQty).toBe(true);
    expect(summary.wholesaleRules.meetsMinAmount).toBe(true);
  });
});
