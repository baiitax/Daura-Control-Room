import { Body, Controller, Post } from '@nestjs/common';
import { AdminService } from './admin.service';
import {
  Capabilities,
  CurrentUser,
  type AuthenticatedUser,
} from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  irevActivateRequestSchema,
  type IrevActivateRequest,
} from '@daura/shared-types';

@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  /** POST /api/v1/admin/irev/activate (TRD §3.3) — ADMIN only. */
  @Post('irev/activate')
  @Capabilities('admin:configure_irev')
  activate(
    @Body(new ZodValidationPipe(irevActivateRequestSchema))
    dto: IrevActivateRequest,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.admin.activateIrev(dto, user);
  }
}
