import { Body, Controller, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { SmsService } from './sms.service';
import { UssdService } from './ussd.service';
import { Public } from '../common/guards/tokens';
import { WebhookBasicAuthGuard } from '../common/guards/webhook-basic-auth.guard';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  smsWebhookSchema,
  ussdWebhookSchema,
  type SmsWebhook,
  type UssdWebhook,
} from '@daura/shared-types';

/**
 * Inbound gateway webhooks (TRD §3.2).
 * - SMS: form-encoded, basic-auth guarded, always answers 200 to AT once
 *   processed (drops/rejections are recorded as incidents, not HTTP errors,
 *   so the provider never re-floods us).
 * - USSD: answers plain-text `CON …` / `END …` per the AT USSD contract.
 */
@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly sms: SmsService,
    private readonly ussd: UssdService,
  ) {}

  @Public()
  @Post('sms/africastalking')
  @UseGuards(WebhookBasicAuthGuard)
  async inboundSms(
    @Body(new ZodValidationPipe(smsWebhookSchema)) payload: SmsWebhook,
  ): Promise<{ status: 'ok'; handled: string }> {
    const result = await this.sms.process(payload);
    return { status: 'ok', ...result };
  }

  @Public()
  @Post('ussd/africastalking')
  @UseGuards(WebhookBasicAuthGuard)
  async inboundUssd(
    @Body(new ZodValidationPipe(ussdWebhookSchema)) payload: UssdWebhook,
    @Res() res: Response,
  ): Promise<void> {
    const reply = await this.ussd.handle(payload);
    res.type('text/plain').status(200).send(reply);
  }
}
