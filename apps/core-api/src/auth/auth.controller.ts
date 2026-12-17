import { BadRequestException, Body, Controller, Ip, Post } from '@nestjs/common';
import { AuthService } from './auth.service';
import { Public } from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  agentLoginRequestSchema,
  type AgentLoginRequest,
} from '@daura/shared-types';

/**
 * POST /api/v1/auth/agent-login (TRD §2.1) — public, rate-limited, audited.
 */
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('agent-login')
  login(
    @Body(new ZodValidationPipe(agentLoginRequestSchema)) dto: AgentLoginRequest,
    @Ip() ip: string,
  ) {
    return this.auth.login(dto, ip);
  }

  @Public()
  @Post('refresh')
  refresh(
    @Body()
    body: { refresh_token?: unknown },
    @Ip() ip: string,
  ) {
    if (typeof body.refresh_token !== 'string' || body.refresh_token.length < 32) {
      throw new BadRequestException({
        code: 'INVALID_REFRESH_TOKEN',
        message: 'refresh_token is required',
      });
    }
    return this.auth.refresh(body.refresh_token, ip);
  }
}
