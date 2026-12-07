import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DiscountType, OrderStatus, PlatformRole, Prisma, TenantMemberRole } from '@prisma/client';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { PrismaService } from '../../database/prisma.service';
import { CSV_TEMPLATE_COLUMNS } from '../csv-import/csv-import.constants';
import { escapeCsvCell } from '../csv-import/csv-parser.util';
import {
  CreateCouponDto,
  CreateProductReviewDto,
  CustomersReportQueryDto,
  ListReviewsQueryDto,
  SalesReportQueryDto,
  UpdateCouponDto,
} from './dto/growth.dto';

@Injectable()
export class GrowthService {
  constructor(private readonly prisma: PrismaService) {}

  // ============================================================================
  // 1. COUPONS CRUD (STORE OWNER)
  // ============================================================================

  async listCoupons(tenant: ResolvedTenantContext, user: AuthenticatedUserContext) {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const now = new Date();
    const coupons = await this.prisma.forTenant(tenant.id).coupon.findMany({
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
    });

    return coupons.map((c) => ({
      ...c,
      value: Number(c.value),
      minPurchaseAmount: c.minPurchaseAmount !== null ? Number(c.minPurchaseAmount) : null,
      isExpired: Boolean(c.expiresAt && c.expiresAt < now),
      isExhausted: Boolean(c.maxUses !== null && c.usedCount >= c.maxUses),
    }));
  }

  async createCoupon(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    dto: CreateCouponDto,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);

    if (dto.discountType === DiscountType.PERCENTAGE && dto.value > 100) {
      throw new BadRequestException('Un cupón porcentual no puede superar el 100%.');
    }

    const code = dto.code.trim().toUpperCase();
    const db = this.prisma.forTenant(tenant.id);

    const duplicate = await db.coupon.findUnique({
      where: { tenantId_code: { tenantId: tenant.id, code } },
    });
    if (duplicate) {
      throw new ConflictException(`Ya existe un cupón con el código ${code} en tu tienda.`);
    }

    const created = await db.coupon.create({
      data: {
        tenantId: tenant.id,
        code,
        discountType: dto.discountType,
        value: dto.value,
        minPurchaseAmount: dto.minPurchaseAmount ?? null,
        maxUses: dto.maxUses ?? null,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        isActive: dto.isActive ?? true,
      },
    });

