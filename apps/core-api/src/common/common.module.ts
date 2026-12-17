import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit/audit.module';
import { IdempotencyService } from './audit/audit.module';
import { WsRelayService } from './relay/ws-relay.service';

@Global()
@Module({
  providers: [AuditService, IdempotencyService, WsRelayService],
  exports: [AuditService, IdempotencyService, WsRelayService],
})
export class CommonModule {}
