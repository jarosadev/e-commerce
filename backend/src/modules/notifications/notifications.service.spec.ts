import { Queue } from 'bullmq';
import { NOTIFICATION_JOBS } from './notifications.constants';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let mockQueue: { add: jest.Mock; close: jest.Mock };

  beforeEach(() => {
    mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    service = new NotificationsService(mockQueue as unknown as Queue);
  });

  it('enqueues all 4 notification job types with expected names and payloads', async () => {
    await service.sendOtpVerification({
      to: 'user@test.local',
      fullName: 'Ana',
      otpCode: '123456',
      expiresInMinutes: 10,
      storeName: 'Moda',
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.OTP_VERIFICATION,
      expect.objectContaining({ otpCode: '123456', to: 'user@test.local' }),
    );

    await service.sendPasswordResetOtp({
      to: 'user@test.local',
      fullName: 'Ana',
      otpCode: '654321',
      expiresInMinutes: 15,
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.PASSWORD_RESET_OTP,
      expect.objectContaining({ otpCode: '654321' }),
    );

    await service.sendWelcome({
      to: 'user@test.local',
      fullName: 'Ana',
      storeName: 'Moda',
      loginUrl: 'http://moda.localhost:3000/login',
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.WELCOME,
      expect.objectContaining({ loginUrl: 'http://moda.localhost:3000/login' }),
    );

    await service.sendSubscriptionPaymentApproved({
      to: 'owner@test.local',
      ownerName: 'Carlos',
      storeName: 'Urban Threads',
      planName: 'Crecimiento Pro',
      amount: '49.00',
      currency: 'USD',
      externalReference: 'TRF-001',
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.SUBSCRIPTION_PAYMENT_APPROVED,
      expect.objectContaining({ externalReference: 'TRF-001', amount: '49.00' }),
    );

    await service.sendSubscriptionPaymentRejected({
      to: 'owner@test.local',
      ownerName: 'Carlos',
      storeName: 'Urban Threads',
      planName: 'Crecimiento Pro',
      amount: '49.00',
      currency: 'USD',
      reason: 'Monto insuficiente',
      externalReference: 'TRF-002',
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.SUBSCRIPTION_PAYMENT_REJECTED,
      expect.objectContaining({ reason: 'Monto insuficiente' }),
    );

    await service.sendSubscriptionExpiringSoon({
      to: 'owner@test.local',
      ownerName: 'Carlos',
      storeName: 'Urban Threads',
      planName: 'Crecimiento Pro',
      expiresAt: '2026-12-01',
      daysRemaining: 3,
      billingUrl: 'http://localhost:3000/dashboard',
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.SUBSCRIPTION_EXPIRING_SOON,
      expect.objectContaining({ daysRemaining: 3 }),
    );

    await service.sendSubscriptionGracePeriod({
      to: 'owner@test.local',
      ownerName: 'Carlos',
      storeName: 'Urban Threads',
      planName: 'Crecimiento Pro',
      graceEndsAt: '2026-12-06',
      graceDays: 5,
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.SUBSCRIPTION_GRACE_PERIOD,
      expect.objectContaining({ graceDays: 5 }),
    );

    await service.sendSubscriptionSuspended({
      to: 'owner@test.local',
      ownerName: 'Carlos',
      storeName: 'Urban Threads',
      planName: 'Crecimiento Pro',
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.SUBSCRIPTION_SUSPENDED,
      expect.objectContaining({ storeName: 'Urban Threads' }),
    );

    await service.sendAbandonedCartRecovery({
      to: 'buyer@test.local',
      customerName: 'Sofía',
      storeName: 'Moda Mayorista',
      itemsCount: 3,
      estimatedTotal: '120.00',
      currency: 'USD',
      recoveryUrl: 'http://localhost:3000/store/moda-mayorista?recoverCart=tok123',
      itemsPreview: [
        {
          productName: 'Remera',
          variantTitle: 'Talla M',
          quantity: 3,
          unitPrice: '40.00',
        },
      ],
    });
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      NOTIFICATION_JOBS.ABANDONED_CART_RECOVERY,
      expect.objectContaining({ to: 'buyer@test.local', itemsCount: 3 }),
    );
  });

  it('closes the BullMQ queue on onModuleDestroy', async () => {
    await service.onModuleDestroy();
    expect(mockQueue.close).toHaveBeenCalledTimes(1);
  });
});
