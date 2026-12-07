import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlatformRole } from '@prisma/client';
import { Response } from 'express';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CustomersReportQueryDto, SalesReportQueryDto } from './dto/growth.dto';
import { GrowthService } from './growth.service';

@ApiTags('Store CSV Reports')
@ApiBearerAuth('access-token')
@ApiCookieAuth('access_token')
@RequireTenant()
@Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
@Controller('reports')
export class ReportsController {
  constructor(private readonly growthService: GrowthService) {}

  @Get('sales.csv')
  @ApiOperation({ summary: 'Exporta reporte de ventas y pedidos en formato CSV (Excel UTF-8)' })
  async exportSalesCsv(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Query() query: SalesReportQueryDto,
    @Res() res: Response,
  ) {
    const file = await this.growthService.exportSalesCsv(tenant, user, query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.content);
  }

  @Get('customers.csv')
  @ApiOperation({
    summary: 'Exporta cartera de clientes de la tienda (RETAIL / WHOLESALE_B2B) en CSV',
  })
  async exportCustomersCsv(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Query() query: CustomersReportQueryDto,
    @Res() res: Response,
  ) {
    const file = await this.growthService.exportCustomersCsv(tenant, user, query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.content);
  }

  @Get('catalog.csv')
  @ApiOperation({
    summary: 'Exporta el catálogo actual en el formato exacto del importador masivo CSV',
  })
  async exportCatalogCsv(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Res() res: Response,
  ) {
    const file = await this.growthService.exportCatalogCsv(tenant, user);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.content);
  }
}
