import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderCheckoutChannel, OrderStatus, PaymentReviewStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ShippingAddressInputDto {
  @ApiProperty({ example: 'Sofía Ramírez' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  recipientName!: string;

  @ApiProperty({ example: '+5491167778899' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  phone!: string;

  @ApiProperty({ example: 'Argentina' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  country!: string;

  @ApiProperty({ example: 'Buenos Aires' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  stateProvince!: string;

  @ApiProperty({ example: 'CABA' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  city!: string;

  @ApiProperty({ example: 'Av. Santa Fe 1850, Piso 4' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  streetLine1!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(200)
  streetLine2?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(30)
  postalCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(300)
  reference?: string;
}

export class CheckoutOrderDto {
  @ApiProperty({ enum: OrderCheckoutChannel, example: OrderCheckoutChannel.MANUAL_PAYMENT })
  @IsEnum(OrderCheckoutChannel)
  checkoutChannel!: OrderCheckoutChannel;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  shippingZoneId?: string;

  @ApiPropertyOptional({ type: ShippingAddressInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShippingAddressInputDto)
  shippingAddress?: ShippingAddressInputDto;

  @ApiPropertyOptional({ example: 'Entregar en horario de 9 a 17hs.' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  customerNotes?: string;

  @ApiPropertyOptional({ example: 'tenants/uuid/receipt/file.jpg' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  receiptFileKey?: string;

  @ApiPropertyOptional({ example: 'TRF-2026-44112' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  receiptReferenceNumber?: string;

  @ApiPropertyOptional({ example: 'invitado@cliente.com' })
  @IsOptional()
  @Transform(trimString)
  @IsEmail()
  guestEmail?: string;

  @ApiPropertyOptional({ example: 'Juan Pérez' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  guestFullName?: string;

  @ApiPropertyOptional({ example: '+5491155551234' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(40)
  guestPhone?: string;
}

export class SubmitOrderReceiptDto {
  @ApiProperty({ example: 'tenants/uuid/receipt/comprobante.pdf' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  fileKey!: string;

  @ApiPropertyOptional({ example: 'OP-998812' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  referenceNumber?: string;

  @ApiPropertyOptional({ example: 198.0 })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  amountDeclared?: number;
}

export class ReviewOrderReceiptDto {
  @ApiProperty({ enum: PaymentReviewStatus, example: PaymentReviewStatus.APPROVED })
  @IsEnum(PaymentReviewStatus)
  reviewStatus!: PaymentReviewStatus;

  @ApiPropertyOptional({ example: 'El comprobante no muestra el número de operación.' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  rejectionReason?: string;
}

export class UpdateOrderStatusDto {
  @ApiProperty({ enum: OrderStatus, example: OrderStatus.SHIPPED })
  @IsEnum(OrderStatus)
  status!: OrderStatus;

  @ApiPropertyOptional({ example: 'Despachado en correo Andreani.' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({ example: 'Andreani' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  carrierName?: string;

  @ApiPropertyOptional({ example: 'AND-88991234' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  trackingCode?: string;

  @ApiPropertyOptional({ example: 'https://seguimiento.andreani.com/AND-88991234' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  trackingUrl?: string;
}

export class ListManageOrdersQueryDto {
  @ApiPropertyOptional({ enum: OrderStatus })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional({ enum: OrderCheckoutChannel })
  @IsOptional()
  @IsEnum(OrderCheckoutChannel)
  checkoutChannel?: OrderCheckoutChannel;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimString)
  @IsString()
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class CreateCustomerAddressDto extends ShippingAddressInputDto {
  @ApiPropertyOptional({ example: 'Depósito Mayorista', default: 'Casa' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  label?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}
