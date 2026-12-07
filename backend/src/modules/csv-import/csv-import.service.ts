import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CsvImportStatus, PlatformRole, Prisma, TenantMemberRole } from '@prisma/client';
import { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { EnvConfig } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  CSV_IMPORTS_QUEUE,
  CSV_IMPORT_JOBS,
  CsvImportJobPayload,
  CsvImportRowError,
} from './csv-import.constants';
import {
  buildTemplateCsv,
  buildTemplateXlsxBuffer,
  escapeCsvCell,
  parseExcelOrCsvBuffer,
  parseWholesaleTiersCell,
} from './csv-parser.util';
import { CreateCsvImportDto, ListCsvImportsQueryDto } from './dto/csv-import.dto';

function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseBool(value: string | undefined, defaultValue: boolean): boolean {
  if (!value || !value.trim()) return defaultValue;
  const v = value.trim().toLowerCase();
  if (['true', '1', 'si', 'sí', 'yes', 'y'].includes(v)) return true;
  if (['false', '0', 'no', 'n'].includes(v)) return false;
  return defaultValue;
}

@Injectable()
export class CsvImportService implements OnModuleDestroy {
  private readonly logger = new Logger(CsvImportService.name);
  private readonly inlinePayloads = new Map<string, string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    private readonly config: ConfigService<EnvConfig, true>,
    @InjectQueue(CSV_IMPORTS_QUEUE)
    private readonly csvQueue: Queue<CsvImportJobPayload>,
  ) {}

  async getTemplate(format: 'csv' | 'xlsx' = 'csv'): Promise<{
    contentType: string;
    filename: string;
    body: Buffer | string;
  }> {
    if (format === 'xlsx') {
      return {
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filename: 'plantilla-catalogo-vendexa.xlsx',
        body: await buildTemplateXlsxBuffer(),
      };
    }

    return {
      contentType: 'text/csv; charset=utf-8',
      filename: 'plantilla-catalogo-vendexa.csv',
      body: buildTemplateCsv(),
    };
  }

  async createImportJob(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    dto: CreateCsvImportDto,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);

    const hasFileKey = Boolean(dto.fileKey?.trim());
    const hasCsvContent = Boolean(dto.csvContent?.trim());

    if (!hasFileKey && !hasCsvContent) {
      throw new BadRequestException(
        'Debes proporcionar fileKey (archivo subido a S3) o csvContent (texto CSV UTF-8).',
      );
    }

    let resolvedFileKey: string;
    let inlineContent: string | undefined;

    if (hasFileKey) {
      const cleanKey = dto.fileKey!.trim().replace(/^\/+/, '');
      const requiredPrefix = `tenants/${tenant.id}/csv-import/`;
      if (!cleanKey.startsWith(requiredPrefix) || cleanKey.includes('..')) {
        throw new ForbiddenException({
          code: 'STORAGE_CROSS_TENANT_FORBIDDEN',
          message: 'La clave fileKey no pertenece al ámbito csv-import de tu tienda.',
        });
      }
      resolvedFileKey = cleanKey;
    } else {
      const rawCsv = dto.csvContent!;
      const ext = dto.fileName?.toLowerCase().endsWith('.csv') ? 'csv' : 'csv';
      try {
        resolvedFileKey = await this.storageService.putPrivateObjectBuffer(
          tenant.id,
          'csv-import',
          Buffer.from(rawCsv, 'utf8'),
          'text/csv',
          ext,
        );
      } catch {
        // Fallback seguro si S3 no está accesible en entornos aislados de prueba
        resolvedFileKey = `inline://tenants/${tenant.id}/csv-import/${randomUUID()}.csv`;
        inlineContent = rawCsv;
      }
    }

    const job = await this.prisma.forTenant(tenant.id).csvImportJob.create({
      data: {
        tenantId: tenant.id,
        uploadedByUserId: user.sub,
        fileKey: resolvedFileKey,
        status: CsvImportStatus.QUEUED,
      },
    });

    if (inlineContent) {
      this.inlinePayloads.set(job.id, inlineContent);
    }

    const nodeEnv = this.config.get('NODE_ENV', { infer: true });
    if (nodeEnv !== 'test') {
      await this.csvQueue.add(CSV_IMPORT_JOBS.PROCESS_FILE, {
        jobId: job.id,
        tenantId: tenant.id,
        ...(inlineContent ? { inlineCsvContent: inlineContent } : {}),
      });
    }

    return job;
  }

  async listJobs(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    query: ListCsvImportsQueryDto,
  ) {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const db = this.prisma.forTenant(tenant.id);

    const [items, total] = await Promise.all([
      db.csvImportJob.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      db.csvImportJob.count(),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getJob(tenant: ResolvedTenantContext, user: AuthenticatedUserContext, jobId: string) {
    await this.assertTenantAccess(tenant, user, [
      TenantMemberRole.OWNER,
      TenantMemberRole.ADMIN,
      TenantMemberRole.STAFF,
    ]);

    const job = await this.prisma.forTenant(tenant.id).csvImportJob.findFirst({
      where: { id: jobId },
    });
    if (!job) {
      throw new NotFoundException('Trabajo de importación CSV no encontrado.');
    }
    return job;
  }

  async getJobErrorsCsv(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    jobId: string,
  ): Promise<{ filename: string; content: string }> {
    const job = await this.getJob(tenant, user, jobId);
    const errors = Array.isArray(job.errorReportJson)
      ? (job.errorReportJson as unknown as CsvImportRowError[])
      : [];

    const header = 'row_number,product_slug,variant_sku,error';
    const lines = errors.map((e) =>
      [
        escapeCsvCell(e.rowNumber, false),
        escapeCsvCell(e.productSlug ?? ''),
        escapeCsvCell(e.sku ?? ''),
        escapeCsvCell(e.error ?? ''),
      ].join(','),
    );

    return {
      filename: `errores-importacion-${job.id.slice(0, 8)}.csv`,
      content: `\uFEFF${[header, ...lines].join('\r\n')}\r\n`,
    };
  }

  async triggerJobProcessing(
    tenant: ResolvedTenantContext,
    user: AuthenticatedUserContext,
    jobId: string,
  ) {
    await this.assertTenantAccess(tenant, user, [TenantMemberRole.OWNER, TenantMemberRole.ADMIN]);
    const job = await this.prisma.forTenant(tenant.id).csvImportJob.findFirst({
      where: { id: jobId },
    });
    if (!job) {
      throw new NotFoundException('Trabajo de importación CSV no encontrado.');
    }

    const inlineContent = this.inlinePayloads.get(job.id);
    return this.processImportJob(tenant.id, job.id, inlineContent);
  }

  async processImportJob(tenantId: string, jobId: string, inlineCsvContent?: string) {
    const claimed = await this.prisma.csvImportJob.updateMany({
      where: {
        id: jobId,
        tenantId,
        status: { in: [CsvImportStatus.QUEUED, CsvImportStatus.FAILED] },
      },
      data: {
        status: CsvImportStatus.PROCESSING,
        completedAt: null,
      },
    });

    if (claimed.count === 0) {
      const current = await this.prisma.csvImportJob.findFirst({ where: { id: jobId, tenantId } });
      if (!current) {
        throw new NotFoundException('Trabajo de importación no encontrado.');
      }
      return current;
    }

    const job = await this.prisma.csvImportJob.findFirst({ where: { id: jobId, tenantId } });
    if (!job) {
      throw new NotFoundException('Trabajo de importación no encontrado.');
    }

    try {
      let buffer: Buffer;
      if (inlineCsvContent !== undefined) {
        buffer = Buffer.from(inlineCsvContent, 'utf8');
      } else if (this.inlinePayloads.has(jobId)) {
        buffer = Buffer.from(this.inlinePayloads.get(jobId)!, 'utf8');
      } else {
        buffer = await this.storageService.getPrivateObjectBuffer(tenantId, job.fileKey);
      }

      const rows = await parseExcelOrCsvBuffer(buffer, job.fileKey);
      if (rows.length === 0) {
        return await this.prisma.csvImportJob.update({
          where: { id: jobId },
          data: {
            status: CsvImportStatus.FAILED,
            totalRows: 0,
            processedRows: 0,
            failedRows: 0,
            errorReportJson: [
              {
                rowNumber: 1,
                productSlug: '',
                sku: '',
                error: 'El archivo no contiene filas de datos válidas.',
              },
            ] as unknown as Prisma.InputJsonValue,
            completedAt: new Date(),
          },
        });
      }

      const subscription = await this.prisma.subscription.findUnique({
        where: { tenantId },
        include: { plan: true },
      });
      const maxProducts = subscription?.plan.maxProducts ?? 100;
      let activeProductCount = await this.prisma.product.count({
        where: { tenantId, isActive: true },
      });

      const errors: CsvImportRowError[] = [];
      let processedRows = 0;

      for (let i = 0; i < rows.length; i++) {
        const rowNumber = i + 2;
        const row = rows[i];
        const rawSlug = row.product_slug || slugify(row.product_name || '');
        const rawSku = (row.variant_sku || '').trim();

        try {
          const createdNewProduct = await this.processSingleRow(
            tenantId,
            row,
            activeProductCount,
            maxProducts,
          );
          if (createdNewProduct) {
            activeProductCount++;
          }
          processedRows++;
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Error desconocido al importar fila';
          errors.push({
            rowNumber,
            productSlug: rawSlug,
            sku: rawSku,
            error: message,
          });
        }
      }

      this.inlinePayloads.delete(jobId);

      const finalStatus =
        processedRows === 0 && errors.length > 0
          ? CsvImportStatus.FAILED
          : CsvImportStatus.COMPLETED;

      const updated = await this.prisma.csvImportJob.update({
        where: { id: jobId },
        data: {
          status: finalStatus,
          totalRows: rows.length,
          processedRows,
          failedRows: errors.length,
          errorReportJson: errors as unknown as Prisma.InputJsonValue,
          completedAt: new Date(),
        },
      });

      this.logger.log(
        `Importación CSV ${jobId} (tenant=${tenantId}): total=${rows.length}, ok=${processedRows}, err=${errors.length}`,
      );
      return updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error inesperado procesando archivo';
      this.logger.error(`Error crítico en importación CSV ${jobId}: ${msg}`);
      this.inlinePayloads.delete(jobId);

      return this.prisma.csvImportJob.update({
        where: { id: jobId },
        data: {
          status: CsvImportStatus.FAILED,
          errorReportJson: [
            { rowNumber: 0, productSlug: '', sku: '', error: msg },
          ] as unknown as Prisma.InputJsonValue,
          completedAt: new Date(),
        },
      });
    }
  }

  private async processSingleRow(
    tenantId: string,
    row: Record<string, string>,
    activeProductCount: number,
    maxProducts: number,
  ): Promise<boolean> {
    const productName = (row.product_name || '').trim();
    const productSlug = slugify(row.product_slug || productName);
    const variantSku = (row.variant_sku || '').trim().toUpperCase();
    const variantTitle = (row.variant_title || '').trim() || 'Estándar';

    if (!productName) {
      throw new Error('Falta columna obligatoria product_name.');
    }
    if (!productSlug) {
      throw new Error('product_slug inválido o vacío.');
    }
    if (!variantSku) {
      throw new Error('Falta columna obligatoria variant_sku.');
    }

    const retailPrice = Number(row.retail_price);
    if (!Number.isFinite(retailPrice) || retailPrice <= 0) {
      throw new Error(`retail_price inválido (${row.retail_price ?? ''}); debe ser número > 0.`);
    }

    let compareAtPrice: number | null = null;
    if (row.compare_at_price && row.compare_at_price.trim() !== '') {
      const parsed = Number(row.compare_at_price);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`compare_at_price inválido (${row.compare_at_price}).`);
      }
      compareAtPrice = parsed;
    }

    const stockOnHand = Number(row.stock_on_hand === '' ? 0 : row.stock_on_hand);
    if (!Number.isInteger(stockOnHand) || stockOnHand < 0) {
      throw new Error(`stock_on_hand inválido (${row.stock_on_hand ?? ''}); debe ser entero >= 0.`);
    }

    const lowStockThreshold =
      row.low_stock_threshold && row.low_stock_threshold.trim() !== ''
        ? Number(row.low_stock_threshold)
        : 5;
    if (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0) {
      throw new Error(`low_stock_threshold inválido (${row.low_stock_threshold}).`);
    }

    const minOrderQty =
      row.min_order_qty && row.min_order_qty.trim() !== '' ? Number(row.min_order_qty) : 1;
    if (!Number.isInteger(minOrderQty) || minOrderQty < 1) {
      throw new Error(`min_order_qty inválido (${row.min_order_qty}); debe ser entero >= 1.`);
    }

    let attributes: Record<string, string> = {};
    if (row.attributes_json && row.attributes_json.trim() !== '') {
      try {
        const parsedAttrs = JSON.parse(row.attributes_json) as unknown;
        if (typeof parsedAttrs !== 'object' || parsedAttrs === null || Array.isArray(parsedAttrs)) {
          throw new Error('Debe ser objeto JSON');
        }
        attributes = Object.fromEntries(
          Object.entries(parsedAttrs as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
        );
      } catch {
        throw new Error('attributes_json debe ser un objeto JSON válido.');
      }
    }

    const hasTiersCell = Boolean(row.wholesale_tiers && row.wholesale_tiers.trim() !== '');
    const parsedTiers = hasTiersCell ? parseWholesaleTiersCell(row.wholesale_tiers) : [];

    const isWholesaleOnly = parseBool(row.is_wholesale_only, false);
    const isFeatured = parseBool(row.is_featured, false);
    const categorySlug = row.category_slug ? slugify(row.category_slug) : '';

    return this.prisma.$transaction(async (tx) => {
      let categoryId: string | null = null;
      if (categorySlug) {
        const existingCat = await tx.category.findUnique({
          where: { tenantId_slug: { tenantId, slug: categorySlug } },
        });
        if (existingCat) {
          categoryId = existingCat.id;
        } else {
          const prettyName = categorySlug
            .split('-')
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ');
          const createdCat = await tx.category.create({
            data: {
              tenantId,
              slug: categorySlug,
              name: prettyName,
            },
          });
          categoryId = createdCat.id;
        }
      }

      const existingProduct = await tx.product.findUnique({
        where: { tenantId_slug: { tenantId, slug: productSlug } },
      });

      let productId: string;
      let createdNewProduct = false;

      if (existingProduct) {
        const updatedProduct = await tx.product.update({
          where: { id: existingProduct.id },
          data: {
            name: productName,
            ...(categoryId ? { categoryId } : {}),
            ...(row.brand !== undefined && row.brand !== '' ? { brand: row.brand } : {}),
            ...(row.short_description !== undefined && row.short_description !== ''
              ? { shortDescription: row.short_description }
              : {}),
            isWholesaleOnly,
            minOrderQty,
            isFeatured,
          },
        });
        productId = updatedProduct.id;
      } else {
        if (activeProductCount >= maxProducts) {
          throw new Error(
            `PLAN_QUOTA_EXCEEDED: Límite de ${maxProducts} productos activos alcanzado en tu plan.`,
          );
        }
        const createdProduct = await tx.product.create({
          data: {
            tenantId,
            slug: productSlug,
            name: productName,
            categoryId,
            brand: row.brand || null,
            shortDescription: row.short_description || null,
            isWholesaleOnly,
            minOrderQty,
            isFeatured,
            isActive: true,
          },
        });
        productId = createdProduct.id;
        createdNewProduct = true;
      }

      const existingVariant = await tx.productVariant.findUnique({
        where: { tenantId_sku: { tenantId, sku: variantSku } },
      });

      if (existingVariant) {
        if (existingVariant.productId !== productId) {
          throw new Error(
            `El SKU ${variantSku} ya pertenece a otro producto diferente en esta tienda.`,
          );
        }
        if (stockOnHand < existingVariant.stockReserved) {
          throw new Error(
            `stock_on_hand (${stockOnHand}) no puede ser menor al stock reservado (${existingVariant.stockReserved}).`,
          );
        }

        await tx.productVariant.update({
          where: { id: existingVariant.id },
          data: {
            title: variantTitle,
            attributes: attributes as Prisma.InputJsonValue,
            retailPrice,
            compareAtPrice,
            stockOnHand,
            lowStockThreshold,
          },
        });
      } else {
        await tx.productVariant.create({
          data: {
            tenantId,
            productId,
            sku: variantSku,
            title: variantTitle,
            attributes: attributes as Prisma.InputJsonValue,
            retailPrice,
            compareAtPrice,
            stockOnHand,
            lowStockThreshold,
            isActive: true,
          },
        });
      }

      if (hasTiersCell) {
        await tx.wholesaleTier.deleteMany({
          where: { tenantId, productId },
        });
        if (parsedTiers.length > 0) {
          await tx.wholesaleTier.createMany({
            data: parsedTiers.map((tier) => ({
              tenantId,
              productId,
              minQuantity: tier.minQuantity,
              maxQuantity: tier.maxQuantity,
              unitPrice: tier.unitPrice,
              label: tier.label,
            })),
          });
        }
      }

      return createdNewProduct;
    });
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
      throw new ForbiddenException(
        'No tienes permisos para gestionar importaciones de esta tienda.',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.csvQueue.close();
  }
}
