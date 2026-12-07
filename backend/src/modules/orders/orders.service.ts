import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CartStatus,
  OrderCheckoutChannel,
  OrderStatus,
  PaymentReviewStatus,
  PlatformRole,
  Prisma,
  TenantMemberRole,
} from '@prisma/client';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { randomBytes } from 'crypto';
import { CartService } from '../cart/cart.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';
import {
  CheckoutOrderDto,
  CreateCustomerAddressDto,
  ListManageOrdersQueryDto,
  ReviewOrderReceiptDto,
  SubmitOrderReceiptDto,
  UpdateOrderStatusDto,
} from './dto/order.dto';
import { ALLOWED_ORDER_TRANSITIONS } from './orders.constants';

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cartService: CartService,
    private readonly storageService: StorageService,
    private readonly notificationsService: NotificationsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  // ============================================================================
  // DUAL CHECKOUT (MANUAL PAYMENT WITH RECEIPT + WHATSAPP B2B)
  // ============================================================================

  async checkout(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    guestToken: string | undefined,
    dto: CheckoutOrderDto,
  ) {
    const customerId = user?.actorType === 'CUSTOMER' ? user.sub : undefined;
    const cartSummary = await this.cartService.getCart(tenant, user, guestToken);

    if (!cartSummary.cartId || cartSummary.items.length === 0) {
      throw new BadRequestException('Tu carrito está vacío.');
    }

    const db = this.prisma.forTenant(tenant.id);
    const tenantRecord = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenant.id },
      include: {
        owner: { select: { email: true, fullName: true } },
      },
    });

    // Validar método de pago si aplica
    let paymentMethodTitle: string | null =
      dto.checkoutChannel === OrderCheckoutChannel.WHATSAPP_B2B
        ? 'Pedido Mayorista vía WhatsApp'
        : null;

    if (dto.paymentMethodId) {
      const pm = await db.storePaymentMethod.findFirst({
        where: { id: dto.paymentMethodId, isActive: true },
      });
      if (!pm) {
        throw new NotFoundException('Método de pago seleccionado no disponible en esta tienda.');
      }
      paymentMethodTitle = pm.title;
    } else if (dto.checkoutChannel === OrderCheckoutChannel.MANUAL_PAYMENT) {
      throw new BadRequestException('Debes seleccionar un método de pago manual.');
    }

    // Validar zona de envío y calcular costo
    let shippingZoneName: string | null = null;
    let shippingTotal = 0;
    const netItemsSubtotal = roundMoney(
      Math.max(0, cartSummary.subtotal - cartSummary.couponDiscount),
    );

    if (dto.shippingZoneId) {
      const zone = await db.shippingZone.findFirst({
        where: { id: dto.shippingZoneId, isActive: true },
      });
      if (!zone) {
        throw new NotFoundException('Zona de envío seleccionada no disponible.');
      }
      shippingZoneName = zone.name;
      const freeThreshold =
        zone.freeShippingThreshold !== null ? Number(zone.freeShippingThreshold) : null;
      if (zone.isLocalPickup || (freeThreshold !== null && netItemsSubtotal >= freeThreshold)) {
        shippingTotal = 0;
      } else {
        shippingTotal = roundMoney(Number(zone.flatRate));
      }
    }

    // Validar clave de comprobante si se subió en el checkout
    if (dto.receiptFileKey) {
      this.assertTenantReceiptKey(tenant.id, dto.receiptFileKey);
    }

    // Resolver perfil de comprador para notificaciones/snapshot
    let customerEmail = dto.guestEmail?.trim() || null;
    let customerName = dto.guestFullName?.trim() || dto.shippingAddress?.recipientName || 'Cliente';

    if (customerId) {
      const customer = await db.storeCustomer.findFirst({
        where: { id: customerId },
        select: { email: true, fullName: true },
      });
      if (customer) {
        customerEmail = customer.email;
        customerName = customer.fullName;
      }
    }

    const grandTotal = roundMoney(netItemsSubtotal + shippingTotal);
    const initialStatus = dto.receiptFileKey
      ? OrderStatus.PAYMENT_UNDER_REVIEW
      : OrderStatus.PENDING_PAYMENT;
    const reservationExpiresAt =
      initialStatus === OrderStatus.PENDING_PAYMENT
        ? new Date(Date.now() + (tenantRecord.stockReservationMins || 120) * 60 * 1000)
        : null;

    const shippingAddressSnapshot = {
      ...(dto.shippingAddress ?? {}),
      ...(dto.guestEmail ? { guestEmail: dto.guestEmail } : {}),
      ...(dto.guestFullName ? { guestFullName: dto.guestFullName } : {}),
      ...(dto.guestPhone ? { guestPhone: dto.guestPhone } : {}),
    };

    // Transacción atómica anti-sobreventa
    const createdOrder = await this.prisma.$transaction(async (tx) => {
      for (const item of cartSummary.items) {
        const affected = await tx.$executeRaw`
          UPDATE "product_variants"
          SET "stockReserved" = "stockReserved" + ${item.quantity},
              "updatedAt" = NOW()
          WHERE "id" = ${item.variantId}
            AND "tenantId" = ${tenant.id}
            AND ("stockOnHand" - "stockReserved") >= ${item.quantity}
        `;

        if (affected === 0) {
          throw new ConflictException({
            code: 'INSUFFICIENT_STOCK',
            message: `Stock insuficiente para "${item.productName} (${item.variantTitle})". Ajusta la cantidad en tu carrito.`,
          });
        }
      }

      const year = new Date().getFullYear();
      const existingOrdersCount = await tx.order.count({ where: { tenantId: tenant.id } });
      const uniqueSuffix = randomBytes(3).toString('hex').toUpperCase();
      const orderNumber = `ORD-${year}-${String(existingOrdersCount + 1).padStart(4, '0')}-${uniqueSuffix}`;

      const order = await tx.order.create({
        data: {
          tenantId: tenant.id,
          orderNumber,
          customerId: customerId ?? null,
          checkoutChannel: dto.checkoutChannel,
          status: initialStatus,
          currency: cartSummary.currency,
          subtotal: cartSummary.subtotal,
          discountTotal: cartSummary.couponDiscount,
          shippingTotal,
          grandTotal,
          couponCodeApplied: cartSummary.couponCode,
          shippingZoneName,
          shippingAddressJson:
            Object.keys(shippingAddressSnapshot).length > 0
              ? (shippingAddressSnapshot as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          paymentMethodTitle,
          customerNotes: dto.customerNotes ?? null,
          reservationExpiresAt,
          items: {
            create: cartSummary.items.map((item) => ({
              variantId: item.variantId,
              productNameSnapshot: item.productName,
              variantTitleSnapshot: item.variantTitle,
              skuSnapshot: item.sku,
              quantity: item.quantity,
              unitPriceApplied: item.appliedUnitPrice,
              isWholesaleTierApplied: item.isWholesaleTierApplied,
              lineTotal: item.lineTotal,
            })),
          },
          ...(dto.receiptFileKey
            ? {
                receipts: {
                  create: {
                    tenantId: tenant.id,
                    fileKey: dto.receiptFileKey,
                    referenceNumber: dto.receiptReferenceNumber ?? null,
                    amountDeclared: grandTotal,
                    reviewStatus: PaymentReviewStatus.PENDING,
                  },
                },
              }
            : {}),
          statusHistory: {
            create: {
              fromStatus: null,
              toStatus: initialStatus,
              note:
                dto.checkoutChannel === OrderCheckoutChannel.WHATSAPP_B2B
                  ? 'Pedido mayorista generado para coordinación por WhatsApp.'
                  : dto.receiptFileKey
                    ? 'Pedido creado con comprobante adjunto pendiente de validación.'
                    : 'Pedido creado; stock reservado a la espera del comprobante.',
              changedByActor: 'CUSTOMER',
            },
          },
        },
        include: {
          items: true,
          receipts: true,
          statusHistory: { orderBy: { createdAt: 'asc' } },
        },
      });

      if (cartSummary.couponCode) {
        await tx.coupon.updateMany({
          where: { tenantId: tenant.id, code: cartSummary.couponCode },
          data: { usedCount: { increment: 1 } },
        });
      }

      await tx.cart.update({
        where: { id: cartSummary.cartId! },
        data: { status: CartStatus.CONVERTED, lastActivityAt: new Date() },
      });

      return order;
    });

    const whatsappUrl = this.buildWhatsappCheckoutUrl({
      whatsappNumber: tenantRecord.whatsappSalesNumber,
      storeName: tenantRecord.name,
      orderNumber: createdOrder.orderNumber,
      customerName,
      items: cartSummary.items,
      subtotal: cartSummary.subtotal,
      wholesaleSavings: cartSummary.wholesaleSavings,
      couponDiscount: cartSummary.couponDiscount,
      shippingTotal,
      grandTotal,
      currency: cartSummary.currency,
    });

    const frontendUrl = this.config.get('FRONTEND_URL', { infer: true });
    if (customerEmail) {
      await this.notificationsService.sendOrderCreatedCustomer({
        to: customerEmail,
        customerName,
        storeName: tenantRecord.name,
        orderNumber: createdOrder.orderNumber,
        grandTotal: grandTotal.toFixed(2),
        currency: cartSummary.currency,
        checkoutChannel: dto.checkoutChannel,
        paymentMethodTitle: paymentMethodTitle ?? undefined,
        itemsCount: cartSummary.totalUnits,
        orderUrl: `${frontendUrl}/store/${tenant.slug}/account`,
      });
    }

    const sellerEmail = tenantRecord.contactEmail || tenantRecord.owner.email;
    await this.notificationsService.sendOrderCreatedSeller({
      to: sellerEmail,
      storeName: tenantRecord.name,
      orderNumber: createdOrder.orderNumber,
      customerName,
      grandTotal: grandTotal.toFixed(2),
      currency: cartSummary.currency,
      checkoutChannel: dto.checkoutChannel,
      hasReceipt: Boolean(dto.receiptFileKey),
      dashboardUrl: `${frontendUrl}/dashboard/orders`,
    });

    return {
      ...this.serializeOrder(createdOrder),
      whatsappUrl,
    };
  }

  // ============================================================================
  // CUSTOMER RECEIPT UPLOAD, MY ORDERS & MY ADDRESSES
  // ============================================================================

  async submitOrderReceipt(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    orderId: string,
    dto: SubmitOrderReceiptDto,
  ) {
    this.assertTenantReceiptKey(tenant.id, dto.fileKey);
    const db = this.prisma.forTenant(tenant.id);

    const order = await db.order.findFirst({
      where: { id: orderId },
      include: {
        customer: { select: { id: true, fullName: true, email: true } },
        tenant: { include: { owner: { select: { email: true } } } },
      },
    });

    if (!order) {
      throw new NotFoundException('Pedido no encontrado en esta tienda.');
    }

    if (order.customerId) {
      if (!user || user.actorType !== 'CUSTOMER' || user.sub !== order.customerId) {
        throw new ForbiddenException(
          'No tienes autorización para adjuntar comprobantes a este pedido.',
        );
      }
    }

    if (
      order.status !== OrderStatus.PENDING_PAYMENT &&
      order.status !== OrderStatus.PAYMENT_UNDER_REVIEW
    ) {
      throw new BadRequestException(
        `No se pueden subir comprobantes en un pedido en estado ${order.status}.`,
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const receipt = await tx.orderPaymentReceipt.create({
        data: {
          tenantId: tenant.id,
          orderId: order.id,
          fileKey: dto.fileKey,
          referenceNumber: dto.referenceNumber ?? null,
          amountDeclared: dto.amountDeclared ?? order.grandTotal,
          reviewStatus: PaymentReviewStatus.PENDING,
        },
      });

      const updatedOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.PAYMENT_UNDER_REVIEW,
          reservationExpiresAt: null,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: order.status,
          toStatus: OrderStatus.PAYMENT_UNDER_REVIEW,
          note: dto.referenceNumber
            ? `Comprobante subido (Ref: ${dto.referenceNumber}).`
            : 'Comprobante de pago subido para revisión.',
          changedByActor: 'CUSTOMER',
        },
      });

      return { receipt, updatedOrder };
    });

    const sellerEmail = order.tenant.contactEmail || order.tenant.owner.email;
    const frontendUrl = this.config.get('FRONTEND_URL', { infer: true });
    await this.notificationsService.sendOrderCreatedSeller({
      to: sellerEmail,
      storeName: order.tenant.name,
      orderNumber: order.orderNumber,
      customerName: order.customer?.fullName ?? 'Comprador',
      grandTotal: Number(order.grandTotal).toFixed(2),
      currency: order.currency,
      checkoutChannel: order.checkoutChannel,
      hasReceipt: true,
      dashboardUrl: `${frontendUrl}/dashboard/orders`,
    });

    return {
      orderId: order.id,
      status: result.updatedOrder.status,
      receipt: {
        ...result.receipt,
        amountDeclared:
          result.receipt.amountDeclared !== null ? Number(result.receipt.amountDeclared) : null,
      },
    };
  }

  async listMyOrders(tenant: ResolvedTenantContext, user: AuthenticatedUserContext) {
    if (user.actorType !== 'CUSTOMER') {
      throw new ForbiddenException('Este endpoint es exclusivo para compradores de la tienda.');
    }

    const orders = await this.prisma.forTenant(tenant.id).order.findMany({
      where: { customerId: user.sub },
      orderBy: { createdAt: 'desc' },
      include: {
        items: true,
        receipts: { orderBy: { createdAt: 'desc' } },
        statusHistory: { orderBy: { createdAt: 'asc' } },
      },
    });

    return orders.map((o) => this.serializeOrder(o));
  }

  async getMyOrderDetail(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    orderId: string,
  ) {
    if (user.actorType !== 'CUSTOMER') {
      throw new ForbiddenException('Este endpoint es exclusivo para compradores de la tienda.');
    }

    const order = await this.prisma.forTenant(tenant.id).order.findFirst({
      where: { id: orderId, customerId: user.sub },
      include: {
        items: true,
        receipts: { orderBy: { createdAt: 'desc' } },
        statusHistory: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!order) {
      throw new NotFoundException('Pedido no encontrado.');
    }

    return this.serializeOrder(order);
  }

  async listMyAddresses(tenant: ResolvedTenantContext, user: AuthenticatedUserContext) {
    if (user.actorType !== 'CUSTOMER') {
      throw new ForbiddenException('Este endpoint es exclusivo para compradores de la tienda.');
    }

    return this.prisma.forTenant(tenant.id).customerAddress.findMany({
      where: { customerId: user.sub },
      orderBy: [{ isDefault: 'desc' }, { label: 'asc' }],
    });
  }

  async createMyAddress(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    dto: CreateCustomerAddressDto,
  ) {
    if (user.actorType !== 'CUSTOMER') {
      throw new ForbiddenException('Este endpoint es exclusivo para compradores de la tienda.');
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.customerAddress.updateMany({
          where: { tenantId: tenant.id, customerId: user.sub },
          data: { isDefault: false },
        });
      }

      return tx.customerAddress.create({
        data: {
          tenantId: tenant.id,
          customerId: user.sub,
          label: dto.label ?? 'Casa',
          recipientName: dto.recipientName,
          phone: dto.phone,
          country: dto.country,
          stateProvince: dto.stateProvince,
          city: dto.city,
          streetLine1: dto.streetLine1,
          streetLine2: dto.streetLine2 ?? null,
          postalCode: dto.postalCode ?? null,
          reference: dto.reference ?? null,
          isDefault: dto.isDefault ?? false,
        },
      });
    });
  }

  async deleteMyAddress(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    addressId: string,
  ) {
    if (user.actorType !== 'CUSTOMER') {
      throw new ForbiddenException('Este endpoint es exclusivo para compradores de la tienda.');
    }

    const db = this.prisma.forTenant(tenant.id);
    const existing = await db.customerAddress.findFirst({
      where: { id: addressId, customerId: user.sub },
    });
    if (!existing) {
      throw new NotFoundException('Dirección no encontrada.');
    }

    await db.customerAddress.delete({ where: { id: addressId } });
    return { deleted: true, id: addressId };
  }

  // ============================================================================
  // SELLER ORDERS INBOX, RECEIPT VALIDATION & ORDER STATE MACHINE
  // ============================================================================

  async listManageOrders(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    query: ListManageOrdersQueryDto,
  ) {
    await this.assertStoreAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const { status, checkoutChannel, search, page = 1, limit = 20 } = query;
    const skip = (page - 1) * limit;
    const db = this.prisma.forTenant(tenant.id);

    const where: Prisma.OrderWhereInput = {};
    if (status) where.status = status;
    if (checkoutChannel) where.checkoutChannel = checkoutChannel;
    if (search) {
      where.OR = [
        { orderNumber: { contains: search, mode: 'insensitive' } },
        { customer: { fullName: { contains: search, mode: 'insensitive' } } },
        { customer: { email: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [items, total] = await Promise.all([
      db.order.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: {
            select: { id: true, fullName: true, email: true, phone: true, customerTier: true },
          },
          items: true,
          receipts: { orderBy: { createdAt: 'desc' } },
          statusHistory: { orderBy: { createdAt: 'asc' } },
        },
      }),
      db.order.count({ where }),
    ]);

    return {
      items: items.map((o) => this.serializeOrder(o)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getManageOrderDetail(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    orderId: string,
  ) {
    await this.assertStoreAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const order = await this.prisma.forTenant(tenant.id).order.findFirst({
      where: { id: orderId },
      include: {
        customer: {
          select: { id: true, fullName: true, email: true, phone: true, customerTier: true },
        },
        items: true,
        receipts: { orderBy: { createdAt: 'desc' } },
        statusHistory: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!order) {
      throw new NotFoundException('Pedido no encontrado en esta tienda.');
    }

    const serialized = this.serializeOrder(order);
    const receiptsWithUrls = await Promise.all(
      serialized.receipts.map(async (r) => {
        try {
          const signed = await this.storageService.createPrivateReadUrl(tenant.id, r.fileKey);
          return { ...r, signedUrl: signed.downloadUrl };
        } catch {
          return { ...r, signedUrl: null };
        }
      }),
    );

    return {
      ...serialized,
      receipts: receiptsWithUrls,
    };
  }

  async reviewOrderReceipt(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    orderId: string,
    receiptId: string,
    dto: ReviewOrderReceiptDto,
  ) {
    await this.assertStoreAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    if (dto.reviewStatus === PaymentReviewStatus.PENDING) {
      throw new BadRequestException('El estado de revisión debe ser APPROVED o REJECTED.');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, tenantId: tenant.id },
        include: {
          items: true,
          customer: { select: { id: true, email: true, fullName: true } },
          tenant: { select: { name: true, slug: true, stockReservationMins: true } },
        },
      });
      if (!order) throw new NotFoundException('Pedido no encontrado.');

      const receipt = await tx.orderPaymentReceipt.findFirst({
        where: { id: receiptId, orderId: order.id, tenantId: tenant.id },
      });
      if (!receipt) throw new NotFoundException('Comprobante no encontrado.');
      if (receipt.reviewStatus !== PaymentReviewStatus.PENDING) {
        throw new ConflictException('Este comprobante ya fue revisado.');
      }

      const now = new Date();
      await tx.orderPaymentReceipt.update({
        where: { id: receipt.id },
        data: {
          reviewStatus: dto.reviewStatus,
          rejectionReason:
            dto.reviewStatus === PaymentReviewStatus.REJECTED
              ? (dto.rejectionReason ?? 'Comprobante inválido.')
              : null,
          reviewedByUserId: user.sub,
          reviewedAt: now,
        },
      });

      if (dto.reviewStatus === PaymentReviewStatus.APPROVED) {
        // Descontar stock físico y liberar stock reservado
        for (const item of order.items) {
          await tx.$executeRaw`
            UPDATE "product_variants"
            SET "stockOnHand" = GREATEST(0, "stockOnHand" - ${item.quantity}),
                "stockReserved" = GREATEST(0, "stockReserved" - ${item.quantity}),
                "updatedAt" = NOW()
            WHERE "id" = ${item.variantId} AND "tenantId" = ${tenant.id}
          `;
        }

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            status: OrderStatus.PAYMENT_VERIFIED,
            reservationExpiresAt: null,
          },
          include: {
            items: true,
            receipts: true,
            statusHistory: { orderBy: { createdAt: 'asc' } },
          },
        });

        if (order.customerId) {
          await tx.storeCustomer.update({
            where: { id: order.customerId },
            data: {
              totalOrders: { increment: 1 },
              totalSpent: { increment: order.grandTotal },
            },
          });
        }

        await tx.orderStatusHistory.create({
          data: {
            orderId: order.id,
            fromStatus: order.status,
            toStatus: OrderStatus.PAYMENT_VERIFIED,
            note: 'Comprobante aprobado y stock físico descontado.',
            changedByActor: 'STORE_OWNER',
          },
        });

        return { updatedOrder, order };
      }

      // REJECTED -> vuelve a PENDING_PAYMENT con nueva ventana de reserva
      const newExpiry = new Date(
        Date.now() + (order.tenant.stockReservationMins || 120) * 60 * 1000,
      );
      const updatedOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.PENDING_PAYMENT,
          reservationExpiresAt: newExpiry,
        },
        include: { items: true, receipts: true, statusHistory: { orderBy: { createdAt: 'asc' } } },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: order.status,
          toStatus: OrderStatus.PENDING_PAYMENT,
          note: `Comprobante rechazado: ${dto.rejectionReason ?? 'Sin detalle.'}`,
          changedByActor: 'STORE_OWNER',
        },
      });

      return { updatedOrder, order };
    });

    const buyerEmail = this.resolveOrderCustomerEmail(result.order);
    const buyerName = this.resolveOrderCustomerName(result.order);

    if (buyerEmail) {
      if (dto.reviewStatus === PaymentReviewStatus.APPROVED) {
        await this.notificationsService.sendOrderPaymentVerified({
          to: buyerEmail,
          customerName: buyerName,
          storeName: result.order.tenant.name,
          orderNumber: result.order.orderNumber,
          grandTotal: Number(result.order.grandTotal).toFixed(2),
          currency: result.order.currency,
        });
      } else {
        const frontendUrl = this.config.get('FRONTEND_URL', { infer: true });
        await this.notificationsService.sendOrderPaymentRejected({
          to: buyerEmail,
          customerName: buyerName,
          storeName: result.order.tenant.name,
          orderNumber: result.order.orderNumber,
          reason: dto.rejectionReason,
          orderUrl: `${frontendUrl}/store/${result.order.tenant.slug}/account`,
        });
      }
    }

    return this.serializeOrder(result.updatedOrder);
  }

  async updateOrderStatus(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    orderId: string,
    dto: UpdateOrderStatusDto,
  ) {
    await this.assertStoreAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, tenantId: tenant.id },
        include: {
          items: true,
          customer: { select: { id: true, email: true, fullName: true } },
          tenant: { select: { name: true, slug: true } },
        },
      });
      if (!order) throw new NotFoundException('Pedido no encontrado.');

      const allowedNext = ALLOWED_ORDER_TRANSITIONS[order.status] ?? [];
      if (!allowedNext.includes(dto.status)) {
        throw new BadRequestException({
          code: 'INVALID_ORDER_TRANSITION',
          message: `Transición inválida de ${order.status} a ${dto.status}. Permitidos: ${allowedNext.join(', ') || 'ninguno'}.`,
        });
      }

      // Efectos atómicos sobre stock según la transición
      if (
        order.status === OrderStatus.PENDING_PAYMENT &&
        dto.status === OrderStatus.PAYMENT_VERIFIED
      ) {
        for (const item of order.items) {
          await tx.$executeRaw`
            UPDATE "product_variants"
            SET "stockOnHand" = GREATEST(0, "stockOnHand" - ${item.quantity}),
                "stockReserved" = GREATEST(0, "stockReserved" - ${item.quantity}),
                "updatedAt" = NOW()
            WHERE "id" = ${item.variantId} AND "tenantId" = ${tenant.id}
          `;
        }
        if (order.customerId) {
          await tx.storeCustomer.update({
            where: { id: order.customerId },
            data: {
              totalOrders: { increment: 1 },
              totalSpent: { increment: order.grandTotal },
            },
          });
        }
      } else if (dto.status === OrderStatus.CANCELLED) {
        if (
          order.status === OrderStatus.PENDING_PAYMENT ||
          order.status === OrderStatus.PAYMENT_UNDER_REVIEW
        ) {
          for (const item of order.items) {
            await tx.$executeRaw`
              UPDATE "product_variants"
              SET "stockReserved" = GREATEST(0, "stockReserved" - ${item.quantity}),
                  "updatedAt" = NOW()
              WHERE "id" = ${item.variantId} AND "tenantId" = ${tenant.id}
            `;
          }
        } else if (
          order.status === OrderStatus.PAYMENT_VERIFIED ||
          order.status === OrderStatus.PREPARING
        ) {
          for (const item of order.items) {
            await tx.$executeRaw`
              UPDATE "product_variants"
              SET "stockOnHand" = "stockOnHand" + ${item.quantity},
                  "updatedAt" = NOW()
              WHERE "id" = ${item.variantId} AND "tenantId" = ${tenant.id}
            `;
          }
        }
      }

      const updatedOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          status: dto.status,
          reservationExpiresAt:
            dto.status === OrderStatus.PAYMENT_VERIFIED || dto.status === OrderStatus.CANCELLED
              ? null
              : order.reservationExpiresAt,
          ...(dto.carrierName !== undefined ? { carrierName: dto.carrierName } : {}),
          ...(dto.trackingCode !== undefined ? { trackingCode: dto.trackingCode } : {}),
          ...(dto.trackingUrl !== undefined ? { trackingUrl: dto.trackingUrl } : {}),
        },
        include: {
          items: true,
          receipts: true,
          statusHistory: { orderBy: { createdAt: 'asc' } },
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: order.status,
          toStatus: dto.status,
          note: dto.note ?? null,
          changedByActor: 'STORE_OWNER',
        },
      });

      return { updatedOrder, order };
    });

    const buyerEmail = this.resolveOrderCustomerEmail(result.order);
    const buyerName = this.resolveOrderCustomerName(result.order);

    if (buyerEmail) {
      if (dto.status === OrderStatus.PAYMENT_VERIFIED) {
        await this.notificationsService.sendOrderPaymentVerified({
          to: buyerEmail,
          customerName: buyerName,
          storeName: result.order.tenant.name,
          orderNumber: result.order.orderNumber,
          grandTotal: Number(result.order.grandTotal).toFixed(2),
          currency: result.order.currency,
        });
      } else {
        await this.notificationsService.sendOrderStatusUpdated({
          to: buyerEmail,
          customerName: buyerName,
          storeName: result.order.tenant.name,
          orderNumber: result.order.orderNumber,
          status: dto.status,
          note: dto.note,
          carrierName: dto.carrierName,
          trackingCode: dto.trackingCode,
          trackingUrl: dto.trackingUrl,
        });
      }
    }

    return this.serializeOrder(result.updatedOrder);
  }

  // ============================================================================
  // BULLMQ EXPIRATION SWEEP FOR UNPAID RESERVATIONS
  // ============================================================================

  async expirePendingReservations(now: Date = new Date()) {
    const expiredOrders = await this.prisma.order.findMany({
      where: {
        status: OrderStatus.PENDING_PAYMENT,
        reservationExpiresAt: { lte: now },
      },
      include: {
        items: true,
        customer: { select: { email: true, fullName: true } },
        tenant: { select: { name: true } },
      },
    });

    let expiredCount = 0;

    for (const order of expiredOrders) {
      await this.prisma.$transaction(async (tx) => {
        const current = await tx.order.findUnique({
          where: { id: order.id },
          select: { status: true },
        });
        if (!current || current.status !== OrderStatus.PENDING_PAYMENT) {
          return;
        }

        for (const item of order.items) {
          await tx.$executeRaw`
            UPDATE "product_variants"
            SET "stockReserved" = GREATEST(0, "stockReserved" - ${item.quantity}),
                "updatedAt" = NOW()
            WHERE "id" = ${item.variantId} AND "tenantId" = ${order.tenantId}
          `;
        }

        await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.CANCELLED, reservationExpiresAt: null },
        });

        await tx.orderStatusHistory.create({
          data: {
            orderId: order.id,
            fromStatus: OrderStatus.PENDING_PAYMENT,
            toStatus: OrderStatus.CANCELLED,
            note: 'Reserva de stock expirada automáticamente por falta de pago.',
            changedByActor: 'SYSTEM',
          },
        });
      });

      const buyerEmail = this.resolveOrderCustomerEmail(order);
      if (buyerEmail) {
        await this.notificationsService.sendOrderStatusUpdated({
          to: buyerEmail,
          customerName: this.resolveOrderCustomerName(order),
          storeName: order.tenant.name,
          orderNumber: order.orderNumber,
          status: OrderStatus.CANCELLED,
          note: 'Tu reserva de stock expiró automáticamente al cumplirse el plazo de pago.',
        });
      }

      expiredCount++;
    }

    if (expiredCount > 0) {
      this.logger.log(`Reservas expiradas liberadas automáticamente: ${expiredCount}`);
    }

    return { expiredCount, executedAt: now.toISOString() };
  }

  private buildWhatsappCheckoutUrl(params: {
    whatsappNumber: string | null;
    storeName: string;
    orderNumber: string;
    customerName: string;
    items: Array<{
      productName: string;
      variantTitle: string;
      sku: string;
      quantity: number;
      appliedUnitPrice: number;
      isWholesaleTierApplied: boolean;
      lineTotal: number;
    }>;
    subtotal: number;
    wholesaleSavings: number;
    couponDiscount: number;
    shippingTotal: number;
    grandTotal: number;
    currency: string;
  }): string | null {
    const cleanDigits = (params.whatsappNumber ?? '').replace(/\D+/g, '');
    if (!cleanDigits) return null;

    const lines = [
      `Hola *${params.storeName}*! Acabo de generar el pedido *${params.orderNumber}*`,
      `Cliente: ${params.customerName}`,
      '',
      '*Detalle de artículos:*',
      ...params.items.map(
        (i) =>
          `• ${i.quantity}x ${i.productName} (${i.variantTitle} · ${i.sku}) — ${i.appliedUnitPrice.toFixed(2)} ${params.currency}${i.isWholesaleTierApplied ? ' [Mayorista]' : ''} = ${i.lineTotal.toFixed(2)} ${params.currency}`,
      ),
      '',
      params.wholesaleSavings > 0
        ? `Ahorro mayorista aplicado: -${params.wholesaleSavings.toFixed(2)} ${params.currency}`
        : null,
      params.couponDiscount > 0
        ? `Cupón descuento: -${params.couponDiscount.toFixed(2)} ${params.currency}`
        : null,
      `Envío: ${params.shippingTotal.toFixed(2)} ${params.currency}`,
      `*TOTAL: ${params.grandTotal.toFixed(2)} ${params.currency}*`,
    ].filter((line): line is string => line !== null);

    return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(lines.join('\n'))}`;
  }

  private assertTenantReceiptKey(tenantId: string, fileKey: string): void {
    const clean = fileKey.trim().replace(/^\/+/, '');
    if (!clean.startsWith(`tenants/${tenantId}/`) || clean.includes('..')) {
      throw new ForbiddenException(
        'La clave del comprobante no corresponde al espacio privado de esta tienda.',
      );
    }
  }

  private resolveOrderCustomerEmail(order: {
    customer?: { email: string } | null;
    shippingAddressJson: Prisma.JsonValue;
  }): string | null {
    if (order.customer?.email) return order.customer.email;
    const addr = order.shippingAddressJson as Record<string, unknown> | null;
    return typeof addr?.guestEmail === 'string' ? addr.guestEmail : null;
  }

  private resolveOrderCustomerName(order: {
    customer?: { fullName: string } | null;
    shippingAddressJson: Prisma.JsonValue;
  }): string {
    if (order.customer?.fullName) return order.customer.fullName;
    const addr = order.shippingAddressJson as Record<string, unknown> | null;
    if (typeof addr?.guestFullName === 'string' && addr.guestFullName) return addr.guestFullName;
    if (typeof addr?.recipientName === 'string' && addr.recipientName) return addr.recipientName;
    return 'Cliente';
  }

  private async assertStoreAccess(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    allowedRoles: TenantMemberRole[],
  ): Promise<void> {
    if (user.role === PlatformRole.SUPER_ADMIN || tenant.ownerId === user.sub) {
      return;
    }

    const membership = await this.prisma.forTenant(tenant.id).tenantMember.findUnique({
      where: {
        tenantId_userId: {
          tenantId: tenant.id,
          userId: user.sub,
        },
      },
    });

    if (!membership || !allowedRoles.includes(membership.role)) {
      throw new ForbiddenException('No tienes permisos para gestionar los pedidos de esta tienda.');
    }
  }

  private serializeOrder<
    T extends {
      subtotal: Prisma.Decimal;
      discountTotal: Prisma.Decimal;
      shippingTotal: Prisma.Decimal;
      grandTotal: Prisma.Decimal;
      items: Array<{
        unitPriceApplied: Prisma.Decimal;
        lineTotal: Prisma.Decimal;
      }>;
      receipts: Array<{
        id: string;
        fileKey: string;
        referenceNumber: string | null;
        amountDeclared: Prisma.Decimal | null;
        reviewStatus: PaymentReviewStatus;
        rejectionReason: string | null;
        reviewedAt: Date | null;
        createdAt: Date;
      }>;
    },
  >(order: T) {
    return {
      ...order,
      subtotal: Number(order.subtotal),
      discountTotal: Number(order.discountTotal),
      shippingTotal: Number(order.shippingTotal),
      grandTotal: Number(order.grandTotal),
      items: order.items.map((i) => ({
        ...i,
        unitPriceApplied: Number(i.unitPriceApplied),
        lineTotal: Number(i.lineTotal),
      })),
      receipts: order.receipts.map((r) => ({
        ...r,
        amountDeclared: r.amountDeclared !== null ? Number(r.amountDeclared) : null,
      })),
    };
  }
}
