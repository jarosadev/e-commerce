import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { CartModule } from '../cart/cart.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StorageModule } from '../storage/storage.module';
import { OrderReservationsProcessor } from './order-reservations.processor';
import { ORDER_RESERVATIONS_QUEUE } from './orders.constants';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: ORDER_RESERVATIONS_QUEUE }),
    CartModule,
    StorageModule,
    NotificationsModule,
  ],
  controllers: [OrdersController],
  providers: [OrdersService, OrderReservationsProcessor],
  exports: [OrdersService],
})
export class OrdersModule {}
