import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CartStatus,
  PlatformRole,
  SubscriptionStatus,
  TenantMemberRole,
  TenantStatus,
} from '@prisma/client';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { CartService } from '../cart/cart.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  DEFAULT_ABANDONED_INACTIVE_MINUTES,
  RECOVERY_TOKEN_TTL_MS,
} from './abandoned-carts.constants';
import { ListAbandonedCartsQueryDto } from './dto/abandoned-cart.dto';

interface RecoveryTokenPayload {
  cartId: string;
  tenantId: string;
  customerId: string;
  exp: number;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

@Injectable()
export class AbandonedCartsService {
  private readonly logger = new Logger(AbandonedCartsService.name);
  private readonly signingSecret: string;
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cartService: CartService,
    private readonly notificationsService: NotificationsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {
    this.signingSecret = this.config.get('OAUTH_STATE_SECRET', { infer: true });
    this.frontendUrl = this.config.get('FRONTEND_URL', { infer: true }).replace(/\/+$/, '');
  }

  signRecoveryToken(payload: Omit<RecoveryTokenPayload, 'exp'>, ttlMs = RECOVERY_TOKEN_TTL_MS) {
    const fullPayload: RecoveryTokenPayload = {
      ...payload,
      exp: Date.now() + ttlMs,
    };
    const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.signingSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifyRecoveryToken(token: string): RecoveryTokenPayload {
    const parts = token.trim().split('.');
    if (parts.length !== 2) {
      throw new BadRequestException('Enlace de recuperación de carrito inválido.');
    }
    const [encoded, sig] = parts;
    const expectedSig = createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');

    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new BadRequestException('Firma de recuperación de carrito inválida.');
    }

    let parsed: RecoveryTokenPayload;
    try {
      parsed = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8'),
      ) as RecoveryTokenPayload;
    } catch {
      throw new BadRequestException('Contenido de token de recuperación inválido.');
    }

    if (!parsed.cartId || !parsed.tenantId || !parsed.customerId || !parsed.exp) {
      throw new BadRequestException('Token de recuperación incompleto.');
    }
    if (Date.now() > parsed.exp) {
      throw new BadRequestException('El enlace de recuperación de carrito ha expirado.');
    }

    return parsed;
  }

