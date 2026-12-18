import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { ClerkService } from './clerk.service';
import { metaOf } from '../common/request-meta';
import { Capabilities, CurrentUser, type AuthenticatedUser } from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  clerkQueueQuerySchema,
  clerkVerifyRequestSchema,
  type ClerkQueueQuery,
  type ClerkVerifyRequest,
} from '@daura/shared-types';

/** Desk Clerk Verification endpoints (TRD §2.4). */
@Controller('clerk')
export class ClerkController {
  constructor(private readonly clerk: ClerkService) {}

  @Get('queue')
  @Capabilities('clerk:view_queue')
  queue(@Query(new ZodValidationPipe(clerkQueueQuerySchema)) query: ClerkQueueQuery) {
    return this.clerk.queue(query);
  }

  @Patch('submissions/:id/verify')
  @Capabilities('clerk:verify_submission')
  verify(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(clerkVerifyRequestSchema)) dto: ClerkVerifyRequest,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.clerk.verify(id, dto, user, metaOf(req));
  }
}
