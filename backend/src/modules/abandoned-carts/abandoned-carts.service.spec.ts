import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CartStatus, TenantStatus } from '@prisma/client';
import { ResolvedTenantContext } from '../../common/cls/cls.types';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { CartService } from '../cart/cart.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AbandonedCartsService } from './abandoned-carts.service';

describe('AbandonedCartsService', () => {
  const tenant: ResolvedTenantContext = {
    id: 'tenant-pro',
    slug: 'moda-mayorista',
    name: 'Moda Mayorista',
    status: TenantStatus.ACTIVE,
    currency: 'USD',
    ownerId: 'owner-1',
  };

  let service: AbandonedCartsService;
  let mockPrisma: Record<string, unknown>;
  let mockCartService: { loadCartById: jest.Mock; buildCartSummary: jest.Mock };
  let mockNotifications: { sendAbandonedCartRecovery: jest.Mock };

  beforeEach(() => {
    mockCartService = {
      loadCartById: jest.fn().mockResolvedValue({
        id: 'cart-1',
        guestToken: null,
        items: [{ id: 'ci-1' }],
      }),
      buildCartSummary: jest.fn().mockResolvedValue({
        cartId: 'cart-1',
        tenantId: 'tenant-pro',
        currency: 'USD',
        totalUnits: 2,
        estimatedTotal: 84,
        items: [
          {
            productName: 'Hoodie Boxy',
            variantTitle: 'Talla M',
            quantity: 2,
            appliedUnitPrice: 42,
          },
        ],
      }),
    };

    mockNotifications = {
      sendAbandonedCartRecovery: jest.fn().mockResolvedValue('job-email-1'),
    };

    mockPrisma = {
      cart: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
      },
      order: {
        findFirst: jest.fn(),
      },
      forTenant: jest.fn(),
    };

    const config = {
      get: jest.fn((key: keyof EnvConfig) => {
        if (key === 'OAUTH_STATE_SECRET') return 'super-secret-hmac-key-for-tests-1234';
        if (key === 'FRONTEND_URL') return 'http://localhost:3000';
        return '';
      }),
    } as unknown as ConfigService<EnvConfig, true>;

    service = new AbandonedCartsService(
      mockPrisma as unknown as PrismaService,
      mockCartService as unknown as CartService,
      mockNotifications as unknown as NotificationsService,
      config,
    );
  });

  it('signs and verifies HMAC recovery tokens and rejects tampered or expired tokens', () => {
    const token = service.signRecoveryToken({
      cartId: 'cart-1',
      tenantId: 'tenant-pro',
      customerId: 'cust-1',
    });

    const verified = service.verifyRecoveryToken(token);
    expect(verified.cartId).toBe('cart-1');
    expect(verified.tenantId).toBe('tenant-pro');

    expect(() => service.verifyRecoveryToken(`${token}tampered`)).toThrow(BadRequestException);

    const expired = service.signRecoveryToken(
      { cartId: 'cart-1', tenantId: 'tenant-pro', customerId: 'cust-1' },
      -1000,
    );
    expect(() => service.verifyRecoveryToken(expired)).toThrow(BadRequestException);
  });

  it('notifies eligible inactive cart once and skips customer who already placed an order', async () => {
    const oldDate = new Date(Date.now() - 4 * 60 * 60 * 1000);
    (mockPrisma.cart as { findMany: jest.Mock }).findMany.mockResolvedValue([
      {
        id: 'cart-1',
        tenantId: 'tenant-pro',
        lastActivityAt: oldDate,
        tenant: {
          id: 'tenant-pro',
          slug: 'moda-mayorista',
          name: 'Moda Mayorista',
          status: TenantStatus.ACTIVE,
          currency: 'USD',
          ownerId: 'owner-1',
        },
        customer: { id: 'cust-1', email: 'buyer1@test.local', fullName: 'Sofía' },
      },
      {
        id: 'cart-2',
        tenantId: 'tenant-pro',
        lastActivityAt: oldDate,
        tenant: {
          id: 'tenant-pro',
          slug: 'moda-mayorista',
          name: 'Moda Mayorista',
          status: TenantStatus.ACTIVE,
          currency: 'USD',
          ownerId: 'owner-1',
        },
        customer: { id: 'cust-2', email: 'buyer2@test.local', fullName: 'Mateo' },
      },
    ]);

    (mockPrisma.order as { findFirst: jest.Mock }).findFirst
      .mockResolvedValueOnce(null) // cust-1 no ordenó
      .mockResolvedValueOnce({ id: 'ord-already' }); // cust-2 ya ordenó

    (mockPrisma.cart as { updateMany: jest.Mock }).updateMany.mockResolvedValue({ count: 1 });

    const res = await service.scanAndNotifyAbandonedCarts({ tenantId: 'tenant-pro' });
    expect(res.scanned).toBe(2);
    expect(res.notified).toBe(1);
    expect(res.skippedAlreadyOrdered).toBe(1);
    expect(mockNotifications.sendAbandonedCartRecovery).toHaveBeenCalledTimes(1);
    expect(mockNotifications.sendAbandonedCartRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'buyer1@test.local',
        recoveryUrl: expect.stringContaining(
          'http://localhost:3000/store/moda-mayorista?recoverCart=',
        ),
      }),
    );
  });

  it('rejects recovery token belonging to a different tenant', async () => {
    const token = service.signRecoveryToken({
      cartId: 'cart-x',
      tenantId: 'other-tenant',
      customerId: 'cust-1',
    });

    await expect(service.recoverCartByToken(tenant, token)).rejects.toThrow(ForbiddenException);
  });

  it('reactivates abandoned cart via valid recovery token', async () => {
    const token = service.signRecoveryToken({
      cartId: 'cart-1',
      tenantId: 'tenant-pro',
      customerId: 'cust-1',
    });

    (mockPrisma.cart as { findFirst: jest.Mock }).findFirst.mockResolvedValue({
      id: 'cart-1',
      tenantId: 'tenant-pro',
      customerId: 'cust-1',
      status: CartStatus.ABANDONED,
      guestToken: null,
    });
    (mockPrisma.cart as { update: jest.Mock }).update.mockResolvedValue({ id: 'cart-1' });

    const result = await service.recoverCartByToken(tenant, token);
    expect(result.recovered).toBe(true);
    expect(result.guestToken).toBeTruthy();
    expect(result.cart?.estimatedTotal).toBe(84);
  });
});
