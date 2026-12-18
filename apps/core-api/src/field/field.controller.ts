import {
  Body,
  Controller,
  Get,
  Headers,
  Ip,
  Post,
  Req,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Request } from 'express';
import { FieldService } from './field.service';
import { Capabilities, type AuthenticatedUser } from '../common/guards/tokens';
import { CurrentUser } from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  IDEMPOTENCY_KEY_HEADER,
  fieldStatusRequestSchema,
  presignRequestSchema,
  resultCommitRequestSchema,
  sosRequestSchema,
  type FieldStatusRequest,
  type PresignRequest,
  type ResultCommitRequest,
  type SosRequest,
} from '@daura/shared-types';

type MetaRequest = Request & { user?: AuthenticatedUser };

function metaOf(req: MetaRequest): { ip: string; userAgent?: string } {
  return {
    ip: req.ip ?? req.socket.remoteAddress ?? 'unknown',
    userAgent: req.headers['user-agent'],
  };
}

/**
 * Field Write endpoints (TRD §2.2/§2.3). All three writes are idempotent and
 * rate-limited; capability checks run through the shared RBAC matrix.
 */
@Controller('field')
export class FieldController {
  constructor(private readonly field: FieldService) {}

  @Post('status')
  @Capabilities('field:check_in')
  submitStatus(
    @Body(new ZodValidationPipe(fieldStatusRequestSchema))
    dto: FieldStatusRequest,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: MetaRequest,
  ) {
    if (!idempotencyKey || !isUuid(idempotencyKey)) {
      throw new UnprocessableEntityException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: `${IDEMPOTENCY_KEY_HEADER} header must be a UUID`,
      });
    }
    return this.field.submitStatus(dto, user, idempotencyKey, metaOf(req));
  }

  @Post('results/presign')
  @Capabilities('field:submit_result')
  presign(
    @Body(new ZodValidationPipe(presignRequestSchema)) dto: PresignRequest,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: MetaRequest,
  ) {
    return this.field.presign(dto, user, metaOf(req));
  }

  @Post('results')
  @Capabilities('field:submit_result')
  commit(
    @Body(new ZodValidationPipe(resultCommitRequestSchema))
    dto: ResultCommitRequest,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: MetaRequest,
  ) {
    if (!idempotencyKey || !isUuid(idempotencyKey)) {
      throw new UnprocessableEntityException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: `${IDEMPOTENCY_KEY_HEADER} header must be a UUID`,
      });
    }
    return this.field.commitResult(dto, user, idempotencyKey, metaOf(req));
  }

  /**
   * GET /api/v1/field/submissions/mine — the caller's own-PU submissions
   * (PWA receipt loop: delivery receipt + clerk verification state).
   * field:submit_result is the agent-only capability, so no desk role can
   * reach this; the query is additionally scoped to the bound pu_code.
   */
  @Get('submissions/mine')
  @Capabilities('field:submit_result')
  mySubmissions(@CurrentUser() user: AuthenticatedUser) {
    return this.field.mySubmissions(user);
  }

  /**
   * GET /api/v1/field/status — the PU's persisted milestone events
   * (PWA P2-13: device-rebind recovery + supervisor-visible checklist).
   * Scoped to the caller's bound pu_code; check_in is the agent capability.
   */
  @Get('status')
  @Capabilities('field:check_in')
  statusEvents(@CurrentUser() user: AuthenticatedUser) {
    return this.field.statusEvents(user);
  }

  /** POST /api/v1/field/sos — one-tap incident alert (PRD FR-1.5). */
  @Post('sos')
  @Capabilities('field:sos')
  sos(
    @Body(new ZodValidationPipe(sosRequestSchema)) dto: SosRequest,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: MetaRequest,
  ) {
    if (!idempotencyKey || !isUuid(idempotencyKey)) {
      throw new UnprocessableEntityException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: `${IDEMPOTENCY_KEY_HEADER} header must be a UUID`,
      });
    }
    return this.field.submitSos(dto, user, idempotencyKey, metaOf(req));
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}
