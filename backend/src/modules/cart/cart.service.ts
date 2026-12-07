import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CartStatus, DiscountType, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { PrismaService } from '../../database/prisma.service';
import { AddCartItemDto } from './dto/cart.dto';

export interface HydratedCartItem {
  id: string;
  variantId: string;
  productId: string;
  productName: string;
  productSlug: string;
  variantTitle: string;
  sku: string;
  imageUrl: string | null;
  quantity: number;
  productTotalQuantityInCart: number;
  availableStock: number;
  retailUnitPrice: number;
  appliedUnitPrice: number;
  isWholesaleTierApplied: boolean;
  wholesaleTierLabel: string | null;
  lineRetailTotal: number;
  lineTotal: number;
  lineSavings: number;
  nextWholesaleTier: {
    minQuantity: number;
    unitPrice: number;
    unitsNeeded: number;
    label: string | null;
  } | null;
}

export interface HydratedCartSummary {
  cartId: string | null;
  tenantId: string;
  currency: string;
  guestToken: string | null;
  itemsCount: number;
  totalUnits: number;
  retailSubtotal: number;
  subtotal: number;
  wholesaleSavings: number;
  couponCode: string | null;
  couponDiscount: number;
  estimatedTotal: number;
  freeShippingThreshold: number | null;
  amountToFreeShipping: number | null;
  wholesaleRules: {
    minWholesaleQty: number | null;
    minWholesaleAmount: number | null;
    meetsMinQty: boolean;
    meetsMinAmount: boolean;
  };
  items: HydratedCartItem[];
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

@Injectable()
export class CartService {
  constructor(private readonly prisma: PrismaService) {}

  async getCart(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    guestToken: string | undefined,
  ): Promise<HydratedCartSummary> {
    const customerId = user?.actorType === 'CUSTOMER' ? user.sub : undefined;
    const cart = await this.findActiveCart(tenant.id, customerId, guestToken);
    return this.buildCartSummary(tenant, cart, guestToken ?? null);
  }

  async addItem(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    guestToken: string | undefined,
    dto: AddCartItemDto,
  ): Promise<HydratedCartSummary & { message: string }> {
    const customerId = user?.actorType === 'CUSTOMER' ? user.sub : undefined;
    const resolvedGuestToken = customerId ? undefined : (guestToken ?? randomUUID());

    const cartId = await this.prisma.$transaction(async (tx) => {
      const variant = await tx.productVariant.findFirst({
        where: { id: dto.variantId, tenantId: tenant.id, isActive: true },
        include: { product: true },
      });

      if (!variant || !variant.product.isActive) {
        throw new BadRequestException('Producto o variante no disponible.');
      }

      const availableStock = Math.max(0, variant.stockOnHand - variant.stockReserved);

      let cart = await tx.cart.findFirst({
        where: customerId
          ? {
              tenantId: tenant.id,
              customerId,
              status: { in: [CartStatus.ACTIVE, CartStatus.ABANDONED] },
            }
          : { tenantId: tenant.id, guestToken: resolvedGuestToken, status: CartStatus.ACTIVE },
        orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
      });

      if (!cart) {
        cart = await tx.cart.create({
          data: {
            tenantId: tenant.id,
            customerId: customerId ?? null,
            guestToken: resolvedGuestToken ?? null,
            status: CartStatus.ACTIVE,
            lastActivityAt: new Date(),
          },
        });
      } else {
        await tx.cart.update({
          where: { id: cart.id },
          data: { status: CartStatus.ACTIVE, lastActivityAt: new Date() },
        });
      }

      const existingItem = await tx.cartItem.findUnique({
        where: { cartId_variantId: { cartId: cart.id, variantId: dto.variantId } },
      });

      const nextQty = (existingItem?.quantity ?? 0) + dto.quantity;
      if (nextQty > availableStock) {
        throw new BadRequestException(
          `Stock insuficiente. Disponible: ${availableStock} unidades.`,
        );
      }

      await tx.cartItem.upsert({
        where: { cartId_variantId: { cartId: cart.id, variantId: dto.variantId } },
        update: { quantity: nextQty },
        create: { cartId: cart.id, variantId: dto.variantId, quantity: dto.quantity },
      });

      return cart.id;
    });

    const refreshed = await this.loadCartById(tenant.id, cartId);
    const summary = await this.buildCartSummary(tenant, refreshed, resolvedGuestToken ?? null);
    return { message: 'Item added', ...summary };
  }

