import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CsvImportStatus, PlatformRole, TenantStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from '../storage/storage.service';
import { CsvImportJobPayload } from './csv-import.constants';
import {
  buildTemplateCsv,
  buildTemplateXlsxBuffer,
  escapeCsvCell,
  parseCsvText,
  parseExcelOrCsvBuffer,
  parseWholesaleTiersCell,
} from './csv-parser.util';
import { CsvImportService } from './csv-import.service';

describe('CSV Parser & CsvImportService', () => {
  describe('csv-parser.util', () => {
    it('parses RFC-4180 CSV with BOM, quoted commas and escaped quotes', () => {
      const csv =
        '\uFEFFproduct_slug,product_name,variant_sku,retail_price,stock_on_hand\r\n' +
        'remera-pro,"Remera ""Heavy"", Algodón",REM-01,25.50,12\r\n';
      const rows = parseCsvText(csv);
      expect(rows).toHaveLength(1);
      expect(rows[0].product_name).toBe('Remera "Heavy", Algodón');
      expect(rows[0].variant_sku).toBe('REM-01');
    });

    it('generates and round-trip parses both CSV and XLSX templates', async () => {
      const csv = buildTemplateCsv();
      const csvRows = parseCsvText(csv);
      expect(csvRows).toHaveLength(2);
      expect(csvRows[0].product_slug).toBe('campera-denim-pro');

      const xlsxBuf = await buildTemplateXlsxBuffer();
      const xlsxRows = await parseExcelOrCsvBuffer(xlsxBuf, 'plantilla.xlsx');
      expect(xlsxRows).toHaveLength(2);
      expect(xlsxRows[1].variant_sku).toBe('CAM-DEN-L-AZUL');
    });

    it('parses compact and JSON wholesale tiers and rejects overlapping ranges', () => {
      const tiers = parseWholesaleTiersCell('6-11:18.50:Media Docena|12+:15.00:Docena');
      expect(tiers).toEqual([
        { minQuantity: 6, maxQuantity: 11, unitPrice: 18.5, label: 'Media Docena' },
        { minQuantity: 12, maxQuantity: null, unitPrice: 15, label: 'Docena' },
      ]);

      const jsonTiers = parseWholesaleTiersCell(
        '[{"minQuantity":10,"maxQuantity":null,"unitPrice":9.99,"label":"Pack 10"}]',
      );
      expect(jsonTiers).toHaveLength(1);
      expect(jsonTiers[0].unitPrice).toBe(9.99);

      expect(() => parseWholesaleTiersCell('6-12:18.00|10+:15.00')).toThrow(
        /Tramos mayoristas solapados/,
      );
    });

    it('neutralizes CSV formula injection payloads while preserving plain numbers', () => {
      expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
      expect(escapeCsvCell('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
      expect(escapeCsvCell('-45.20')).toBe('-45.20');
      expect(escapeCsvCell('@evil')).toBe("'@evil");
    });
  });

  describe('CsvImportService', () => {
    const tenant: ResolvedTenantContext = {
      id: 'tenant-1',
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

    let service: CsvImportService;
    let mockPrisma: Record<string, unknown>;
    let mockStorage: {
      putPrivateObjectBuffer: jest.Mock;
      getPrivateObjectBuffer: jest.Mock;
    };
    let mockQueue: { add: jest.Mock; close: jest.Mock };

    beforeEach(() => {
      mockStorage = {
        putPrivateObjectBuffer: jest
          .fn()
          .mockResolvedValue('tenants/tenant-1/csv-import/uploaded.csv'),
        getPrivateObjectBuffer: jest.fn(),
      };
      mockQueue = {
        add: jest.fn().mockResolvedValue({ id: 'q-1' }),
        close: jest.fn().mockResolvedValue(undefined),
      };

      const forTenantDb = {
        tenantMember: {
          findFirst: jest.fn().mockResolvedValue({ id: 'mem-1', role: 'OWNER' }),
        },
        csvImportJob: {
          create: jest.fn().mockResolvedValue({
            id: 'job-1',
            tenantId: 'tenant-1',
            fileKey: 'tenants/tenant-1/csv-import/uploaded.csv',
            status: CsvImportStatus.QUEUED,
          }),
          findFirst: jest.fn(),
        },
      };

      mockPrisma = {
        forTenant: jest.fn().mockReturnValue(forTenantDb),
        csvImportJob: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findFirst: jest.fn(),
          update: jest
            .fn()
            .mockImplementation(({ data }) => Promise.resolve({ id: 'job-1', ...data })),
        },
        subscription: {
          findUnique: jest.fn().mockResolvedValue({ plan: { maxProducts: 1 } }),
        },
        product: {
          count: jest.fn().mockResolvedValue(1), // Ya alcanzó el límite de 1 producto activo
        },
        $transaction: jest.fn(),
      };

      const config = {
        get: jest.fn((key: keyof EnvConfig) => (key === 'NODE_ENV' ? 'test' : '')),
      } as unknown as ConfigService<EnvConfig, true>;

      service = new CsvImportService(
        mockPrisma as unknown as PrismaService,
        mockStorage as unknown as StorageService,
        config,
        mockQueue as unknown as Queue<CsvImportJobPayload>,
      );
    });

    it('rejects cross-tenant fileKey and empty payloads', async () => {
      await expect(service.createImportJob(tenant, ownerUser, {})).rejects.toThrow(
        BadRequestException,
      );

      await expect(
        service.createImportJob(tenant, ownerUser, {
          fileKey: 'tenants/other-tenant/csv-import/evil.csv',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('records PLAN_QUOTA_EXCEEDED row error when creating a product above maxProducts', async () => {
      const csv =
        'product_slug,product_name,variant_sku,retail_price,stock_on_hand\n' +
        'nuevo-prod,Nuevo Producto,SKU-NEW-1,30.00,10\n';

      (mockPrisma.csvImportJob as { findFirst: jest.Mock }).findFirst.mockResolvedValue({
        id: 'job-1',
        tenantId: 'tenant-1',
        fileKey: 'tenants/tenant-1/csv-import/uploaded.csv',
      });

      const txMock = {
        category: { findUnique: jest.fn(), create: jest.fn() },
        product: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() },
        productVariant: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
        wholesaleTier: { deleteMany: jest.fn(), createMany: jest.fn() },
      };
      (mockPrisma.$transaction as jest.Mock).mockImplementation((cb: (tx: unknown) => unknown) =>
        cb(txMock),
      );

      const res = await service.processImportJob('tenant-1', 'job-1', csv);
      expect(res.status).toBe(CsvImportStatus.FAILED);
      expect(res.failedRows).toBe(1);
      expect(res.processedRows).toBe(0);
      expect(JSON.stringify(res.errorReportJson)).toContain('PLAN_QUOTA_EXCEEDED');
    });
  });
});
