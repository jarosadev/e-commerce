import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class ScanAbandonedCartsDto {
  @ApiPropertyOptional({
    description: 'Minutos de inactividad para considerar un carrito abandonado (default: 180 = 3h)',
    default: 180,
    minimum: 1,
    maximum: 43200,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(43200)
  inactiveMinutes?: number;
}

export class ListAbandonedCartsQueryDto {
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

export class RecoverAbandonedCartDto {
  @ApiProperty({
    description: 'Token firmado recibido en el enlace mágico del correo de recuperación',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  token!: string;
}
