import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreateCsvImportDto {
  @ApiPropertyOptional({
    description:
      'Clave privada en S3 obtenida vía POST /storage/presign-upload (scope: csv-import)',
    example: 'tenants/uuid/csv-import/file.csv',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  fileKey?: string;

  @ApiPropertyOptional({
    description: 'Contenido CSV UTF-8 directo (alternativa rápida sin presign S3)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  csvContent?: string;

  @ApiPropertyOptional({
    description: 'Nombre del archivo original (.csv o .xlsx)',
    example: 'catalogo-mayorista.csv',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;
}

export class CsvTemplateQueryDto {
  @ApiPropertyOptional({ enum: ['csv', 'xlsx'], default: 'csv' })
  @IsOptional()
  @IsIn(['csv', 'xlsx'])
  format?: 'csv' | 'xlsx' = 'csv';
}

export class ListCsvImportsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
