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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlatformRole } from '@prisma/client';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePlanFeature } from '../../common/decorators/require-plan.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { PlanQuotaGuard } from '../plans/guards/plan-quota.guard';
import { CreateCouponDto, UpdateCouponDto } from './dto/growth.dto';
import { GrowthService } from './growth.service';

@ApiTags('Coupons Management')
@ApiBearerAuth('access-token')
@ApiCookieAuth('access_token')
@RequireTenant()
@Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
@UseGuards(PlanQuotaGuard)
@RequirePlanFeature('allowCoupons')
@Controller('coupons')
export class CouponsController {
  constructor(private readonly growthService: GrowthService) {}

  @Get()
  @ApiOperation({ summary: 'Lista los cupones promocionales configurados en la tienda' })
  listCoupons(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
  ) {
    return this.growthService.listCoupons(tenant, user);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Crea un cupón de descuento (% o monto fijo) con vigencia y límites' })
  createCoupon(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Body() dto: CreateCouponDto,
  ) {
    return this.growthService.createCoupon(tenant, user, dto);
  }

  @Patch(':couponId')
  @ApiOperation({ summary: 'Actualiza configuración o activa/desactiva un cupón promocional' })
  updateCoupon(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('couponId', ParseUUIDPipe) couponId: string,
    @Body() dto: UpdateCouponDto,
  ) {
    return this.growthService.updateCoupon(tenant, user, couponId, dto);
  }

  @Delete(':couponId')
  @ApiOperation({ summary: 'Elimina un cupón promocional de la tienda' })
  deleteCoupon(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('couponId', ParseUUIDPipe) couponId: string,
  ) {
    return this.growthService.deleteCoupon(tenant, user, couponId);
  }
}