    return {
      ...created,
      value: Number(created.value),
      minPurchaseAmount:
        created.minPurchaseAmount !== null ? Number(created.minPurchaseAmount) : null,
    };
  }

  async updateCoupon(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    couponId: string,
    dto: UpdateCouponDto,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);
    const db = this.prisma.forTenant(tenant.id);

    const existing = await db.coupon.findFirst({ where: { id: couponId } });
    if (!existing) {
      throw new NotFoundException('Cupón no encontrado en esta tienda.');
    }

    const nextType = dto.discountType ?? existing.discountType;
    const nextValue = dto.value ?? Number(existing.value);
    if (nextType === DiscountType.PERCENTAGE && nextValue > 100) {
      throw new BadRequestException('Un cupón porcentual no puede superar el 100%.');
    }

    const updated = await db.coupon.update({
      where: { id: couponId },
      data: {
        ...(dto.discountType !== undefined ? { discountType: dto.discountType } : {}),
        ...(dto.value !== undefined ? { value: dto.value } : {}),
        ...(dto.minPurchaseAmount !== undefined
          ? { minPurchaseAmount: dto.minPurchaseAmount }
          : {}),
        ...(dto.maxUses !== undefined ? { maxUses: dto.maxUses } : {}),
        ...(dto.expiresAt !== undefined
          ? { expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });

    return {
      ...updated,
      value: Number(updated.value),
      minPurchaseAmount:
        updated.minPurchaseAmount !== null ? Number(updated.minPurchaseAmount) : null,
    };
  }

  async deleteCoupon(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    couponId: string,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);
    const db = this.prisma.forTenant(tenant.id);

    const existing = await db.coupon.findFirst({ where: { id: couponId } });
    if (!existing) {
      throw new NotFoundException('Cupón no encontrado en esta tienda.');
    }

    await db.coupon.delete({ where: { id: couponId } });
    return { deleted: true, id: couponId };
  }

  // ============================================================================
  // 2. WISHLIST (STORE CUSTOMER)
  // ============================================================================

  async listWishlist(tenant: ResolvedTenantContext, user: AuthenticatedUserContext) {
    this.assertCustomer(user);

    const rows = await this.prisma.forTenant(tenant.id).wishlistItem.findMany({
      where: { customerId: user.sub },
      orderBy: { createdAt: 'desc' },
      include: {
        product: {
          include: {
            category: { select: { id: true, name: true, slug: true } },
            images: { orderBy: { sortOrder: 'asc' }, take: 1 },
            variants: { where: { isActive: true } },
            wholesaleTiers: { orderBy: { minQuantity: 'asc' } },
          },
        },
      },
    });

    return rows
      .filter((row) => row.product.isActive)
      .map((row) => {
        const variants = row.product.variants;
        const lowestRetailPrice =
          variants.length > 0 ? Math.min(...variants.map((v) => Number(v.retailPrice))) : 0;
        const lowestWholesalePrice =
          row.product.wholesaleTiers.length > 0
            ? Math.min(...row.product.wholesaleTiers.map((t) => Number(t.unitPrice)))
            : null;
        const inStock = variants.some((v) => v.stockOnHand - v.stockReserved > 0);

        return {
          id: row.id,
          productId: row.productId,
          addedAt: row.createdAt,
          product: {
            id: row.product.id,
            slug: row.product.slug,
            name: row.product.name,
            brand: row.product.brand,
            category: row.product.category,
            imageUrl: row.product.images[0]?.url ?? null,
            lowestRetailPrice,
            lowestWholesalePrice,
            inStock,
            variantsCount: variants.length,
          },
        };
      });
  }

  async addToWishlist(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    productId: string,
  ) {
    this.assertCustomer(user);
    const db = this.prisma.forTenant(tenant.id);

    const product = await db.product.findFirst({
      where: { id: productId, isActive: true },
      select: { id: true },
    });
    if (!product) {
      throw new NotFoundException('Producto no encontrado en esta tienda.');
    }

    const existing = await db.wishlistItem.findUnique({
      where: { customerId_productId: { customerId: user.sub, productId } },
    });

    if (!existing) {
      await db.wishlistItem.create({
        data: {
          tenantId: tenant.id,
          customerId: user.sub,
          productId,
        },
      });
    }

    return { productId, wishlisted: true };
  }

  async removeFromWishlist(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    productId: string,
  ) {
    this.assertCustomer(user);
    await this.prisma.forTenant(tenant.id).wishlistItem.deleteMany({
      where: { customerId: user.sub, productId },
    });
    return { productId, wishlisted: false };
  }

  // ============================================================================
  // 3. VERIFIED PRODUCT REVIEWS (DELIVERED ORDERS ONLY — HU-22)
  // ============================================================================

  async listEligibleReviews(tenant: ResolvedTenantContext, user: AuthenticatedUserContext) {
    this.assertCustomer(user);
    const db = this.prisma.forTenant(tenant.id);

    const [deliveredOrders, existingReviews] = await Promise.all([
      db.order.findMany({
        where: { customerId: user.sub, status: OrderStatus.DELIVERED },
        orderBy: { updatedAt: 'desc' },
        include: {
          items: {
            include: {
              variant: {
                select: {
                  productId: true,
                  product: {
                    select: {
                      id: true,
                      name: true,
                      slug: true,
                      images: { orderBy: { sortOrder: 'asc' }, take: 1 },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      db.productReview.findMany({
        where: { customerId: user.sub },
        select: { orderId: true, productId: true },
      }),
    ]);

    const reviewedKeys = new Set(existingReviews.map((r) => `${r.orderId}:${r.productId}`));
    const seenPairs = new Set<string>();
    const eligible: Array<{
      orderId: string;
      orderNumber: string;
      deliveredAt: Date;
      productId: string;
      productName: string;
      productSlug: string;
      imageUrl: string | null;
    }> = [];

    for (const order of deliveredOrders) {
      for (const item of order.items) {
        const product = item.variant.product;
        const pairKey = `${order.id}:${product.id}`;
        if (reviewedKeys.has(pairKey) || seenPairs.has(pairKey)) {
          continue;
        }
        seenPairs.add(pairKey);
        eligible.push({
          orderId: order.id,
          orderNumber: order.orderNumber,
          deliveredAt: order.updatedAt,
          productId: product.id,
          productName: product.name,
          productSlug: product.slug,
          imageUrl: product.images[0]?.url ?? null,
        });
      }
    }

    return eligible;
  }

  async createVerifiedReview(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    dto: CreateProductReviewDto,
  ) {
    this.assertCustomer(user);
    const db = this.prisma.forTenant(tenant.id);

    const order = await db.order.findFirst({
      where: { id: dto.orderId, customerId: user.sub },
      include: {
        items: {
          include: {
            variant: { select: { productId: true } },
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Pedido no encontrado en tu cuenta.');
    }

    if (order.status !== OrderStatus.DELIVERED) {
      throw new BadRequestException({
        code: 'REVIEW_ORDER_NOT_DELIVERED',
        message: 'Solo puedes calificar productos de pedidos en estado ENTREGADO (DELIVERED).',
      });
    }

    const containsProduct = order.items.some((item) => item.variant.productId === dto.productId);
    if (!containsProduct) {
      throw new BadRequestException('El producto indicado no forma parte de este pedido.');
    }

    const existing = await db.productReview.findUnique({
      where: {
        orderId_productId_customerId: {
          orderId: dto.orderId,
          productId: dto.productId,
          customerId: user.sub,
        },
      },
    });

    if (existing) {
      throw new ConflictException('Ya publicaste una reseña verificada para este producto.');
    }

    return db.productReview.create({
      data: {
        tenantId: tenant.id,
        orderId: dto.orderId,
        productId: dto.productId,
        customerId: user.sub,
        rating: dto.rating,
        comment: dto.comment?.trim() || null,
        isPublished: true,
      },
      include: {
        product: { select: { id: true, name: true, slug: true } },
      },
    });
  }

  async listStoreReviewsForModeration(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    query: ListReviewsQueryDto,
  ) {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const db = this.prisma.forTenant(tenant.id);

    const [items, total] = await Promise.all([
      db.productReview.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          product: { select: { id: true, name: true, slug: true } },
          customer: { select: { id: true, fullName: true, email: true } },
        },
      }),
      db.productReview.count(),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async toggleReviewVisibility(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    reviewId: string,
    isPublished: boolean,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);
    const db = this.prisma.forTenant(tenant.id);

    const existing = await db.productReview.findFirst({ where: { id: reviewId } });
    if (!existing) {
      throw new NotFoundException('Reseña no encontrada en esta tienda.');
    }

    return db.productReview.update({
      where: { id: reviewId },
      data: { isPublished },
    });
  }

  // ============================================================================
  // 4. CSV REPORTS EXPORT (UTF-8 BOM + FORMULA INJECTION PROTECTION)
  // ============================================================================

  async exportSalesCsv(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    query: SalesReportQueryDto,
  ): Promise<{ filename: string; content: string }> {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const where: Prisma.OrderWhereInput = {};
    if (query.status) {
      where.status = query.status;
    }
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }

    const orders = await this.prisma.forTenant(tenant.id).order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        customer: { select: { fullName: true, email: true, customerTier: true } },
        _count: { select: { items: true } },
      },
      take: 5000,
    });

    const header = [
      'order_number',
      'created_at',
      'status',
      'checkout_channel',
      'customer_name',
      'customer_email',
      'customer_tier',
      'items_count',
      'subtotal',
      'discount_total',
      'shipping_total',
      'grand_total',
      'currency',
      'coupon_code',
      'payment_method',
      'tracking_code',
    ].join(',');

    const lines = orders.map((order) =>
      [
        escapeCsvCell(order.orderNumber),
        escapeCsvCell(order.createdAt.toISOString(), false),
        escapeCsvCell(order.status, false),
        escapeCsvCell(order.checkoutChannel, false),
        escapeCsvCell(order.customer?.fullName ?? 'Invitado'),
        escapeCsvCell(order.customer?.email ?? ''),
        escapeCsvCell(order.customer?.customerTier ?? 'RETAIL', false),
        escapeCsvCell(order._count.items, false),
        escapeCsvCell(Number(order.subtotal).toFixed(2), false),
        escapeCsvCell(Number(order.discountTotal).toFixed(2), false),
        escapeCsvCell(Number(order.shippingTotal).toFixed(2), false),
        escapeCsvCell(Number(order.grandTotal).toFixed(2), false),
        escapeCsvCell(order.currency, false),
        escapeCsvCell(order.couponCodeApplied ?? ''),
        escapeCsvCell(order.paymentMethodTitle ?? ''),
        escapeCsvCell(order.trackingCode ?? ''),
      ].join(','),
    );

    return {
      filename: `ventas-${tenant.slug}-${new Date().toISOString().slice(0, 10)}.csv`,
      content: `\uFEFF${[header, ...lines].join('\r\n')}\r\n`,
    };
  }

  async exportCustomersCsv(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    query: CustomersReportQueryDto,
  ): Promise<{ filename: string; content: string }> {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const customers = await this.prisma.forTenant(tenant.id).storeCustomer.findMany({
      where: query.tier ? { customerTier: query.tier } : undefined,
      orderBy: [{ totalSpent: 'desc' }, { createdAt: 'desc' }],
      take: 5000,
    });

    const header = [
      'full_name',
      'email',
      'phone',
      'tax_id',
      'customer_tier',
      'total_orders',
      'total_spent',
      'created_at',
    ].join(',');

    const lines = customers.map((c) =>
      [
        escapeCsvCell(c.fullName),
        escapeCsvCell(c.email),
        escapeCsvCell(c.phone ?? ''),
        escapeCsvCell(c.taxId ?? ''),
        escapeCsvCell(c.customerTier, false),
        escapeCsvCell(c.totalOrders, false),
        escapeCsvCell(Number(c.totalSpent).toFixed(2), false),
        escapeCsvCell(c.createdAt.toISOString(), false),
      ].join(','),
    );

    return {
      filename: `clientes-${tenant.slug}-${new Date().toISOString().slice(0, 10)}.csv`,
      content: `\uFEFF${[header, ...lines].join('\r\n')}\r\n`,
    };
  }

  async exportCatalogCsv(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
  ): Promise<{ filename: string; content: string }> {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const products = await this.prisma.forTenant(tenant.id).product.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      include: {
        category: { select: { slug: true } },
        variants: { where: { isActive: true }, orderBy: { sku: 'asc' } },
        wholesaleTiers: { orderBy: { minQuantity: 'asc' } },
      },
      take: 5000,
    });

    const header = CSV_TEMPLATE_COLUMNS.join(',');
    const lines: string[] = [];

    for (const product of products) {
      const tiersStr = product.wholesaleTiers
        .map((t) => {
          const range = t.maxQuantity ? `${t.minQuantity}-${t.maxQuantity}` : `${t.minQuantity}+`;
          return `${range}:${Number(t.unitPrice).toFixed(2)}${t.label ? `:${t.label}` : ''}`;
        })
        .join('|');

      for (const variant of product.variants) {
        lines.push(
          [
            escapeCsvCell(product.slug),
            escapeCsvCell(product.name),
            escapeCsvCell(product.category?.slug ?? ''),
            escapeCsvCell(product.brand ?? ''),
            escapeCsvCell(product.shortDescription ?? ''),
            escapeCsvCell(product.isWholesaleOnly ? 'true' : 'false', false),
            escapeCsvCell(product.minOrderQty, false),
            escapeCsvCell(product.isFeatured ? 'true' : 'false', false),
            escapeCsvCell(variant.sku),
            escapeCsvCell(variant.title),
            escapeCsvCell(JSON.stringify(variant.attributes ?? {}), false),
            escapeCsvCell(Number(variant.retailPrice).toFixed(2), false),
            escapeCsvCell(
              variant.compareAtPrice !== null ? Number(variant.compareAtPrice).toFixed(2) : '',
              false,
            ),
            escapeCsvCell(variant.stockOnHand, false),
            escapeCsvCell(variant.lowStockThreshold, false),
            escapeCsvCell(tiersStr),
          ].join(','),
        );
      }
    }

    return {
      filename: `catalogo-${tenant.slug}-${new Date().toISOString().slice(0, 10)}.csv`,
      content: `\uFEFF${[header, ...lines].join('\r\n')}\r\n`,
    };
  }

  private assertCustomer(user: AuthenticatedUserContext): void {
    if (user.actorType !== 'CUSTOMER') {
      throw new ForbiddenException(
        'Esta acción requiere iniciar sesión como comprador de la tienda.',
      );
    }
  }

  private async assertTenantAccess(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    allowedRoles: TenantMemberRole[],
  ): Promise<void> {
    if (user.role === PlatformRole.SUPER_ADMIN) {
      return;
    }
    const membership = await this.prisma.forTenant(tenant.id).tenantMember.findFirst({
      where: { userId: user.sub, role: { in: allowedRoles } },
    });
    if (!membership) {
      throw new ForbiddenException('No tienes permisos administrativos en esta tienda.');
    }
  }
}
