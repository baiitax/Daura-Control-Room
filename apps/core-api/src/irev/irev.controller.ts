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
import { IrevService } from './irev.service';
import { metaOf } from '../common/request-meta';
import { Capabilities, CurrentUser, type AuthenticatedUser } from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  reconciliationQuerySchema,
  reconciliationResolveRequestSchema,
  type ReconciliationQuery,
  type ReconciliationResolveRequest,
} from '@daura/shared-types';

/** IReV reconciliation (TRD §2.4 + PRD G4 adjudication). */
@Controller('irev')
export class IrevController {
  constructor(private readonly irev: IrevService) {}

  @Get('reconciliations')
  @Capabilities('legal:view_reconciliation')
  list(
    @Query(new ZodValidationPipe(reconciliationQuerySchema))
    query: ReconciliationQuery,
  ) {
    return this.irev.list(query);
  }

  /**
   * PATCH /api/v1/irev/reconciliations/:id/resolve — LEGAL/ADMIN adjudicate
   * an open discrepancy (ACCEPT_AGENT | ACCEPT_IREV | ESCALATE_LEGAL).
   * First write wins: a second resolve on the same row → 409.
   */
  @Patch('reconciliations/:id/resolve')
  @Capabilities('legal:resolve_reconciliation')
  resolve(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(reconciliationResolveRequestSchema))
    dto: ReconciliationResolveRequest,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.irev.resolve(id, dto, user, metaOf(req));
  }
}
