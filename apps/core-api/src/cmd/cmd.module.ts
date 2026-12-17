import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { DeskAuthController } from './desk-auth.controller';
import { AuthCoreModule } from '../auth/auth-core.module';
import { ClerkModule } from '../clerk/clerk.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { IncidentsModule } from '../incidents/incidents.module';
import { IrevModule } from '../irev/irev.module';
import { LegalModule } from '../legal/legal.module';

/**
 * Command Read & WebSocket API root module (TRD §1): Redis-cached
 * dashboards, clerk verification, incident dispatch board, legal exports
 * and command-desk authentication. Socket.io attaches via SocketModule
 * (imported by the application root).
 */
@Module({
  imports: [
    AuthCoreModule,
    ClerkModule,
    DashboardModule,
    IncidentsModule,
    IrevModule,
    LegalModule,
  ],
  controllers: [HealthController, DeskAuthController],
})
export class CmdModule {}
