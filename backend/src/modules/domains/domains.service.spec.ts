import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformRole, TenantStatus } from '@prisma/client';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { createDynamicCorsOriginValidator } from '../../common/security/cors-origin.validator';
import { TenantResolutionService } from '../../common/services/tenant-resolution.service';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.module';
import { DnsResolverAdapter } from './dns-resolver.provider';
import { DomainsService } from './domains.service';

describe('DomainsService & Dynamic CORS Validator', () => {
  const tenant: ResolvedTenantContext = {
    id: 'tenant-pro',
    slug: 'moda-mayorista',
    name: 'Moda Mayorista',
    status: TenantStatus.ACTIVE,
    currency: 'USD',
    ownerId: 'owner-1',
  };
  const ownerUser: AuthenticatedUserContext = {
    sub: 'owner-1',
    actorType: 'PLATFORM',
    role: PlatformRole.STORE_OWNER,
    email: 'owner@test.local',
  };

  let service: DomainsService;
  let mockPrisma: Record<string, unknown>;
  let mockRedis: { get: jest.Mock; set: jest.Mock; del: jest.Mock };
  let mockResolution: { invalidateTenantCache: jest.Mock };
  let mockDns: DnsResolverAdapter;

  beforeEach(() => {
    mockRedis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
    };
    mockResolution = {
      invalidateTenantCache: jest.fn().mockResolvedValue(undefined),
    };
    mockDns = {
      resolveTxt: jest.fn().mockResolvedValue([]),
      resolveCname: jest.fn().mockResolvedValue([]),
    };

    const forTenantDb = {
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({ id: 'm1', role: 'OWNER' }),
      },
      customDomain: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    };

    mockPrisma = {
      forTenant: jest.fn().mockReturnValue(forTenantDb),
      customDomain: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      tenant: {
        findUnique: jest.fn(),
      },
    };

    const config = {
      get: jest.fn((key: keyof EnvConfig) => {
        const map: Record<string, unknown> = {
          PLATFORM_BASE_DOMAIN: 'vendexa.app',
          PLATFORM_CNAME_TARGET: 'shops.vendexa.app',
          CLOUDFLARE_ZONE_ID: '',
          CLOUDFLARE_API_TOKEN: '',
          CADDY_TLS_ASK_SECRET: 'top-secret-caddy-token',
        };
        return map[key] ?? '';
      }),
    } as unknown as ConfigService<EnvConfig, true>;

    service = new DomainsService(
      mockPrisma as unknown as PrismaService,
      mockRedis as unknown as RedisService,
      mockResolution as unknown as TenantResolutionService,
      config,
      mockDns,
    );
  });

  it('rejects invalid hostnames, IPs, protocols, localhost, and platform base domains', () => {
    expect(service.normalizeAndValidateHostname('WWW.MiMarca.COM.')).toBe('www.mimarca.com');

    for (const bad of [
      'https://www.mimarca.com',
      'www.mimarca.com/shop',
      '192.168.1.10',
      'localhost',
      'tienda.localhost',
      'moda.vendexa.app',
      'not-a-domain',
    ]) {
      expect(() => service.normalizeAndValidateHostname(bad)).toThrow(BadRequestException);
    }
  });

  it('verifies custom domain via DNS TXT or CNAME and invalidates Redis tenant + CORS cache', async () => {
    const db =
      (mockPrisma.forTenant as jest.Mock).mock.results[0]?.value ??
      (mockPrisma.forTenant as jest.Mock)('tenant-pro');

    db.customDomain.findFirst.mockResolvedValue({
      id: 'dom-1',
      tenantId: 'tenant-pro',
      hostname: 'www.mimarca.com',
      verificationToken: 'abc123',
      isVerified: false,
      sslActive: false,
      verifiedAt: null,
    });
    db.customDomain.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve({
        id: 'dom-1',
        hostname: 'www.mimarca.com',
        verificationToken: 'abc123',
        ...data,
      }),
    );

    (mockDns.resolveTxt as jest.Mock).mockResolvedValueOnce(['vendexa-verify=abc123']);
    (mockDns.resolveTxt as jest.Mock).mockResolvedValueOnce([]);
    (mockDns.resolveCname as jest.Mock).mockResolvedValueOnce(['shops.vendexa.app']);

    const verified = await service.verifyDomain(tenant, ownerUser, 'dom-1');
    expect(verified.isVerified).toBe(true);
    expect(verified.sslActive).toBe(true);
    expect(verified.diagnostics.txtVerified).toBe(true);
    expect(verified.diagnostics.cnameVerified).toBe(true);
    expect(mockResolution.invalidateTenantCache).toHaveBeenCalledWith('moda-mayorista', [
      'www.mimarca.com',
    ]);
    expect(mockRedis.del).toHaveBeenCalledWith('cors:custom-domain:www.mimarca.com');
  });

  it('enforces Caddy On-Demand TLS ask secret and allows only active subdomains or verified custom domains', async () => {
    await expect(service.checkCaddyTlsAsk('www.mimarca.com', 'wrong-secret')).rejects.toThrow(
      ForbiddenException,
    );

    (mockPrisma.tenant as { findUnique: jest.Mock }).findUnique.mockResolvedValueOnce({
      status: TenantStatus.ACTIVE,
    });
    const subAllowed = await service.checkCaddyTlsAsk(
      'moda-mayorista.vendexa.app',
      'top-secret-caddy-token',
    );
    expect(subAllowed.allowed).toBe(true);

    (mockPrisma.customDomain as { findUnique: jest.Mock }).findUnique.mockResolvedValueOnce({
      isVerified: false,
      tenant: { status: TenantStatus.ACTIVE },
    });
    await expect(
      service.checkCaddyTlsAsk('www.unverified.com', 'top-secret-caddy-token'),
    ).rejects.toThrow(ForbiddenException);

    (mockPrisma.customDomain as { findUnique: jest.Mock }).findUnique.mockResolvedValueOnce({
      isVerified: true,
      tenant: { status: TenantStatus.ACTIVE },
    });
    const customAllowed = await service.checkCaddyTlsAsk(
      'www.verified.com',
      'top-secret-caddy-token',
    );
    expect(customAllowed.allowed).toBe(true);
  });

  it('validates dynamic CORS origins allowing verified custom domains and rejecting untrusted origins', async () => {
    const validator = createDynamicCorsOriginValidator({
      frontendUrl: 'https://vendexa.app',
      platformBaseDomain: 'vendexa.app',
      domainsService: {
        isAllowedCustomOrigin: jest
          .fn()
          .mockImplementation((host: string) => Promise.resolve(host === 'www.cliente-ok.com')),
      },
    });

    const check = (origin: string | undefined) =>
      new Promise<boolean>((resolve) => {
        validator(origin, (_err, allowed) => resolve(Boolean(allowed)));
      });

    expect(await check(undefined)).toBe(true);
    expect(await check('https://vendexa.app')).toBe(true);
    expect(await check('https://moda.vendexa.app')).toBe(true);
    expect(await check('http://moda.localhost:3000')).toBe(true);
    expect(await check('https://www.cliente-ok.com')).toBe(true);
    expect(await check('https://evil-attacker.com')).toBe(false);
    expect(await check('javascript:alert(1)')).toBe(false);
  });
});
