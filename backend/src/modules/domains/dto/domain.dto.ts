import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateCustomDomainDto {
  @ApiProperty({
    description:
      'Dominio propio FQDN sin protocolo ni ruta (ej. www.mimarca.com o tienda.mimarca.com)',
    example: 'www.mimarca.com',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(253)
  hostname!: string;
}

export class AdminVerifyDomainDto {
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isVerified?: boolean = true;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  sslActive?: boolean = true;
}

export class CaddyTlsAskQueryDto {
  @ApiProperty({ example: 'www.mimarca.com' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(253)
  domain!: string;
}
