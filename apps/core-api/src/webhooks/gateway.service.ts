import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { Inject } from '@nestjs/common';
import { PG_POOL } from '../db/pg.module';
import { env } from '../config/env';
import type { SmsProvider } from '@daura/shared-types';

export interface SendResult {
  provider: SmsProvider;
  status: 'SENT' | 'FAILED';
  error?: string;
}

/**
 * Outbound SMS with provider failover (PRD FR-2.4): Africa's Talking is
 * primary; Termii takes over when AT is unconfigured or returns 5xx/network
 * errors. Every attempt is recorded in sms_outbox regardless of outcome.
 */
@Injectable()
export class GatewayService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async send(to: string, body: string): Promise<SendResult> {
    const attempts: string[] = [];
    let lastError = 'no gateway configured';

    if (env.africaSTalking.apiKey && env.africaSTalking.username) {
      try {
        await this.sendAfricastalking(to, body);
        await this.record(to, body, 'AFRICASTALKING', 'SENT', 1);
        return { provider: 'AFRICASTALKING', status: 'SENT' };
      } catch (error) {
        lastError = `AT: ${messageOf(error)}`;
        attempts.push(lastError);
      }
    }

    if (env.termii.apiKey) {
      try {
        await this.sendTermii(to, body);
        await this.record(
          to,
          body,
          'TERMII',
          'SENT',
          attempts.length + 1,
          attempts.join(' | ') || undefined,
        );
        return { provider: 'TERMII', status: 'SENT' };
      } catch (error) {
        lastError = `Termii: ${messageOf(error)}`;
        attempts.push(lastError);
      }
    }

    await this.record(
      to,
      body,
      env.africaSTalking.apiKey ? 'AFRICASTALKING' : 'TERMII',
      'FAILED',
      Math.max(1, attempts.length),
      attempts.join(' | ') || lastError,
    );
    return {
      provider: env.africaSTalking.apiKey ? 'AFRICASTALKING' : 'TERMII',
      status: 'FAILED',
      error: attempts.join(' | ') || lastError,
    };
  }

  private async sendAfricastalking(to: string, body: string): Promise<void> {
    const form = new URLSearchParams({
      username: env.africaSTalking.username,
      to,
      message: body,
    });
    if (env.africaSTalking.shortcode) {
      form.set('from', env.africaSTalking.shortcode);
    }
    const response = await fetch(
      `${env.africaSTalking.baseUrl}/version1/messaging`,
      {
        method: 'POST',
        headers: {
          apiKey: env.africaSTalking.apiKey,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (response.status >= 500) {
      throw new Error(`HTTP ${response.status}`);
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} (non-retryable)`);
    }
    const payload = (await response.json()) as {
      SMSMessageData?: {
        Recipients?: Array<{ status?: string; statusCode?: number }>;
      };
    };
    const recipient = payload.SMSMessageData?.Recipients?.[0];
    if (recipient && recipient.status && recipient.status !== 'Success') {
      throw new Error(`recipient status ${recipient.status}`);
    }
  }

  private async sendTermii(to: string, body: string): Promise<void> {
    const response = await fetch(`${env.termii.baseUrl}/api/sms/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: env.termii.apiKey,
        to,
        from: env.termii.senderId,
        sms: body,
        type: 'plain',
        channel: 'generic',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status >= 500) throw new Error(`HTTP ${response.status}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = (await response.json()) as { code?: string; message?: string };
    if (payload.code && payload.code !== 'ok') {
      throw new Error(payload.message ?? payload.code);
    }
  }

  private async record(
    to: string,
    body: string,
    provider: SmsProvider,
    status: 'SENT' | 'FAILED',
    attempts: number,
    lastError?: string,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO sms_outbox
         (to_e164, body, provider, status, attempts, last_error, sent_at)
       VALUES ($1, $2, $3, $4::sms_outbox_state, $5, $6,
               CASE WHEN $4::text = 'SENT' THEN NOW() END)`,
      [to, body.slice(0, 1610), provider, status, attempts, lastError ?? null],
    );
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