  /**
   * Escanea carritos activos inactivos de compradores con email conocido en tiendas con
   * `allowAbandonedCart = true`, marca como ABANDONED de forma atómica (sin duplicados)
   * y despacha el correo de recuperación con enlace mágico firmado.
   */
  async scanAndNotifyAbandonedCarts(options?: {
    tenantId?: string;
    inactiveMinutes?: number;
  }): Promise<{
    scanned: number;
    notified: number;
    skippedAlreadyOrdered: number;
    recoveryTokens: Array<{ cartId: string; email: string; token: string }>;
  }> {
    const inactiveMinutes = options?.inactiveMinutes ?? DEFAULT_ABANDONED_INACTIVE_MINUTES;
    const now = new Date();
    const cutoff = new Date(now.getTime() - inactiveMinutes * 60 * 1000);

    const candidates = await this.prisma.cart.findMany({
      where: {
        ...(options?.tenantId ? { tenantId: options.tenantId } : {}),
        status: CartStatus.ACTIVE,
        customerId: { not: null },
        abandonedEmailSentAt: null,
        lastActivityAt: { lte: cutoff },
        items: { some: {} },
        tenant: {
          status: { in: [TenantStatus.ACTIVE, TenantStatus.TRIAL] },
          subscription: {
            is: {
              OR: [
                { status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING] } },
                { status: SubscriptionStatus.PAST_DUE, gracePeriodEndsAt: { gte: now } },
              ],
              plan: {
                is: {
                  allowAbandonedCart: true,
                },
              },
            },
          },
        },
      },
      include: {
        tenant: {
          select: { id: true, slug: true, name: true, status: true, currency: true, ownerId: true },
        },
        customer: {
          select: { id: true, email: true, fullName: true },
        },
      },
      take: 200,
    });

    let notified = 0;
    let skippedAlreadyOrdered = 0;
    const recoveryTokens: Array<{ cartId: string; email: string; token: string }> = [];

    for (const cart of candidates) {
      if (!cart.customer || !cart.customer.email) {
        continue;
      }

      // HU-29 CA: si el cliente ya creó un pedido posterior a su última actividad, cancelar aviso
      const newerOrder = await this.prisma.order.findFirst({
        where: {
          tenantId: cart.tenantId,
          customerId: cart.customer.id,
          createdAt: { gte: cart.lastActivityAt },
        },
        select: { id: true },
      });

      if (newerOrder) {
        await this.prisma.cart.updateMany({
          where: { id: cart.id, status: CartStatus.ACTIVE },
          data: { status: CartStatus.CONVERTED },
        });
        skippedAlreadyOrdered++;
        continue;
      }

      // Reclamación atómica: garantiza como máximo 1 recordatorio por ciclo de abandono
      const claimed = await this.prisma.cart.updateMany({
        where: {
          id: cart.id,
          status: CartStatus.ACTIVE,
          abandonedEmailSentAt: null,
        },
        data: {
          status: CartStatus.ABANDONED,
          abandonedEmailSentAt: now,
        },
      });

      if (claimed.count === 0) {
        continue;
      }

      const loadedCart = await this.cartService.loadCartById(cart.tenantId, cart.id);
      if (!loadedCart || loadedCart.items.length === 0) {
        continue;
      }

      const summary = await this.cartService.buildCartSummary(
        {
          id: cart.tenant.id,
          slug: cart.tenant.slug,
          name: cart.tenant.name,
          status: cart.tenant.status,
          currency: cart.tenant.currency,
          ownerId: cart.tenant.ownerId,
        },
        loadedCart,
        loadedCart.guestToken,
      );

      const token = this.signRecoveryToken({
        cartId: cart.id,
        tenantId: cart.tenantId,
        customerId: cart.customer.id,
      });

      const recoveryUrl = `${this.frontendUrl}/store/${cart.tenant.slug}?recoverCart=${encodeURIComponent(token)}`;

      await this.notificationsService.sendAbandonedCartRecovery({
        to: cart.customer.email,
        customerName: cart.customer.fullName,
        storeName: cart.tenant.name,
        itemsCount: summary.totalUnits,
        estimatedTotal: summary.estimatedTotal.toFixed(2),
        currency: summary.currency,
        recoveryUrl,
        itemsPreview: summary.items.slice(0, 6).map((item) => ({
          productName: item.productName,
          variantTitle: item.variantTitle,
          quantity: item.quantity,
          unitPrice: item.appliedUnitPrice.toFixed(2),
        })),
      });

      notified++;
      recoveryTokens.push({ cartId: cart.id, email: cart.customer.email, token });
    }

    if (notified > 0 || skippedAlreadyOrdered > 0) {
      this.logger.log(
        `Scan carritos abandonados: evaluados=${candidates.length}, notificados=${notified}, omitidosPorPedido=${skippedAlreadyOrdered}`,
      );
    }

    return {
      scanned: candidates.length,
      notified,
      skippedAlreadyOrdered,
      recoveryTokens,
    };
  }

  /**
   * Reconstruye y reactiva un carrito abandonado a partir del enlace mágico firmado.
   */
  async recoverCartByToken(tenant: ResolvedTenantContext, token: string) {
    const payload = this.verifyRecoveryToken(token);
    if (payload.tenantId !== tenant.id) {
      throw new ForbiddenException('Este enlace de recuperación corresponde a otra tienda.');
    }

    const cart = await this.prisma.cart.findFirst({
      where: {
        id: payload.cartId,
        tenantId: tenant.id,
        customerId: payload.customerId,
      },
    });

    if (!cart) {
      throw new NotFoundException('Carrito no encontrado o expirado.');
    }

    if (cart.status === CartStatus.CONVERTED) {
      return {
        recovered: false,
        alreadyConverted: true,
        guestToken: null,
        message: 'Este carrito ya fue completado como pedido.',
        cart: null,
      };
    }

    const guestToken = cart.guestToken ?? randomUUID();

    await this.prisma.cart.update({
      where: { id: cart.id },
      data: {
        status: CartStatus.ACTIVE,
        guestToken,
        lastActivityAt: new Date(),
      },
    });

    const loaded = await this.cartService.loadCartById(tenant.id, cart.id);
    const summary = await this.cartService.buildCartSummary(tenant, loaded, guestToken);

    return {
      recovered: true,
      alreadyConverted: false,
      guestToken,
      message: '¡Tu carrito fue recuperado exitosamente!',
      cart: summary,
    };
  }

  async triggerTenantScan(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    inactiveMinutes?: number,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);
    const result = await this.scanAndNotifyAbandonedCarts({
      tenantId: tenant.id,
      inactiveMinutes,
    });
    return {
      scanned: result.scanned,
      notified: result.notified,
      skippedAlreadyOrdered: result.skippedAlreadyOrdered,
    };
  }

  async getAnalytics(tenant: ResolvedTenantContext, user: AuthenticatedUserContext) {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const carts = await this.prisma.forTenant(tenant.id).cart.findMany({
      where: { abandonedEmailSentAt: { not: null } },
      include: {
        items: {
          include: {
            variant: { select: { retailPrice: true } },
          },
        },
      },
    });

    let stillAbandonedCount = 0;
    let reactivatedCount = 0;
    let recoveredCount = 0;
    let potentialRevenue = 0;
    let recoveredRevenue = 0;

    for (const cart of carts) {
      const cartEstimated = roundMoney(
        cart.items.reduce((acc, item) => acc + Number(item.variant.retailPrice) * item.quantity, 0),
      );

      if (cart.status === CartStatus.CONVERTED) {
        recoveredCount++;
        if (cart.customerId && cart.abandonedEmailSentAt) {
          const recoveredOrder = await this.prisma.forTenant(tenant.id).order.findFirst({
            where: {
              customerId: cart.customerId,
              createdAt: { gte: cart.abandonedEmailSentAt },
            },
            orderBy: { createdAt: 'asc' },
            select: { grandTotal: true },
          });
          recoveredRevenue += recoveredOrder ? Number(recoveredOrder.grandTotal) : cartEstimated;
        } else {
          recoveredRevenue += cartEstimated;
        }
      } else if (cart.status === CartStatus.ACTIVE) {
        reactivatedCount++;
        potentialRevenue += cartEstimated;
      } else {
        stillAbandonedCount++;
        potentialRevenue += cartEstimated;
      }
    }

    const totalDetected = carts.length;
    const recoveryRatePercent =
      totalDetected > 0 ? Math.round((recoveredCount / totalDetected) * 1000) / 10 : 0;

    return {
      currency: tenant.currency ?? 'USD',
      totalDetected,
      emailsSent: totalDetected,
      stillAbandonedCount,
      reactivatedCount,
      recoveredCount,
      recoveryRatePercent,
      potentialRevenue: roundMoney(potentialRevenue),
      recoveredRevenue: roundMoney(recoveredRevenue),
    };
  }

  async listAbandonedCarts(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    query: ListAbandonedCartsQueryDto,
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

    const where = { abandonedEmailSentAt: { not: null } };

    const [carts, total] = await Promise.all([
      db.cart.findMany({
        where,
        orderBy: { abandonedEmailSentAt: 'desc' },
        skip,
        take: limit,
        include: {
          customer: {
            select: { id: true, fullName: true, email: true, phone: true, customerTier: true },
          },
          items: {
            include: {
              variant: {
                select: {
                  title: true,
                  sku: true,
                  retailPrice: true,
                  product: { select: { name: true } },
                },
              },
            },
          },
        },
      }),
      db.cart.count({ where }),
    ]);

    const items = carts.map((cart) => {
      const totalUnits = cart.items.reduce((acc, i) => acc + i.quantity, 0);
      const estimatedValue = roundMoney(
        cart.items.reduce((acc, i) => acc + Number(i.variant.retailPrice) * i.quantity, 0),
      );
      return {
        id: cart.id,
        status: cart.status,
        recovered: cart.status === CartStatus.CONVERTED,
        customer: cart.customer,
        itemsCount: cart.items.length,
        totalUnits,
        estimatedValue,
        currency: tenant.currency ?? 'USD',
        lastActivityAt: cart.lastActivityAt,
        abandonedEmailSentAt: cart.abandonedEmailSentAt,
        itemsPreview: cart.items.slice(0, 4).map((i) => ({
          productName: i.variant.product.name,
          variantTitle: i.variant.title,
          sku: i.variant.sku,
          quantity: i.quantity,
        })),
      };
    });

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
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
      throw new ForbiddenException(
        'No tienes permisos para gestionar carritos abandonados en esta tienda.',
      );
    }
  }
}
