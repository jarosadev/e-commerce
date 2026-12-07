import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
import { RequirePlanFeature } from '../../common/decorators/require-plan.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { PlanQuotaGuard } from '../plans/guards/plan-quota.guard';
import { CsvImportService } from './csv-import.service';
import {
  CreateCsvImportDto,
  CsvTemplateQueryDto,
  ListCsvImportsQueryDto,
} from './dto/csv-import.dto';

@ApiTags('CSV / Excel Bulk Importer (Pro)')
@ApiBearerAuth('access-token')
@ApiCookieAuth('access_token')
@RequireTenant()
@Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
@UseGuards(PlanQuotaGuard)
@RequirePlanFeature('allowCsvImport')
@Controller('csv-imports')
export class CsvImportController {
  constructor(private readonly csvImportService: CsvImportService) {}

  @Get('template')
  @ApiOperation({ summary: 'Descarga la plantilla oficial CSV o Excel (.xlsx) para carga masiva' })
  async downloadTemplate(@Query() query: CsvTemplateQueryDto, @Res() res: Response) {
    const file = await this.csvImportService.getTemplate(query.format ?? 'csv');
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.body);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Crea y encola en BullMQ una importación masiva de productos, variantes y tramos B2B',
  })
  createImportJob(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Body() dto: CreateCsvImportDto,
  ) {
    return this.csvImportService.createImportJob(tenant, user, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Lista historial de importaciones masivas de la tienda' })
  listJobs(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Query() query: ListCsvImportsQueryDto,
  ) {
    return this.csvImportService.listJobs(tenant, user, query);
  }

  @Get(':jobId')
  @ApiOperation({ summary: 'Consulta progreso y detalle de errores de una importación CSV/Excel' })
  getJob(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ) {
    return this.csvImportService.getJob(tenant, user, jobId);
  }

  @Post(':jobId/process')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Procesa o reintenta de forma directa un trabajo en estado QUEUED/FAILED',
  })
  processJobNow(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ) {
    return this.csvImportService.triggerJobProcessing(tenant, user, jobId);
  }

  @Get(':jobId/errors.csv')
  @ApiOperation({ summary: 'Descarga el reporte CSV de filas con error para corrección rápida' })
  async downloadErrorsCsv(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Res() res: Response,
  ) {
    const file = await this.csvImportService.getJobErrorsCsv(tenant, user, jobId);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.content);
  }
}
