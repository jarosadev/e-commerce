import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { PlatformRole } from '@prisma/client';
import { Request } from 'express';
import { AuthenticatedUserContext, ResolvedTenantContext } from '../../common/cls/cls.types';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OptionalAuth } from '../../common/decorators/optional-auth.decorator';
import { RequireTenant } from '../../common/decorators/require-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import {
  CheckoutOrderDto,
  CreateCustomerAddressDto,
  ListManageOrdersQueryDto,
  ReviewOrderReceiptDto,
  SubmitOrderReceiptDto,
  UpdateOrderStatusDto,
} from './dto/order.dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders & Dual Checkout (Manual + WhatsApp B2B)')
@RequireTenant()
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  // ---- Checkout & Buyer Portal ----

  @Post('checkout')
  @OptionalAuth()
  @Throttle({ default: { limit: 25, ttl: 60000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Crea una orden con reserva atómica de stock (Pago Manual con comprobante o Cierre Mayorista WhatsApp)',
  })
  checkout(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Req() req: Request,
    @Body() dto: CheckoutOrderDto,
  ) {
    const cookieToken = (req.cookies as Record<string, string | undefined> | undefined)
      ?.guest_cart_token;
    const headerToken = req.headers['x-guest-token'];
    const guestToken =
      typeof headerToken === 'string' && headerToken.trim()
        ? headerToken.trim()
        : cookieToken?.trim();

    return this.ordersService.checkout(tenant, user, guestToken, dto);
  }

  @Post(':orderId/receipts')
  @OptionalAuth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Adjunta comprobante S3 a una orden pendiente pasando el pedido a PAYMENT_UNDER_REVIEW',
  })
  submitOrderReceipt(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext | undefined,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: SubmitOrderReceiptDto,
  ) {
    return this.ordersService.submitOrderReceipt(tenant, user, orderId, dto);
  }

  @Get('my')
  @Roles('CUSTOMER')
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({
    summary: 'Lista el historial de pedidos del comprador autenticado en esta tienda',
  })
  listMyOrders(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
  ) {
    return this.ordersService.listMyOrders(tenant, user);
  }

  @Get('my/:orderId')
  @Roles('CUSTOMER')
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({ summary: 'Obtiene el detalle y trazabilidad de un pedido del comprador' })
  getMyOrderDetail(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.ordersService.getMyOrderDetail(tenant, user, orderId);
  }

  @Get('my-addresses')
  @Roles('CUSTOMER')
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({ summary: 'Lista las direcciones de envío guardadas del comprador en la tienda' })
  listMyAddresses(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
  ) {
    return this.ordersService.listMyAddresses(tenant, user);
  }

  @Post('my-addresses')
  @Roles('CUSTOMER')
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({ summary: 'Guarda una dirección de envío para el comprador en la tienda' })
  createMyAddress(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Body() dto: CreateCustomerAddressDto,
  ) {
    return this.ordersService.createMyAddress(tenant, user, dto);
  }

  @Delete('my-addresses/:addressId')
  @Roles('CUSTOMER')
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({ summary: 'Elimina una dirección guardada del comprador' })
  deleteMyAddress(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('addressId', ParseUUIDPipe) addressId: string,
  ) {
    return this.ordersService.deleteMyAddress(tenant, user, addressId);
  }

  // ---- Seller Orders Inbox & Fulfillment ----

  @Get('manage')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({
    summary: 'Bandeja de pedidos de la tienda filtrable por estado, canal o búsqueda',
  })
  listManageOrders(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Query() query: ListManageOrdersQueryDto,
  ) {
    return this.ordersService.listManageOrders(tenant, user, query);
  }

  @Post('manage/expire-reservations')
  @HttpCode(HttpStatus.OK)
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER)
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({
    summary: 'Ejecuta inmediatamente el barrido de expiración de reservas impagas y libera stock',
  })
  expireReservations() {
    return this.ordersService.expirePendingReservations();
  }

  @Get('manage/:orderId')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({
    summary:
      'Detalle de pedido para el vendedor incluyendo URLs temporales privadas de comprobantes S3',
  })
  getManageOrderDetail(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.ordersService.getManageOrderDetail(tenant, user, orderId);
  }

  @Patch('manage/:orderId/receipts/:receiptId/review')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({
    summary:
      'Aprueba (descuenta stock físico) o rechaza (con motivo) un comprobante de pago manual',
  })
  reviewOrderReceipt(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Body() dto: ReviewOrderReceiptDto,
  ) {
    return this.ordersService.reviewOrderReceipt(tenant, user, orderId, receiptId, dto);
  }

  @Patch('manage/:orderId/status')
  @Roles(PlatformRole.SUPER_ADMIN, PlatformRole.STORE_OWNER, PlatformRole.STORE_STAFF)
  @ApiBearerAuth('access-token')
  @ApiCookieAuth('access_token')
  @ApiOperation({
    summary:
      'Avanza el estado del pedido validando la máquina de estados (con soporte de guía/tracking y reversión de stock)',
  })
  updateOrderStatus(
    @CurrentTenant() tenant: ResolvedTenantContext,
    @CurrentUser() user: AuthenticatedUserContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: UpdateOrderStatusDto,
  ) {
    return this.ordersService.updateOrderStatus(tenant, user, orderId, dto);
  }
}
