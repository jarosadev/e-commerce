import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { GrowthService } from './growth.service';

@ApiTags('Wishlist (Buyer Favorites)')
@ApiBearerAuth('access-token')
@ApiCookieAuth('access_token')
@RequireTenant()
@Controller('wishlist')
export class WishlistController {
  constructor(private readonly growthService: GrowthService) {}

  @Get()
  @ApiOperation({ summary: 'Lista los productos favoritos del comprador autenticado' })
  listWishlist(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
  ) {
    return this.growthService.listWishlist(tenant, user);
  }

  @Post(':productId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Agrega un producto a la lista de favoritos (idempotente)' })
  addToWishlist(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.growthService.addToWishlist(tenant, user, productId);
  }

  @Delete(':productId')
  @ApiOperation({ summary: 'Elimina un producto de la lista de favoritos' })
  removeFromWishlist(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.growthService.removeFromWishlist(tenant, user, productId);
  }
}
