import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus, PlatformRole, TenantStatus } from '@prisma/client';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { CartService } from '../cart/cart.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';
import { OrdersService } from './orders.service';

describe('OrdersService', () => {
  let service: OrdersService;
  let prisma: {
    $transaction: jest.Mock;
    forTenant: jest.Mock;
  };

  const tenant = {
    id: 'tenant-1',
    slug: 'moda-mayorista',
    name: 'Urban Threads',
    status: TenantStatus.ACTIVE,
    currency: 'USD',
    ownerId: 'owner-1',
  };

  const ownerUser = {
    sub: 'owner-1',
    email: 'owner@test.local',
    actorType: 'PLATFORM' as const,
    role: PlatformRole.STORE_OWNER,
  };

  beforeEach(() => {
    prisma = {
      $transaction: jest.fn(),
      forTenant: jest.fn(),
    };

    const config = {
      get: jest.fn(() => 'http://localhost:3000'),
    } as unknown as ConfigService<EnvConfig, true>;

    service = new OrdersService(
      prisma as unknown as PrismaService,
      {} as CartService,
      { createPrivateReadUrl: jest.fn() } as unknown as StorageService,
      {
        sendOrderCreatedCustomer: jest.fn(),
        sendOrderCreatedSeller: jest.fn(),
        sendOrderPaymentVerified: jest.fn(),
        sendOrderPaymentRejected: jest.fn(),
        sendOrderStatusUpdated: jest.fn(),
      } as unknown as NotificationsService,
      config,
    );
  });

  it('rejects cross-tenant receipt keys when submitting payment receipt', async () => {
    await expect(
      service.submitOrderReceipt(tenant, undefined, 'order-1', {
        fileKey: 'tenants/other-tenant/receipt/fake.pdf',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks invalid order state transitions (e.g. DELIVERED -> CANCELLED or PENDING_PAYMENT -> SHIPPED)', async () => {
    prisma.$transaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        order: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'ord-1',
            tenantId: 'tenant-1',
            status: OrderStatus.DELIVERED,
            items: [],
            customer: null,
            tenant: { name: 'Urban Threads', slug: 'moda-mayorista' },
          }),
        },
      }),
    );

    await expect(
      service.updateOrderStatus(tenant, ownerUser, 'ord-1', {
        status: OrderStatus.CANCELLED,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
