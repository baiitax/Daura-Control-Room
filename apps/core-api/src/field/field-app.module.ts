import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { FieldModule } from './field.module';
import { AuthModule } from '../auth/auth.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { PgModule } from '../db/pg.module';
import { RedisModule } from '../db/redis.module';
import { R2Module } from '../storage/r2.service';
import { CommonModule } from '../common/common.module';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';

/**
 * field-api application root (TRD §1): write-heavy services only — auth,
 * field writes, gateway webhooks. Imported by src/field-main.ts.
 */
@Module({
  imports: [
    FieldModule,
    AuthModule,
    WebhooksModule,
    PgModule,
    RedisModule,
    R2Module,
    CommonModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }],
})
export class FieldAppModule {}
