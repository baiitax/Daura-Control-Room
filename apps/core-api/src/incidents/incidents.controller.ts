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
import { IncidentsService } from './incidents.service';
import { metaOf } from '../common/request-meta';
import { Capabilities, CurrentUser, type AuthenticatedUser } from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  incidentQuerySchema,
  incidentUpdateRequestSchema,
  type IncidentQuery,
  type IncidentUpdateRequest,
} from '@daura/shared-types';

/** Incident Command & Dispatch Board (PRD FR-5.3 / TRD §2.4). */
@Controller('incidents')
export class IncidentsController {
  constructor(private readonly incidents: IncidentsService) {}

  @Get()
  @Capabilities('incident:view_feed')
  list(
    @Query(new ZodValidationPipe(incidentQuerySchema)) query: IncidentQuery,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.incidents.list(query, user);
  }

  @Patch(':id')
  @Capabilities('incident:update_lifecycle')
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(incidentUpdateRequestSchema))
    dto: IncidentUpdateRequest,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.incidents.update(id, dto, user, metaOf(req));
  }
}
