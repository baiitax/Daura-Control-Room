import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CmdModule } from './cmd.module';
import { AdminModule } from '../admin/admin.module';
import { PgModule } from '../db/pg.module';
import { RedisModule } from '../db/redis.module';
import { CommonModule } from '../common/common.module';
import { R2Module } from '../storage/r2.service';
import { SocketModule } from '../socket/socket.module';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';

/**
 * command-api application root (TRD §1): read/config services — dashboards,
 * clerk desk, incident board, legal exports, admin actions, and the
 * Situation Room Socket.io gateway.
 */
@Module({
  imports: [
    CmdModule,
    AdminModule,
    PgModule,
    RedisModule,
    CommonModule,
    R2Module,
    SocketModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }],
})
export class CmdAppModule {}
