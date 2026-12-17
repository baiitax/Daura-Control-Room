import { Controller, Get, Query } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { Capabilities, CurrentUser, type AuthenticatedUser } from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { dashboardSummaryQuerySchema } from '@daura/shared-types';

/** GET /api/v1/dashboard/summary (TRD §2.4) — Redis-cached, < 20 ms. */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('summary')
  @Capabilities('exec:dashboard')
  summary(
    @Query(new ZodValidationPipe(dashboardSummaryQuerySchema))
    query: { lga_code?: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.dashboard.summary(user.role, query.lga_code);
  }

  /** GET /api/v1/dashboard/kpis (PRD §1.3 instrumented KPIs). */
  @Get('kpis')
  @Capabilities('exec:dashboard')
  kpis(
    @Query(new ZodValidationPipe(dashboardSummaryQuerySchema))
    query: { lga_code?: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.dashboard.kpis(user.role, query.lga_code);
  }

  /** GET /api/v1/dashboard/analytics — chart feed for wall/video-wall/report. */
  @Get('analytics')
  @Capabilities('exec:dashboard')
  analytics(
    @Query(new ZodValidationPipe(dashboardSummaryQuerySchema))
    query: { lga_code?: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.dashboard.analytics(user.role, query.lga_code);
  }

  /** GET /api/v1/dashboard/system — service liveness + key counts. */
  @Get('system')
  @Capabilities('exec:dashboard')
  system() {
    return this.dashboard.system();
  }
}
