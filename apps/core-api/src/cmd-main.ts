/**
 * command-api entry point (TRD §1 — Command Read & WebSocket API).
 *
 * Read-heavy, Redis-cached, Socket.io broadcasting for the Daura Situation
 * Room. Deployed independently from field-api. Phase 2 ships admin actions
 * (IReV activation); clerk/dashboard/socket modules arrive in Sprint 3.
 */

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { CmdAppModule } from './cmd/cmd-app.module';
import { env } from './config/env';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(CmdAppModule, {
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

  await app.listen(env.cmdApiPort, '0.0.0.0');
  console.log(`command-api listening on :${env.cmdApiPort} (env=${env.nodeEnv})`);
}

void bootstrap();
