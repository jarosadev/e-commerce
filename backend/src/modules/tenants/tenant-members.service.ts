import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformRole, Prisma, TenantMemberRole } from '@prisma/client';
import * as argon2 from 'argon2';
import { randomBytes } from 'crypto';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { InviteTenantMemberDto, UpdateTenantMemberDto } from './dto/tenant-member.dto';

@Injectable()
export class TenantMembersService {
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {
    this.frontendUrl = this.config.get('FRONTEND_URL', { infer: true }).replace(/\/+$/, '');
  }

  async listMembers(tenant: ResolvedTenantContext, user: AuthenticatedUserContext) {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const [members, subscription] = await Promise.all([
      this.prisma.forTenant(tenant.id).tenantMember.findMany({
        orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
        include: {
          user: {
            select: {
              id: true,
              email: true,
              fullName: true,
              role: true,
              isActive: true,
              lastLoginAt: true,
            },
          },
        },
      }),
      this.prisma.forTenant(tenant.id).subscription.findUnique({
        where: { tenantId: tenant.id },
        include: { plan: { select: { name: true, maxStaff: true } } },
      }),
    ]);

    return {
      maxStaff: subscription?.plan.maxStaff ?? 1,
      currentCount: members.length,
      planName: subscription?.plan.name ?? null,
      items: members.map((m) => ({
        id: m.id,
        tenantId: m.tenantId,
        userId: m.userId,
        role: m.role,
        isPrimaryOwner: m.userId === tenant.ownerId,
        permissions: m.permissions,
        createdAt: m.createdAt,
        user: m.user,
      })),
    };
  }

  async inviteMember(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    dto: InviteTenantMemberDto,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);

    if (dto.role === TenantMemberRole.OWNER) {
      throw new BadRequestException('No se puede asignar el rol OWNER a un colaborador invitado.');
    }

    const email = dto.email.trim().toLowerCase();
    let targetUser = await this.prisma.platformUser.findUnique({ where: { email } });
    let createdNewAccount = false;

    if (!targetUser) {
      const initialPassword = dto.temporaryPassword?.trim() || randomBytes(16).toString('hex');
      const passwordHash = await argon2.hash(initialPassword);
      targetUser = await this.prisma.platformUser.create({
        data: {
          email,
          fullName: dto.fullName.trim(),
          passwordHash,
          role: PlatformRole.STORE_STAFF,
          emailVerifiedAt: new Date(),
        },
      });
      createdNewAccount = true;
    }

    const existingMembership = await this.prisma.forTenant(tenant.id).tenantMember.findUnique({
      where: { tenantId_userId: { tenantId: tenant.id, userId: targetUser.id } },
    });

    if (existingMembership) {
      throw new ConflictException(`El usuario ${email} ya pertenece al equipo de esta tienda.`);
    }

    const member = await this.prisma.forTenant(tenant.id).tenantMember.create({
      data: {
        tenantId: tenant.id,
        userId: targetUser.id,
        role: dto.role ?? TenantMemberRole.STAFF,
        permissions:
          dto.permissions !== undefined
            ? (dto.permissions as Prisma.InputJsonValue)
            : Prisma.JsonNull,
      },
      include: {
        user: {
          select: { id: true, email: true, fullName: true, role: true, isActive: true },
        },
      },
    });

    await this.notificationsService.sendWelcome({
      to: targetUser.email,
      fullName: targetUser.fullName,
      storeName: tenant.name,
      loginUrl: `${this.frontendUrl}/login`,
    });

    return {
      ...member,
      createdNewAccount,
      isPrimaryOwner: false,
    };
  }

  async updateMember(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    memberId: string,
    dto: UpdateTenantMemberDto,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);
    const db = this.prisma.forTenant(tenant.id);

    const existing = await db.tenantMember.findFirst({ where: { id: memberId } });
    if (!existing) {
      throw new NotFoundException('Miembro de equipo no encontrado en esta tienda.');
    }
    if (existing.userId === tenant.ownerId) {
      throw new ForbiddenException('No se puede modificar el rol del propietario principal.');
    }
    if (dto.role === TenantMemberRole.OWNER) {
      throw new BadRequestException('No se puede promover un colaborador al rol OWNER.');
    }

    return db.tenantMember.update({
      where: { id: memberId },
      data: {
        ...(dto.role !== undefined ? { role: dto.role } : {}),
        ...(dto.permissions !== undefined
          ? {
              permissions:
                dto.permissions === null
                  ? Prisma.JsonNull
                  : (dto.permissions as Prisma.InputJsonValue),
            }
          : {}),
      },
      include: {
        user: { select: { id: true, email: true, fullName: true, role: true, isActive: true } },
      },
    });
  }

  async removeMember(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    memberId: string,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);
    const db = this.prisma.forTenant(tenant.id);

    const existing = await db.tenantMember.findFirst({ where: { id: memberId } });
    if (!existing) {
      throw new NotFoundException('Miembro de equipo no encontrado en esta tienda.');
    }
    if (existing.userId === tenant.ownerId) {
      throw new ForbiddenException('No se puede eliminar al propietario principal de la tienda.');
    }

    await db.tenantMember.delete({ where: { id: memberId } });
    return { deleted: true, id: memberId };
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
      throw new ForbiddenException('No tienes permisos para gestionar el equipo de esta tienda.');
    }
  }
}
