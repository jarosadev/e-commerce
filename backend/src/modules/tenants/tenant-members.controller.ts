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
import { RequirePlanQuota } from '../../common/decorators/require-plan.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { PlanQuotaGuard } from '../plans/guards/plan-quota.guard';
import { InviteTenantMemberDto, UpdateTenantMemberDto } from './dto/tenant-member.dto';
import { TenantMembersService } from './tenant-members.service';

@ApiTags('Store Team & Staff RBAC')
@ApiBearerAuth('access-token')
@ApiCookieAuth('access_token')
@RequireTenant()
@Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
@Controller('tenants/current/members')
export class TenantMembersController {
  constructor(private readonly tenantMembersService: TenantMembersService) {}

  @Get()
  @ApiOperation({ summary: 'Lista el equipo de colaboradores de la tienda y el límite del plan' })
  listMembers(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
  ) {
    return this.tenantMembersService.listMembers(tenant, user);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanQuotaGuard)
  @RequirePlanQuota('staff')
  @ApiOperation({
    summary: 'Invita o agrega un colaborador (ADMIN/STAFF) respetando la cuota maxStaff del plan',
  })
  inviteMember(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Body() dto: InviteTenantMemberDto,
  ) {
    return this.tenantMembersService.inviteMember(tenant, user, dto);
  }

  @Patch(':memberId')
  @ApiOperation({ summary: 'Actualiza rol o permisos granulares de un colaborador' })
  updateMember(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() dto: UpdateTenantMemberDto,
  ) {
    return this.tenantMembersService.updateMember(tenant, user, memberId, dto);
  }

  @Delete(':memberId')
  @ApiOperation({ summary: 'Remueve un colaborador de la tienda (protege al OWNER primario)' })
  removeMember(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
  ) {
    return this.tenantMembersService.removeMember(tenant, user, memberId);
  }
}
