import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export class AddCartItemDto {
  @ApiProperty()
  @IsUUID()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  @Max(10000)
  quantity!: number;
}

export class UpdateCartItemDto {
  @ApiProperty({ example: 6, description: '0 elimina el artículo del carrito' })
  @IsInt()
  @Min(0)
  @Max(10000)
  quantity!: number;
}

export class ApplyCartCouponDto {
  @ApiProperty({ example: 'BIENVENIDA10' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  code!: string;
}
