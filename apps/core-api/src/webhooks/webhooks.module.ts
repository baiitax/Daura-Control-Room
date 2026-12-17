import { Module } from '@nestjs/common';
import { WebhooksController } from './webhooks.controller';
import { SmsService } from './sms.service';
import { UssdService } from './ussd.service';
import { GatewayModule } from './gateway.module';

@Module({
  imports: [GatewayModule],
  controllers: [WebhooksController],
  providers: [SmsService, UssdService],
})
export class WebhooksModule {}
