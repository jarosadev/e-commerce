import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { PlatformRole } from '@prisma/client';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePlanFeature } from '../../common/decorators/require-plan.decorator';
import { RequireTenant, SkipTenantStatus } from '../../common/decorators/require-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { PlanQuotaGuard } from '../plans/guards/plan-quota.guard';
import { DomainsService } from './domains.service';
import { AdminVerifyDomainDto, CaddyTlsAskQueryDto, CreateCustomDomainDto } from './dto/domain.dto';

@ApiTags('Custom Domains & Automatic SSL (Pro)')
@Controller('domains')
export class DomainsController {
  constructor(private readonly domainsService: DomainsService) {}

  @Get('tls/ask')
  @Public()
  @SkipTenantStatus()
  @ApiOperation({
    summary:
      'Hook de autorización On-Demand TLS (Caddy) para emitir certificados SSL solo a dominios verificados',
  })
  checkCaddyTlsAsk(
    @Query() query: CaddyTlsAskQueryDto,
    @Headers('x-caddy-tls-secret') secret?: string,
  ) {
    return this.domainsService.checkCaddyTlsAsk(query.domain, secret);
  }

  @Get()
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @RequireTenant()
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @ApiOperation({ summary: 'Lista dominios propios de la tienda con instrucciones DNS CNAME/TXT' })
  listDomains(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
  ) {
    return this.domainsService.listDomains(tenant, user);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @RequireTenant()
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @UseGuards(PlanQuotaGuard)
  @RequirePlanFeature('allowCustomDomain')
  @ApiOperation({
    summary: 'Vincula un dominio propio (ej. www.mimarca.com) y genera token TXT de verificación',
  })
  addDomain(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Body() dto: CreateCustomDomainDto,
  ) {
    return this.domainsService.addDomain(tenant, user, dto);
  }

  @Post(':domainId/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @RequireTenant()
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @UseGuards(PlanQuotaGuard)
  @RequirePlanFeature('allowCustomDomain')
  @ApiOperation({
    summary: 'Ejecuta verificación DNS en vivo (TXT/CNAME/Cloudflare) y activa SSL del dominio',
  })
  verifyDomain(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('domainId', ParseUUIDPipe) domainId: string,
  ) {
    return this.domainsService.verifyDomain(tenant, user, domainId);
  }

  @Patch(':domainId/admin-verify')
  @SkipTenantStatus()
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @Roles(PlatformRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Verificación manual asistida por SuperAdmin (soporte DNS/SSL)' })
  adminForceVerifyDomain(
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('domainId', ParseUUIDPipe) domainId: string,
    @Body() dto: AdminVerifyDomainDto,
  ) {
    return this.domainsService.adminForceVerifyDomain(user, domainId, dto);
  }

  @Delete(':domainId')
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @RequireTenant()
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @ApiOperation({ summary: 'Desvincula y elimina un dominio propio invalidando la caché Redis' })
  removeDomain(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('domainId', ParseUUIDPipe) domainId: string,
  ) {
    return this.domainsService.removeDomain(tenant, user, domainId);
  }
}
