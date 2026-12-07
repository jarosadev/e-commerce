import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { CartModule } from '../cart/cart.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PlansModule } from '../plans/plans.module';
import { ABANDONED_CARTS_QUEUE } from './abandoned-carts.constants';
import { AbandonedCartsController } from './abandoned-carts.controller';
import { AbandonedCartsProcessor } from './abandoned-carts.processor';
import { AbandonedCartsService } from './abandoned-carts.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: ABANDONED_CARTS_QUEUE }),
    CartModule,
    NotificationsModule,
    PlansModule,
  ],
  controllers: [AbandonedCartsController],
  providers: [AbandonedCartsService, AbandonedCartsProcessor],
  exports: [AbandonedCartsService],
})
export class AbandonedCartsModule {}
