import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformRole, TenantMemberRole, TenantStatus } from '@prisma/client';
import { randomBytes, timingSafeEqual } from 'crypto';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { TenantResolutionService } from '../../common/services/tenant-resolution.service';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.module';
import { DNS_RESOLVER_TOKEN, DnsResolverAdapter } from './dns-resolver.provider';
import { AdminVerifyDomainDto, CreateCustomDomainDto } from './dto/domain.dto';

const FQDN_REGEX = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const IPV4_REGEX = /^\d{1,3}(\.\d{1,3}){3}$/;
const RESERVED_SUBDOMAINS = new Set(['admin', 'panel', 'api', 'auth', 'www']);
const CORS_CACHE_TTL_SECONDS = 60;

@Injectable()
export class DomainsService {
  private readonly logger = new Logger(DomainsService.name);
  private readonly baseHostname: string;
  private readonly cnameTarget: string;
  private readonly cloudflareZoneId: string;
  private readonly cloudflareApiToken: string;
  private readonly caddyAskSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly tenantResolutionService: TenantResolutionService,
    private readonly config: ConfigService<EnvConfig, true>,
    @Inject(DNS_RESOLVER_TOKEN)
    private readonly dnsResolver: DnsResolverAdapter,
  ) {
    const rawBase = this.config.get('PLATFORM_BASE_DOMAIN', { infer: true });
    this.baseHostname = rawBase.toLowerCase().split(':')[0].replace(/\.+$/, '');
    this.cnameTarget = this.config
      .get('PLATFORM_CNAME_TARGET', { infer: true })
      .toLowerCase()
      .replace(/\.+$/, '');
    this.cloudflareZoneId = this.config.get('CLOUDFLARE_ZONE_ID', { infer: true }).trim();
    this.cloudflareApiToken = this.config.get('CLOUDFLARE_API_TOKEN', { infer: true }).trim();
    this.caddyAskSecret = this.config.get('CADDY_TLS_ASK_SECRET', { infer: true }).trim();
  }

  normalizeAndValidateHostname(rawHostname: string): string {
    const cleaned = rawHostname.trim().toLowerCase().replace(/\.+$/, '');
    if (cleaned.includes('://') || cleaned.includes('/') || cleaned.includes(':')) {
      throw new BadRequestException(
        'Ingresa únicamente el nombre de dominio (ej. www.mimarca.com), sin http:// ni puertos.',
      );
    }
    if (IPV4_REGEX.test(cleaned) || cleaned === 'localhost' || cleaned.endsWith('.localhost')) {
      throw new BadRequestException('No se permiten direcciones IP ni dominios localhost.');
    }
    if (cleaned === this.baseHostname || cleaned.endsWith(`.${this.baseHostname}`)) {
      throw new BadRequestException(
        `No necesitas conectar un subdominio de ${this.baseHostname}; ya está activo automáticamente.`,
      );
    }
    if (!FQDN_REGEX.test(cleaned)) {
      throw new BadRequestException(
        'El dominio ingresado no es un FQDN válido (ej. www.mimarca.com).',
      );
    }
    return cleaned;
  }

  buildDnsInstructions(hostname: string, verificationToken: string) {
    return {
      cnameRecord: {
        type: 'CNAME',
        host: hostname,
        target: this.cnameTarget,
      },
      txtRecord: {
        type: 'TXT',
        host: `_vendexa-verify.${hostname}`,
        value: `vendexa-verify=${verificationToken}`,
      },
      providerMode:
        this.cloudflareZoneId && this.cloudflareApiToken
          ? 'CLOUDFLARE_FOR_SAAS'
          : 'CADDY_ON_DEMAND_TLS',
    };
  }

  async listDomains(tenant: ResolvedTenantContext, user: AuthenticatedUserContext) {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const domains = await this.prisma.forTenant(tenant.id).customDomain.findMany({
      orderBy: { createdAt: 'desc' },
    });

    return {
      defaultSubdomain: `${tenant.slug}.${this.baseHostname}`,
      cnameTarget: this.cnameTarget,
      items: domains.map((d) => ({
        ...d,
        dnsInstructions: this.buildDnsInstructions(d.hostname, d.verificationToken),
      })),
    };
  }

  async addDomain(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    dto: CreateCustomDomainDto,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);

    const hostname = this.normalizeAndValidateHostname(dto.hostname);

    const existingGlobal = await this.prisma.customDomain.findUnique({
      where: { hostname },
      select: { id: true, tenantId: true },
    });
    if (existingGlobal) {
      throw new ConflictException(
        existingGlobal.tenantId === tenant.id
          ? `El dominio ${hostname} ya está registrado en tu tienda.`
          : `El dominio ${hostname} ya se encuentra vinculado a otra tienda.`,
      );
    }

    const verificationToken = randomBytes(16).toString('hex');

    const created = await this.prisma.forTenant(tenant.id).customDomain.create({
      data: {
        tenantId: tenant.id,
        hostname,
        verificationToken,
        isVerified: false,
        sslActive: false,
      },
    });

    const cloudflareResult = await this.syncCloudflareCustomHostname(hostname);

    return {
      ...created,
      cloudflareSync: cloudflareResult,
      dnsInstructions: this.buildDnsInstructions(created.hostname, created.verificationToken),
    };
  }

  async verifyDomain(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    domainId: string,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);

    const db = this.prisma.forTenant(tenant.id);
    const domain = await db.customDomain.findFirst({ where: { id: domainId } });
    if (!domain) {
      throw new NotFoundException('Dominio personalizado no encontrado en esta tienda.');
    }

    const expectedTxt = `vendexa-verify=${domain.verificationToken}`;
    const [txtSubRecords, txtApexRecords, cnameRecords] = await Promise.all([
      this.dnsResolver.resolveTxt(`_vendexa-verify.${domain.hostname}`),
      this.dnsResolver.resolveTxt(domain.hostname),
      this.dnsResolver.resolveCname(domain.hostname),
    ]);

    const txtVerified = [...txtSubRecords, ...txtApexRecords].some((val) =>
      val.includes(expectedTxt),
    );
    const cnameVerified = cnameRecords.some(
      (target) => target === this.cnameTarget || target.endsWith(`.${this.cnameTarget}`),
    );

    const cfStatus = await this.queryCloudflareHostnameStatus(domain.hostname);
    const isVerified = txtVerified || cnameVerified || cfStatus.hostnameActive;
    const sslActive =
      isVerified && (cfStatus.sslActive || !this.cloudflareZoneId || !this.cloudflareApiToken);

    const updated = await db.customDomain.update({
      where: { id: domain.id },
      data: {
        isVerified,
        sslActive,
        verifiedAt: isVerified ? (domain.verifiedAt ?? new Date()) : null,
      },
    });

    await this.invalidateDomainCaches(tenant.slug, domain.hostname);

    return {
      ...updated,
      diagnostics: {
        txtVerified,
        cnameVerified,
        cloudflareStatus: cfStatus.status,
        observedCnames: cnameRecords,
      },
      dnsInstructions: this.buildDnsInstructions(updated.hostname, updated.verificationToken),
    };
  }

  async adminForceVerifyDomain(
    user: AuthenticatedUserContext,
    domainId: string,
    dto: AdminVerifyDomainDto,
  ) {
    if (user.role !== PlatformRole.SUPER_ADMIN) {
      throw new ForbiddenException('Solo el SuperAdmin puede forzar la verificación de dominios.');
    }

    const domain = await this.prisma.customDomain.findUnique({
      where: { id: domainId },
      include: { tenant: { select: { slug: true } } },
    });
    if (!domain) {
      throw new NotFoundException('Dominio personalizado no encontrado.');
    }

    const isVerified = dto.isVerified ?? true;
    const sslActive = isVerified && (dto.sslActive ?? true);

    const updated = await this.prisma.customDomain.update({
      where: { id: domainId },
      data: {
        isVerified,
        sslActive,
        verifiedAt: isVerified ? (domain.verifiedAt ?? new Date()) : null,
      },
    });

    await this.invalidateDomainCaches(domain.tenant.slug, domain.hostname);
    return updated;
  }

  async removeDomain(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    domainId: string,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);

    const db = this.prisma.forTenant(tenant.id);
    const domain = await db.customDomain.findFirst({ where: { id: domainId } });
    if (!domain) {
      throw new NotFoundException('Dominio personalizado no encontrado en esta tienda.');
    }

    await db.customDomain.delete({ where: { id: domain.id } });
    await this.invalidateDomainCaches(tenant.slug, domain.hostname);

    return { deleted: true, id: domain.id, hostname: domain.hostname };
  }

  /**
   * Hook oficial para Caddy On-Demand TLS (`on_demand_tls { ask http://backend:4000/api/v1/domains/tls/ask }`).
   * Autoriza la emisión automática de certificados Let's Encrypt únicamente para subdominios
   * activos o dominios propios previamente verificados.
   */
  async checkCaddyTlsAsk(
    rawDomain: string,
    providedSecret?: string,
  ): Promise<{ allowed: boolean; hostname: string; reason: string }> {
    if (this.caddyAskSecret) {
      const provided = (providedSecret ?? '').trim();
      const a = Buffer.from(provided, 'utf8');
      const b = Buffer.from(this.caddyAskSecret, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new ForbiddenException('Secreto TLS inválido.');
      }
    }

    const hostname = rawDomain.trim().toLowerCase().split(':')[0].replace(/\.+$/, '');
    if (!hostname) {
      throw new ForbiddenException('Dominio vacío.');
    }

    // 1. Subdominio de plataforma (*.vendexa.app)
    const suffix = `.${this.baseHostname}`;
    if (hostname.endsWith(suffix)) {
      const slug = hostname.slice(0, -suffix.length);
      if (!slug || slug.includes('.') || RESERVED_SUBDOMAINS.has(slug)) {
        throw new ForbiddenException('Subdominio reservado o inválido.');
      }
      const tenant = await this.prisma.tenant.findUnique({
        where: { slug },
        select: { status: true },
      });
      if (
        tenant &&
        (tenant.status === TenantStatus.ACTIVE || tenant.status === TenantStatus.TRIAL)
      ) {
        return { allowed: true, hostname, reason: 'ACTIVE_PLATFORM_SUBDOMAIN' };
      }
      throw new ForbiddenException('Subdominio de tienda inactivo o inexistente.');
    }

    // 2. Dominio personalizado verificado
    const customDomain = await this.prisma.customDomain.findUnique({
      where: { hostname },
      include: { tenant: { select: { status: true } } },
    });

    if (
      customDomain &&
      customDomain.isVerified &&
      (customDomain.tenant.status === TenantStatus.ACTIVE ||
        customDomain.tenant.status === TenantStatus.TRIAL)
    ) {
      return { allowed: true, hostname, reason: 'VERIFIED_CUSTOM_DOMAIN' };
    }

    throw new ForbiddenException('Dominio no autorizado para emisión de certificado TLS.');
  }

  /**
   * Verificación cacheada en Redis para CORS dinámico permitiendo dominios propios verificados.
   */
  async isAllowedCustomOrigin(hostname: string): Promise<boolean> {
    const normalized = hostname.trim().toLowerCase().replace(/\.+$/, '');
    if (!normalized) return false;

    const cacheKey = `cors:custom-domain:${normalized}`;
    try {
      const cached = await this.redis.get(cacheKey);
      if (cached === '1') return true;
      if (cached === '0') return false;
    } catch {
      // Fallback directo a PostgreSQL
    }

    const domain = await this.prisma.customDomain.findUnique({
      where: { hostname: normalized },
      select: { isVerified: true, tenant: { select: { status: true } } },
    });

    const allowed = Boolean(
      domain?.isVerified &&
      (domain.tenant.status === TenantStatus.ACTIVE || domain.tenant.status === TenantStatus.TRIAL),
    );

    try {
      await this.redis.set(cacheKey, allowed ? '1' : '0', CORS_CACHE_TTL_SECONDS);
    } catch {
      // Ignorar fallo transitorio de caché
    }

    return allowed;
  }

  private async invalidateDomainCaches(tenantSlug: string, hostname: string): Promise<void> {
    await this.tenantResolutionService.invalidateTenantCache(tenantSlug, [hostname]);
    try {
      await this.redis.del(`cors:custom-domain:${hostname.toLowerCase()}`);
    } catch {
      // Ignorar
    }
  }

  private async syncCloudflareCustomHostname(
    hostname: string,
  ): Promise<{ synced: boolean; status: string }> {
    if (!this.cloudflareZoneId || !this.cloudflareApiToken) {
      return { synced: false, status: 'NOT_CONFIGURED_USING_CADDY_TLS' };
    }
    try {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/zones/${this.cloudflareZoneId}/custom_hostnames`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.cloudflareApiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            hostname,
            ssl: { method: 'http', type: 'dv' },
          }),
        },
      );
      if (!res.ok) {
        return { synced: false, status: `CLOUDFLARE_HTTP_${res.status}` };
      }
      return { synced: true, status: 'PENDING_VALIDATION' };
    } catch (err) {
      this.logger.warn(
        `Cloudflare Custom Hostname sync warning (${hostname}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return { synced: false, status: 'SYNC_ERROR' };
    }
  }

  private async queryCloudflareHostnameStatus(
    hostname: string,
  ): Promise<{ hostnameActive: boolean; sslActive: boolean; status: string }> {
    if (!this.cloudflareZoneId || !this.cloudflareApiToken) {
      return { hostnameActive: false, sslActive: false, status: 'CADDY_ON_DEMAND_TLS' };
    }
    try {
      const url = `https://api.cloudflare.com/client/v4/zones/${this.cloudflareZoneId}/custom_hostnames?hostname=${encodeURIComponent(hostname)}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${this.cloudflareApiToken}` },
      });
      if (!res.ok) {
        return { hostnameActive: false, sslActive: false, status: `HTTP_${res.status}` };
      }
      const data = (await res.json()) as {
        result?: Array<{ status?: string; ssl?: { status?: string } }>;
      };
      const entry = data.result?.[0];
      if (!entry) {
        return { hostnameActive: false, sslActive: false, status: 'NOT_FOUND' };
      }
      return {
        hostnameActive: entry.status === 'active',
        sslActive: entry.ssl?.status === 'active',
        status: `${entry.status ?? 'unknown'}/${entry.ssl?.status ?? 'unknown'}`,
      };
    } catch {
      return { hostnameActive: false, sslActive: false, status: 'QUERY_ERROR' };
    }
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
      throw new ForbiddenException('No tienes permisos para gestionar dominios de esta tienda.');
    }
  }
}
