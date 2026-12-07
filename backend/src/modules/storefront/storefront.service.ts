import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DiscountType, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { StorefrontProductsQueryDto, ValidateCouponDto } from './dto/storefront.dto';

@Injectable()
export class StorefrontService {
  constructor(private readonly prisma: PrismaService) {}

  async getConfig(tenantId: string) {
    const db = this.prisma.forTenant(tenantId);
    const tenant = await db.tenant.findUnique({
      where: { id: tenantId },
      include: {
        theme: true,
        customDomains: true,
      },
    });

    if (!tenant) throw new NotFoundException('Tienda no encontrada.');

    const [paymentMethods, shippingZones, categories] = await Promise.all([
      db.storePaymentMethod.findMany({
        where: { tenantId, isActive: true },
        orderBy: { title: 'asc' },
      }),
      db.shippingZone.findMany({
        where: { tenantId, isActive: true },
        orderBy: [{ isLocalPickup: 'desc' }, { flatRate: 'asc' }],
      }),
      db.category.findMany({
        where: { tenantId, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { _count: { select: { products: true } } },
      }),
    ]);

    return {
      ...tenant,
      minWholesaleAmount:
        tenant.minWholesaleAmount !== null ? Number(tenant.minWholesaleAmount) : null,
      paymentMethods,
      shippingZones: shippingZones.map((z) => ({
        ...z,
        flatRate: Number(z.flatRate),
        freeShippingThreshold:
          z.freeShippingThreshold !== null ? Number(z.freeShippingThreshold) : null,
      })),
      categories,
    };
  }

  async validateCoupon(tenantId: string, dto: ValidateCouponDto) {
    const db = this.prisma.forTenant(tenantId);
    const coupon = await db.coupon.findUnique({
      where: { tenantId_code: { tenantId, code: dto.code.trim().toUpperCase() } },
    });

    if (!coupon || !coupon.isActive) throw new NotFoundException('Cupón no encontrado o inválido.');
    if (coupon.expiresAt && coupon.expiresAt < new Date())
      throw new BadRequestException('Cupón expirado.');
    if (coupon.maxUses && coupon.usedCount >= coupon.maxUses)
      throw new BadRequestException('Cupón agotado.');
    if (
      coupon.minPurchaseAmount &&
      dto.subtotal !== undefined &&
      dto.subtotal < Number(coupon.minPurchaseAmount)
    ) {
      throw new BadRequestException('Subtotal insuficiente para aplicar cupón.');
    }

    let discountAmount: number;
    if (coupon.discountType === DiscountType.PERCENTAGE) {
      discountAmount = (dto.subtotal ?? 0) * (Number(coupon.value) / 100);
    } else {
      discountAmount = Math.min(dto.subtotal ?? Number(coupon.value), Number(coupon.value));
    }

    return {
      valid: true,
      code: coupon.code,
      discountType: coupon.discountType,
      value: Number(coupon.value),
      discountAmount: Math.round(discountAmount * 100) / 100,
      finalSubtotal: Math.max(0, Math.round(((dto.subtotal ?? 0) - discountAmount) * 100) / 100),
      minPurchaseAmount: coupon.minPurchaseAmount ? Number(coupon.minPurchaseAmount) : null,
    };
  }

  async listProducts(tenantId: string, query: StorefrontProductsQueryDto) {
    const {
      search,
      categoryId,
      categorySlug,
      featured,
      inStock,
      wholesaleOnly,
      minPrice,
      maxPrice,
      sort = 'featured',
      page = 1,
      limit = 20,
    } = query;
    const db = this.prisma.forTenant(tenantId);
    const skip = (page - 1) * limit;

    const where: Prisma.ProductWhereInput = { isActive: true };
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { shortDescription: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
        { variants: { some: { sku: { contains: search, mode: 'insensitive' } } } },
      ];
    }
    if (categoryId) where.categoryId = categoryId;
    if (categorySlug) where.category = { slug: categorySlug };
    if (featured !== undefined) where.isFeatured = featured;
    if (wholesaleOnly !== undefined) where.isWholesaleOnly = wholesaleOnly;

    const variantFilter: Prisma.ProductVariantWhereInput = { isActive: true };
    if (minPrice !== undefined || maxPrice !== undefined) {
      variantFilter.retailPrice = {
        ...(minPrice !== undefined ? { gte: minPrice } : {}),
        ...(maxPrice !== undefined ? { lte: maxPrice } : {}),
      };
    }
    if (inStock) {
      variantFilter.stockOnHand = { gt: 0 };
    }
    if (minPrice !== undefined || maxPrice !== undefined || inStock) {
      where.variants = { some: variantFilter };
    }

    let orderBy: Prisma.ProductOrderByWithRelationInput[] = [
      { isFeatured: 'desc' },
      { createdAt: 'desc' },
    ];
    if (sort === 'newest') orderBy = [{ createdAt: 'desc' }];
    else if (sort === 'name_asc') orderBy = [{ name: 'asc' }];

    const [rawItems, total] = await Promise.all([
      db.product.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          category: { select: { id: true, name: true, slug: true } },
          images: { orderBy: { sortOrder: 'asc' } },
          variants: { where: { isActive: true }, orderBy: { createdAt: 'asc' } },
          wholesaleTiers: { orderBy: { minQuantity: 'asc' } },
          reviews: { where: { isPublished: true }, select: { rating: true } },
        },
      }),
      db.product.count({ where }),
    ]);

    const items = rawItems.map((p) => this.serializePublicProduct(p));

    if (sort === 'price_asc') {
      items.sort((a, b) => a.lowestRetailPrice - b.lowestRetailPrice);
    } else if (sort === 'price_desc') {
      items.sort((a, b) => b.lowestRetailPrice - a.lowestRetailPrice);
    }

    return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getProductBySlug(tenantId: string, slug: string) {
    const db = this.prisma.forTenant(tenantId);
    const product = await db.product.findFirst({
      where: { tenantId, slug, isActive: true },
      include: {
        category: true,
        images: { orderBy: { sortOrder: 'asc' } },
        variants: { where: { isActive: true }, orderBy: { createdAt: 'asc' } },
        wholesaleTiers: { orderBy: { minQuantity: 'asc' } },
        reviews: { where: { isPublished: true }, select: { rating: true } },
      },
    });
    if (!product) throw new NotFoundException('Producto no encontrado.');
    return this.serializePublicProduct(product);
  }

  async listProductReviews(tenantId: string, productId: string) {
    const db = this.prisma.forTenant(tenantId);
    const product = await db.product.findFirst({
      where: { id: productId, isActive: true },
      select: { id: true, name: true },
    });
    if (!product) {
      throw new NotFoundException('Producto no encontrado.');
    }

    const reviews = await db.productReview.findMany({
      where: { productId, isPublished: true },
      orderBy: { createdAt: 'desc' },
      include: {
        customer: { select: { fullName: true } },
      },
      take: 100,
    });

    const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let sum = 0;
    for (const r of reviews) {
      sum += r.rating;
      if (distribution[r.rating] !== undefined) {
        distribution[r.rating]++;
      }
    }

    const reviewsCount = reviews.length;
    const averageRating = reviewsCount > 0 ? Math.round((sum / reviewsCount) * 10) / 10 : null;

    return {
      productId: product.id,
      productName: product.name,
      averageRating,
      reviewsCount,
      distribution,
      items: reviews.map((r) => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment,
        authorName: r.customer.fullName,
        verifiedPurchase: true,
        createdAt: r.createdAt,
      })),
    };
  }

  private serializePublicProduct<
    T extends {
      variants: Array<{
        retailPrice: Prisma.Decimal;
        compareAtPrice: Prisma.Decimal | null;
        stockOnHand: number;
        stockReserved: number;
      }>;
      wholesaleTiers: Array<{
        id: string;
        minQuantity: number;
        maxQuantity: number | null;
        unitPrice: Prisma.Decimal;
        label: string | null;
      }>;
      reviews?: Array<{ rating: number }>;
    },
  >(product: T) {
    const { reviews, ...rest } = product;
    const variants = product.variants.map((v) => ({
      ...v,
      retailPrice: Number(v.retailPrice),
      compareAtPrice: v.compareAtPrice !== null ? Number(v.compareAtPrice) : null,
      availableStock: Math.max(0, v.stockOnHand - v.stockReserved),
    }));
    const lowestRetailPrice =
      variants.length > 0 ? Math.min(...variants.map((v) => v.retailPrice)) : 0;
    const wholesaleTiers = product.wholesaleTiers.map((t) => ({
      id: t.id,
      minQuantity: t.minQuantity,
      maxQuantity: t.maxQuantity,
      unitPrice: Number(t.unitPrice),
      label: t.label,
    }));
    const lowestWholesalePrice =
      wholesaleTiers.length > 0 ? Math.min(...wholesaleTiers.map((t) => t.unitPrice)) : null;

    const reviewsList = reviews ?? [];
    const reviewsCount = reviewsList.length;
    const ratingAvg =
      reviewsCount > 0
        ? Math.round((reviewsList.reduce((acc, r) => acc + r.rating, 0) / reviewsCount) * 10) / 10
        : null;

    return {
      ...rest,
      variants,
      wholesaleTiers,
      lowestRetailPrice,
      lowestWholesalePrice,
      ratingAvg,
      reviewsCount,
    };
  }
}
