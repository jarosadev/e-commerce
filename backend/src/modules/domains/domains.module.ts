import { Module } from '@nestjs/common';
import { PlansModule } from '../plans/plans.module';
import { DNS_RESOLVER_TOKEN, NodeDnsResolverAdapter } from './dns-resolver.provider';
import { DomainsController } from './domains.controller';
import { DomainsService } from './domains.service';

@Module({
  imports: [PlansModule],
  controllers: [DomainsController],
  providers: [
    DomainsService,
    {
      provide: DNS_RESOLVER_TOKEN,
      useClass: NodeDnsResolverAdapter,
    },
  ],
  exports: [DomainsService],
})
export class DomainsModule {}
