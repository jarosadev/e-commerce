export interface OtpVerificationJobData {
  to: string;
  fullName: string;
  otpCode: string;
  expiresInMinutes: number;
  storeName?: string;
}

export interface PasswordResetOtpJobData {
  to: string;
  fullName: string;
  otpCode: string;
  expiresInMinutes: number;
  storeName?: string;
}

export interface WelcomeJobData {
  to: string;
  fullName: string;
  storeName?: string;
  loginUrl?: string;
}

export interface SubscriptionPaymentApprovedJobData {
  to: string;
  ownerName: string;
  storeName: string;
  planName: string;
  amount: string | number;
  currency: string;
  externalReference?: string;
}

export interface SubscriptionPaymentRejectedJobData {
  to: string;
  ownerName: string;
  storeName: string;
  planName: string;
  amount: string | number;
  currency: string;
  reason?: string;
  externalReference?: string;
}

export interface SubscriptionExpiringSoonJobData {
  to: string;
  ownerName: string;
  storeName: string;
  planName: string;
  expiresAt: string;
  daysRemaining: number;
  billingUrl?: string;
}

export interface SubscriptionGracePeriodJobData {
  to: string;
  ownerName: string;
  storeName: string;
  planName: string;
  graceEndsAt: string;
  graceDays: number;
  billingUrl?: string;
}

export interface SubscriptionSuspendedJobData {
  to: string;
  ownerName: string;
  storeName: string;
  planName: string;
  billingUrl?: string;
}

export interface OrderCreatedCustomerJobData {
  to: string;
  customerName: string;
  storeName: string;
  orderNumber: string;
  grandTotal: string | number;
  currency: string;
  checkoutChannel: string;
  paymentMethodTitle?: string;
  itemsCount: number;
  orderUrl?: string;
}

export interface OrderCreatedSellerJobData {
  to: string;
  storeName: string;
  orderNumber: string;
  customerName: string;
  grandTotal: string | number;
  currency: string;
  checkoutChannel: string;
  hasReceipt: boolean;
  dashboardUrl?: string;
}

export interface OrderPaymentVerifiedJobData {
  to: string;
  customerName: string;
  storeName: string;
  orderNumber: string;
  grandTotal: string | number;
  currency: string;
}

export interface OrderPaymentRejectedJobData {
  to: string;
  customerName: string;
  storeName: string;
  orderNumber: string;
  reason?: string;
  orderUrl?: string;
}

export interface OrderStatusUpdatedJobData {
  to: string;
  customerName: string;
  storeName: string;
  orderNumber: string;
  status: string;
  note?: string;
  carrierName?: string;
  trackingCode?: string;
  trackingUrl?: string;
}

export interface AbandonedCartRecoveryItemPreview {
  productName: string;
  variantTitle: string;
  quantity: number;
  unitPrice: string | number;
}

export interface AbandonedCartRecoveryJobData {
  to: string;
  customerName: string;
  storeName: string;
  itemsCount: number;
  estimatedTotal: string | number;
  currency: string;
  recoveryUrl: string;
  itemsPreview: AbandonedCartRecoveryItemPreview[];
}
