/**
 * field-api entry point (TRD §1 — Field Write API).
 *
 * Separate deployment from command-api so dashboard refreshes or IReV
 * slowdowns can never affect field reporting (PRD §8 NFR: Traffic Isolation).
 * Serves: agent auth, field check-ins, R2 presigns, result commits and the
 * Africa's Talking SMS/USSD webhooks.
 */

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FieldAppModule } from './field/field-app.module';
import { env } from './config/env';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(FieldAppModule, {
    logger: ['error', 'warn', 'log', 'debug', 'verbose'],
  });

  app.setGlobalPrefix('api/v1', { exclude: ['health', 'readyz'] });

  app.enableCors({
    origin: env.corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    maxAge: 86400,
  });
  app.getHttpAdapter().getInstance().disable('x-powered-by');

  await app.listen(env.fieldApiPort, '0.0.0.0');
  console.log(`field-api listening on :${env.fieldApiPort} (env=${env.nodeEnv})`);
}

void bootstrap();
