import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlatformRole } from '@prisma/client';
import { Response } from 'express';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OptionalAuth } from '../../common/decorators/optional-auth.decorator';
import { RequirePlanFeature } from '../../common/decorators/require-plan.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { PlanQuotaGuard } from '../plans/guards/plan-quota.guard';
import { AbandonedCartsService } from './abandoned-carts.service';
import {
  ListAbandonedCartsQueryDto,
  RecoverAbandonedCartDto,
  ScanAbandonedCartsDto,
} from './dto/abandoned-cart.dto';

@ApiTags('Abandoned Carts Recovery (Pro)')
@RequireTenant()
@Controller('abandoned-carts')
export class AbandonedCartsController {
  constructor(private readonly abandonedCartsService: AbandonedCartsService) {}

  @Post('recover')
  @OptionalAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reactiva y reconstruye un carrito abandonado mediante su enlace mágico firmado',
  })
  async recoverCart(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @Body() dto: RecoverAbandonedCartDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.abandonedCartsService.recoverCartByToken(tenant, dto.token);

    if (result.recovered && result.guestToken) {
      res.cookie('guest_cart_token', result.guestToken, {
        httpOnly: false,
        sameSite: 'lax',
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });
    }

    return result;
  }

  @Get('analytics')
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @UseGuards(PlanQuotaGuard)
  @RequirePlanFeature('allowAbandonedCart')
  @ApiOperation({
    summary:
      'Obtiene métricas de detección, recuperación e ingresos extra por carritos abandonados',
  })
  getAnalytics(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
  ) {
    return this.abandonedCartsService.getAnalytics(tenant, user);
  }

  @Get()
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @UseGuards(PlanQuotaGuard)
  @RequirePlanFeature('allowAbandonedCart')
  @ApiOperation({ summary: 'Lista carritos abandonados y recuperados de la tienda' })
  listAbandonedCarts(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Query() query: ListAbandonedCartsQueryDto,
  ) {
    return this.abandonedCartsService.listAbandonedCarts(tenant, user, query);
  }

  @Post('scan')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @UseGuards(PlanQuotaGuard)
  @RequirePlanFeature('allowAbandonedCart')
  @ApiOperation({
    summary: 'Dispara manualmente un escaneo de carritos inactivos para la tienda actual',
  })
  triggerScan(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Body() dto: ScanAbandonedCartsDto,
  ) {
    return this.abandonedCartsService.triggerTenantScan(tenant, user, dto.inactiveMinutes);
  }
}
