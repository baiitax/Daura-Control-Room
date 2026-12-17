import { Module } from '@nestjs/common';
import { ClerkController } from './clerk.controller';
import { ClerkService } from './clerk.service';
import { GatewayModule } from '../webhooks/gateway.module';

@Module({
  imports: [GatewayModule],
  controllers: [ClerkController],
  providers: [ClerkService],
})
export class ClerkModule {}
