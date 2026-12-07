import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlatformRole } from '@prisma/client';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CreateProductReviewDto, ListReviewsQueryDto, ModerateReviewDto } from './dto/growth.dto';
import { GrowthService } from './growth.service';

@ApiTags('Verified Product Reviews')
@ApiBearerAuth('access-token')
@ApiCookieAuth('access_token')
@RequireTenant()
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly growthService: GrowthService) {}

  @Get('eligible')
  @ApiOperation({
    summary: 'Lista productos de órdenes DELIVERED del comprador aún pendientes de reseña',
  })
  listEligibleReviews(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
  ) {
    return this.growthService.listEligibleReviews(tenant, user);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Publica una reseña verificada (1-5 estrellas) restringida a pedidos DELIVERED',
  })
  createVerifiedReview(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Body() dto: CreateProductReviewDto,
  ) {
    return this.growthService.createVerifiedReview(tenant, user, dto);
  }

  @Get('manage')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @ApiOperation({ summary: 'Lista todas las reseñas de la tienda para moderación del vendedor' })
  listForModeration(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Query() query: ListReviewsQueryDto,
  ) {
    return this.growthService.listStoreReviewsForModeration(tenant, user, query);
  }

  @Patch('manage/:reviewId/visibility')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @ApiOperation({ summary: 'Publica u oculta una reseña de producto en la tienda' })
  moderateReview(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
    @Body() dto: ModerateReviewDto,
  ) {
    return this.growthService.toggleReviewVisibility(tenant, user, reviewId, dto.isPublished);
  }
}
