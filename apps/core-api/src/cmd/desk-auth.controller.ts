import { Body, Controller, Ip, Post, BadRequestException } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { Public } from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  deskLoginRequestSchema,
  type DeskLoginRequest,
} from '@daura/shared-types';

/**
 * Command-desk authentication (TRD §2.1) — served by command-api so the
 * Situation Room client never crosses over to the field write service.
 * phone + 6-digit PIN, no device binding; PU_AGENT is refused (agents use
 * agent-login on field-api where the device binding is enforced).
 */
@Controller('auth')
export class DeskAuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('desk-login')
  deskLogin(
    @Body(new ZodValidationPipe(deskLoginRequestSchema)) dto: DeskLoginRequest,
    @Ip() ip: string,
  ) {
    return this.auth.deskLogin(dto, ip);
  }

  @Public()
  @Post('refresh')
  refresh(
    @Body() body: { refresh_token?: unknown },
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