  async updateItemQuantity(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    guestToken: string | undefined,
    variantId: string,
    quantity: number,
  ): Promise<HydratedCartSummary> {
    const customerId = user?.actorType === 'CUSTOMER' ? user.sub : undefined;
    const cart = await this.findActiveCart(tenant.id, customerId, guestToken);

    if (!cart) {
      throw new NotFoundException('Carrito activo no encontrado.');
    }

    if (quantity <= 0) {
      await this.prisma.cartItem.deleteMany({
        where: { cartId: cart.id, variantId },
      });
    } else {
      const variant = await this.prisma.forTenant(tenant.id).productVariant.findFirst({
        where: { id: variantId, isActive: true },
      });
      if (!variant) {
        throw new NotFoundException('Variante no encontrada.');
      }
      const availableStock = Math.max(0, variant.stockOnHand - variant.stockReserved);
      if (quantity > availableStock) {
        throw new BadRequestException(
          `Stock insuficiente. Disponible: ${availableStock} unidades.`,
        );
      }

      const existing = await this.prisma.cartItem.findUnique({
        where: { cartId_variantId: { cartId: cart.id, variantId } },
      });
      if (!existing) {
        throw new NotFoundException('Artículo no encontrado en el carrito.');
      }

      await this.prisma.cartItem.update({
        where: { cartId_variantId: { cartId: cart.id, variantId } },
        data: { quantity },
      });
    }

    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { lastActivityAt: new Date() },
    });

