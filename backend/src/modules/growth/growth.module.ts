import { Module } from '@nestjs/common';
import { PlansModule } from '../plans/plans.module';
import { CouponsController } from './coupons.controller';
import { GrowthService } from './growth.service';
import { ReportsController } from './reports.controller';
import { ReviewsController } from './reviews.controller';
import { WishlistController } from './wishlist.controller';

@Module({
  imports: [PlansModule],
  controllers: [CouponsController, WishlistController, ReviewsController, ReportsController],
  providers: [GrowthService],
  exports: [GrowthService],
})
export class GrowthModule {}
