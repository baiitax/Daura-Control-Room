import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../common/guards/tokens';

/**
 * Field Write API health endpoints (liveness / readiness probes).
 * Used by container orchestrators and the Election Day uptime monitor
 * (PRD KPI: ≥ 99.9% core API availability across the 48-hour window).
 */
@Controller()
export class HealthController {
  @Public()
  @Get('health')
  health(): { status: 'ok'; service: string; uptime_s: number } {
    return {
      status: 'ok',
      service: 'field-api',
      uptime_s: Math.round(process.uptime()),
    };
  }

  @Public()
  @Get('readyz')
  ready(): { status: 'ready'; service: string } {
    // Phase 2 wires the PostgreSQL/Redis dependency probes here; until the
    // data layer lands, readiness mirrors liveness for the field-api.
    if (process.env['DATABASE_URL'] === undefined && process.env['REQUIRE_DB'] === '1') {
      throw new ServiceUnavailableException('DATABASE_URL is not configured');
    }
    return { status: 'ready', service: 'field-api' };
  }
}
