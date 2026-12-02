import { OrderStatus } from '@prisma/client';

export const ORDER_RESERVATIONS_QUEUE = 'order-reservations';

export const ORDER_RESERVATIONS_JOBS = {
  EXPIRE_PENDING: 'expire-pending-reservations',
} as const;

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING_PAYMENT]: [OrderStatus.PAYMENT_VERIFIED, OrderStatus.CANCELLED],
  [OrderStatus.PAYMENT_UNDER_REVIEW]: [OrderStatus.CANCELLED],
  [OrderStatus.PAYMENT_VERIFIED]: [OrderStatus.PREPARING, OrderStatus.CANCELLED],
  [OrderStatus.PREPARING]: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
  [OrderStatus.SHIPPED]: [OrderStatus.DELIVERED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: [],
};
