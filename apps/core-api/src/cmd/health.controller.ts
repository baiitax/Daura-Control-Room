import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/guards/tokens';

/**
 * Command Read & WebSocket API health endpoints. Serves the Situation Room
 * stack (dashboards, clerk desk, legal exports, Socket.io broadcasts).
 */
@Controller()
export class HealthController {
  @Public()
  @Get('health')
  health(): { status: 'ok'; service: string; uptime_s: number } {
    return {
      status: 'ok',
      service: 'command-api',
      uptime_s: Math.round(process.uptime()),
    };
  }

  @Public()
  @Get('readyz')
  ready(): { status: 'ready'; service: string } {
    return { status: 'ready', service: 'command-api' };
  }
}