    const refreshed = await this.loadCartById(tenant.id, cart.id);
    return this.buildCartSummary(tenant, refreshed, cart.guestToken ?? guestToken ?? null);
  }

  async removeItem(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    guestToken: string | undefined,
    variantId: string,
  ): Promise<HydratedCartSummary> {
    return this.updateItemQuantity(tenant, user, guestToken, variantId, 0);
  }

  async applyCoupon(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    guestToken: string | undefined,
    rawCode: string,
  ): Promise<HydratedCartSummary> {
    const customerId = user?.actorType === 'CUSTOMER' ? user.sub : undefined;
    const cart = await this.findActiveCart(tenant.id, customerId, guestToken);
    if (!cart || cart.items.length === 0) {
      throw new BadRequestException('Agrega productos a tu carrito antes de aplicar un cupón.');
    }

    const code = rawCode.trim().toUpperCase();
    const coupon = await this.prisma.forTenant(tenant.id).coupon.findUnique({
      where: { tenantId_code: { tenantId: tenant.id, code } },
    });

    if (!coupon || !coupon.isActive) {
      throw new NotFoundException('Cupón no encontrado o inactivo.');
    }
    if (coupon.expiresAt && coupon.expiresAt < new Date()) {
      throw new BadRequestException('El cupón ha expirado.');
    }
    if (coupon.maxUses && coupon.usedCount >= coupon.maxUses) {
      throw new BadRequestException('El cupón alcanzó su límite máximo de usos.');
    }

    const currentSummary = await this.buildCartSummary(tenant, cart, cart.guestToken ?? null);
    if (
      coupon.minPurchaseAmount !== null &&
      currentSummary.subtotal < Number(coupon.minPurchaseAmount)
    ) {
      throw new BadRequestException(
        `El monto mínimo para usar ${code} es ${Number(coupon.minPurchaseAmount).toFixed(2)} ${tenant.currency}.`,
      );
    }

    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { couponCode: code, lastActivityAt: new Date() },
    });

    const refreshed = await this.loadCartById(tenant.id, cart.id);
    return this.buildCartSummary(tenant, refreshed, cart.guestToken ?? guestToken ?? null);
  }

  async removeCoupon(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    guestToken: string | undefined,
  ): Promise<HydratedCartSummary> {
    const customerId = user?.actorType === 'CUSTOMER' ? user.sub : undefined;
    const cart = await this.findActiveCart(tenant.id, customerId, guestToken);
    if (!cart) {
      return this.buildCartSummary(tenant, null, guestToken ?? null);
    }

    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { couponCode: null, lastActivityAt: new Date() },
    });

    const refreshed = await this.loadCartById(tenant.id, cart.id);
    return this.buildCartSummary(tenant, refreshed, cart.guestToken ?? guestToken ?? null);
  }

  async clearCart(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext | undefined,
    guestToken: string | undefined,
  ): Promise<HydratedCartSummary> {
    const customerId = user?.actorType === 'CUSTOMER' ? user.sub : undefined;
    const cart = await this.findActiveCart(tenant.id, customerId, guestToken);
    if (!cart) {
      return this.buildCartSummary(tenant, null, guestToken ?? null);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { couponCode: null, lastActivityAt: new Date() },
      });
    });

    const refreshed = await this.loadCartById(tenant.id, cart.id);
    return this.buildCartSummary(tenant, refreshed, cart.guestToken ?? guestToken ?? null);
  }

  async mergeGuestCartOnLogin(params: {
    tenantId: string;
    customerId: string;
    guestToken: string;
  }): Promise<void> {
    const db = this.prisma.forTenant(params.tenantId);
    const guestCart = await db.cart.findFirst({
      where: { guestToken: params.guestToken, status: CartStatus.ACTIVE },
      include: { items: { include: { variant: true } } },
    });
    if (!guestCart) return;

    const userCart =
      (await db.cart.findFirst({
        where: { customerId: params.customerId, status: CartStatus.ACTIVE },
        include: { items: true },
      })) ??
      (await db.cart.create({
        data: {
          tenantId: params.tenantId,
          customerId: params.customerId,
          couponCode: guestCart.couponCode,
          status: CartStatus.ACTIVE,
          lastActivityAt: new Date(),
        },
        include: { items: true },
      }));

    const existingQtyByVariant = new Map(userCart.items.map((i) => [i.variantId, i.quantity]));

    for (const item of guestCart.items) {
      const available = Math.max(0, item.variant.stockOnHand - item.variant.stockReserved);
      if (available <= 0) continue;
      const mergedQty = Math.min(
        available,
        (existingQtyByVariant.get(item.variantId) ?? 0) + item.quantity,
      );

      await db.cartItem.upsert({
        where: { cartId_variantId: { cartId: userCart.id, variantId: item.variantId } },
        update: { quantity: mergedQty },
        create: { cartId: userCart.id, variantId: item.variantId, quantity: mergedQty },
      });
    }

    if (!userCart.couponCode && guestCart.couponCode) {
      await db.cart.update({
        where: { id: userCart.id },
        data: { couponCode: guestCart.couponCode, lastActivityAt: new Date() },
      });
    }

    await db.cart.delete({ where: { id: guestCart.id } });
  }

  /**
   * Recalcula el carrito completo aplicando tramos mayoristas B2B acumulados por producto,
   * cupones vigentes, umbral de envío gratis y mínimos mayoristas de la tienda.
   */
  async buildCartSummary(
    tenant: ResolvedTenantContext,
    cart: Awaited<ReturnType<CartService['loadCartById']>>,
    fallbackGuestToken: string | null,
  ): Promise<HydratedCartSummary> {
    const db = this.prisma.forTenant(tenant.id);
    const [tenantMeta, shippingZones] = await Promise.all([
      this.prisma.tenant.findUnique({
        where: { id: tenant.id },
        select: { currency: true, minWholesaleAmount: true, minWholesaleQty: true },
      }),
      db.shippingZone.findMany({
        where: { isActive: true, isLocalPickup: false, freeShippingThreshold: { not: null } },
        select: { freeShippingThreshold: true },
      }),
    ]);

    const currency = tenantMeta?.currency ?? tenant.currency ?? 'USD';
    const minWholesaleQty = tenantMeta?.minWholesaleQty ?? null;
    const minWholesaleAmount =
      tenantMeta?.minWholesaleAmount !== null && tenantMeta?.minWholesaleAmount !== undefined
        ? Number(tenantMeta.minWholesaleAmount)
        : null;

    const thresholds = shippingZones
      .map((z) => (z.freeShippingThreshold !== null ? Number(z.freeShippingThreshold) : null))
      .filter((v): v is number => v !== null && v > 0);
    const freeShippingThreshold = thresholds.length > 0 ? Math.min(...thresholds) : null;

    if (!cart || cart.items.length === 0) {
      return {
        cartId: cart?.id ?? null,
        tenantId: tenant.id,
        currency,
        guestToken: cart?.guestToken ?? fallbackGuestToken,
        itemsCount: 0,
        totalUnits: 0,
        retailSubtotal: 0,
        subtotal: 0,
        wholesaleSavings: 0,
        couponCode: null,
        couponDiscount: 0,
        estimatedTotal: 0,
        freeShippingThreshold,
        amountToFreeShipping: freeShippingThreshold,
        wholesaleRules: {
          minWholesaleQty,
          minWholesaleAmount,
          meetsMinQty: minWholesaleQty === null,
          meetsMinAmount: minWholesaleAmount === null,
        },
        items: [],
      };
    }

    // 1. Acumular unidades totales por productId (combinando variantes talla/color!)
    const productQtyTotals = new Map<string, number>();
    for (const item of cart.items) {
      const pid = item.variant.productId;
      productQtyTotals.set(pid, (productQtyTotals.get(pid) ?? 0) + item.quantity);
    }

    // 2. Calcular precio aplicado por línea + ahorro B2B + siguiente tramo disponible
    const hydratedItems: HydratedCartItem[] = cart.items.map((item) => {
      const product = item.variant.product;
      const productTotalQty = productQtyTotals.get(product.id) ?? item.quantity;
      const retailUnitPrice = Number(item.variant.retailPrice);
      const sortedTiers = [...product.wholesaleTiers].sort((a, b) => a.minQuantity - b.minQuantity);

      const matchedTier = sortedTiers.find(
        (t) =>
          productTotalQty >= t.minQuantity &&
          (t.maxQuantity === null || productTotalQty <= t.maxQuantity),
      );

      const appliedUnitPrice =
        matchedTier && Number(matchedTier.unitPrice) < retailUnitPrice
          ? Number(matchedTier.unitPrice)
          : retailUnitPrice;
      const isWholesaleTierApplied = appliedUnitPrice < retailUnitPrice;

      const nextTierRaw = sortedTiers.find(
        (t) => t.minQuantity > productTotalQty && Number(t.unitPrice) < appliedUnitPrice,
      );

      const lineRetailTotal = roundMoney(retailUnitPrice * item.quantity);
      const lineTotal = roundMoney(appliedUnitPrice * item.quantity);
      const lineSavings = roundMoney(Math.max(0, lineRetailTotal - lineTotal));

      return {
        id: item.id,
        variantId: item.variantId,
        productId: product.id,
        productName: product.name,
        productSlug: product.slug,
        variantTitle: item.variant.title,
        sku: item.variant.sku,
        imageUrl: product.images[0]?.url ?? null,
        quantity: item.quantity,
        productTotalQuantityInCart: productTotalQty,
        availableStock: Math.max(0, item.variant.stockOnHand - item.variant.stockReserved),
        retailUnitPrice,
        appliedUnitPrice,
        isWholesaleTierApplied,
        wholesaleTierLabel: isWholesaleTierApplied
          ? (matchedTier?.label ?? 'Precio Mayorista')
          : null,
        lineRetailTotal,
        lineTotal,
        lineSavings,
        nextWholesaleTier: nextTierRaw
          ? {
              minQuantity: nextTierRaw.minQuantity,
              unitPrice: Number(nextTierRaw.unitPrice),
              unitsNeeded: nextTierRaw.minQuantity - productTotalQty,
              label: nextTierRaw.label,
            }
          : null,
      };
    });

    const totalUnits = hydratedItems.reduce((acc, i) => acc + i.quantity, 0);
    const retailSubtotal = roundMoney(hydratedItems.reduce((acc, i) => acc + i.lineRetailTotal, 0));
    const subtotal = roundMoney(hydratedItems.reduce((acc, i) => acc + i.lineTotal, 0));
    const wholesaleSavings = roundMoney(Math.max(0, retailSubtotal - subtotal));

    // 3. Evaluar cupón si está aplicado
    let appliedCouponCode: string | null = null;
    let couponDiscount = 0;

    if (cart.couponCode) {
      const coupon = await db.coupon.findUnique({
        where: { tenantId_code: { tenantId: tenant.id, code: cart.couponCode } },
      });
      const isCouponValid =
        coupon &&
        coupon.isActive &&
        (!coupon.expiresAt || coupon.expiresAt >= new Date()) &&
        (!coupon.maxUses || coupon.usedCount < coupon.maxUses) &&
        (coupon.minPurchaseAmount === null || subtotal >= Number(coupon.minPurchaseAmount));

      if (isCouponValid) {
        appliedCouponCode = coupon.code;
        couponDiscount =
          coupon.discountType === DiscountType.PERCENTAGE
            ? roundMoney(subtotal * (Number(coupon.value) / 100))
            : roundMoney(Math.min(subtotal, Number(coupon.value)));
      }
    }

    const estimatedTotal = roundMoney(Math.max(0, subtotal - couponDiscount));
    const amountToFreeShipping =
      freeShippingThreshold !== null
        ? roundMoney(Math.max(0, freeShippingThreshold - estimatedTotal))
        : null;

    return {
      cartId: cart.id,
      tenantId: tenant.id,
      currency,
      guestToken: cart.guestToken ?? fallbackGuestToken,
      itemsCount: hydratedItems.length,
      totalUnits,
      retailSubtotal,
      subtotal,
      wholesaleSavings,
      couponCode: appliedCouponCode,
      couponDiscount,
      estimatedTotal,
      freeShippingThreshold,
      amountToFreeShipping,
      wholesaleRules: {
        minWholesaleQty,
        minWholesaleAmount,
        meetsMinQty: minWholesaleQty === null || totalUnits >= minWholesaleQty,
        meetsMinAmount: minWholesaleAmount === null || estimatedTotal >= minWholesaleAmount,
      },
      items: hydratedItems,
    };
  }

  private async findActiveCart(
    tenantId: string,
    customerId: string | undefined,
    guestToken: string | undefined,
  ) {
    if (!customerId && !guestToken) {
      return null;
    }

    const where: Prisma.CartWhereInput = customerId
      ? { tenantId, customerId, status: { in: [CartStatus.ACTIVE, CartStatus.ABANDONED] } }
      : { tenantId, guestToken, status: CartStatus.ACTIVE };

    return this.prisma.cart.findFirst({
      where,
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
      include: this.cartInclude,
    });
  }

  async loadCartById(tenantId: string, cartId: string) {
    return this.prisma.cart.findFirst({
      where: { id: cartId, tenantId },
      include: this.cartInclude,
    });
  }

  private readonly cartInclude = {
    items: {
      orderBy: { addedAt: 'asc' as const },
      include: {
        variant: {
          include: {
            product: {
              include: {
                images: { orderBy: { sortOrder: 'asc' as const }, take: 1 },
                wholesaleTiers: { orderBy: { minQuantity: 'asc' as const } },
              },
            },
          },
        },
      },
    },
  };
}
