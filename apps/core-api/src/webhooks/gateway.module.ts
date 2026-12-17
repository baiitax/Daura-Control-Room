import { Module } from '@nestjs/common';
import { GatewayService } from './gateway.service';

/** SMS gateway (Africa's Talking → Termii failover) as a standalone module. */
@Module({
  providers: [GatewayService],
  exports: [GatewayService],
})
export class GatewayModule {}
