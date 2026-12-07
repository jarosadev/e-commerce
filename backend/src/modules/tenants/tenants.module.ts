import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { PlansModule } from '../plans/plans.module';
import { TenantMembersController } from './tenant-members.controller';
import { TenantMembersService } from './tenant-members.service';
import { TenantsController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Module({
  imports: [PlansModule, NotificationsModule],
  controllers: [TenantsController, TenantMembersController],
  providers: [TenantsService, TenantMembersService],
  exports: [TenantsService, TenantMembersService],
})
export class TenantsModule {}
