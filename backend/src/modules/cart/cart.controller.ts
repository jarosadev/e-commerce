import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OptionalAuth } from '../../common/decorators/optional-auth.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { CartService } from './cart.service';
import { AddCartItemDto, ApplyCartCouponDto, UpdateCartItemDto } from './dto/cart.dto';

@ApiTags('Cart (Smart B2C & B2B Engine)')
@Controller('cart')
@RequireTenant()
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @OptionalAuth()
  @ApiOperation({
    summary:
      'Obtiene el carrito activo con recálculo B2B en vivo, cupones y progreso de envío gratis',
  })
  getCart(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Req() req: Request,
  ) {
    const guestToken = this.extractGuestToken(req);
    return this.cartService.getCart(tenant, user, guestToken);
  }

  @Post('items')
  @OptionalAuth()
  @ApiOperation({ summary: 'Agrega una variante al carrito validando stock y recalculando B2B' })
  async addItem(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: AddCartItemDto,
  ) {
    const guestToken = this.extractGuestToken(req);
    const summary = await this.cartService.addItem(tenant, user, guestToken, dto);

    if (summary.guestToken && (!user || user.actorType !== 'CUSTOMER')) {
      res.cookie('guest_cart_token', summary.guestToken, {
        httpOnly: false,
        sameSite: 'lax',
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });
    }

    return summary;
  }

  @Patch('items/:variantId')
  @OptionalAuth()
  @ApiOperation({ summary: 'Actualiza la cantidad de una variante en el carrito (0 la elimina)' })
  updateItemQuantity(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Req() req: Request,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: UpdateCartItemDto,
  ) {
    const guestToken = this.extractGuestToken(req);
    return this.cartService.updateItemQuantity(tenant, user, guestToken, variantId, dto.quantity);
  }

  @Delete('items/:variantId')
  @OptionalAuth()
  @ApiOperation({ summary: 'Elimina una variante del carrito activo' })
  removeItem(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Req() req: Request,
    @Param('variantId', ParseUUIDPipe) variantId: string,
  ) {
    const guestToken = this.extractGuestToken(req);
    return this.cartService.removeItem(tenant, user, guestToken, variantId);
  }

  @Post('coupon')
  @OptionalAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Valida y aplica un cupón de descuento al carrito activo' })
  applyCoupon(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Req() req: Request,
    @Body() dto: ApplyCartCouponDto,
  ) {
    const guestToken = this.extractGuestToken(req);
    return this.cartService.applyCoupon(tenant, user, guestToken, dto.code);
  }

  @Delete('coupon')
  @OptionalAuth()
  @ApiOperation({ summary: 'Remueve el cupón aplicado del carrito activo' })
  removeCoupon(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Req() req: Request,
  ) {
    const guestToken = this.extractGuestToken(req);
    return this.cartService.removeCoupon(tenant, user, guestToken);
  }

  @Delete()
  @OptionalAuth()
  @ApiOperation({ summary: 'Vacía todos los artículos del carrito activo' })
  clearCart(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Req() req: Request,
  ) {
    const guestToken = this.extractGuestToken(req);
    return this.cartService.clearCart(tenant, user, guestToken);
  }

  private extractGuestToken(req: Request): string | undefined {
    const cookieToken = (req.cookies as Record<string, string | undefined> | undefined)
      ?.guest_cart_token;
    const headerToken = req.headers['x-guest-token'];
    const raw =
      typeof headerToken === 'string' && headerToken.trim()
        ? headerToken.trim()
        : cookieToken?.trim();
    return raw || undefined;
  }
}
