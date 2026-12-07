import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TenantMemberRole } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class InviteTenantMemberDto {
  @ApiProperty({ example: 'despachos@urbanthreads.local' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'Diego López' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  fullName!: string;

  @ApiPropertyOptional({
    enum: [TenantMemberRole.ADMIN, TenantMemberRole.STAFF],
    default: TenantMemberRole.STAFF,
  })
  @IsOptional()
  @IsEnum(TenantMemberRole)
  role?: TenantMemberRole = TenantMemberRole.STAFF;

  @ApiPropertyOptional({
    description: 'Contraseña temporal inicial si la cuenta todavía no existe',
    minLength: 8,
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  temporaryPassword?: string;

  @ApiPropertyOptional({
    description: 'Permisos granulares opcionales (ej. {"orders": true, "billing": false})',
  })
  @IsOptional()
  @IsObject()
  permissions?: Record<string, boolean>;
}

export class UpdateTenantMemberDto {
  @ApiPropertyOptional({ enum: [TenantMemberRole.ADMIN, TenantMemberRole.STAFF] })
  @IsOptional()
  @IsEnum(TenantMemberRole)
  role?: TenantMemberRole;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsObject()
  permissions?: Record<string, boolean> | null;
}
