import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { LegalService } from './legal.service';
import { Capabilities, CurrentUser, type AuthenticatedUser } from '../common/guards/tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  exportDossierRequestSchema,
  legalExportQuerySchema,
  type ExportDossierRequest,
  type LegalExportQuery,
} from '@daura/shared-types';

/** Legal Evidence Pack Exporter endpoints (PRD FR-5.4 / TRD §2.4). */
@Controller('legal')
export class LegalController {
  constructor(private readonly legal: LegalService) {}

  @Post('export-dossier')
  @Capabilities('legal:export_dossier')
  requestExport(
    @Body(new ZodValidationPipe(exportDossierRequestSchema))
    dto: ExportDossierRequest,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.legal.requestExport(dto, user.sub, user.role);
  }

  @Get('exports')
  @Capabilities('legal:view_hash_trail')
  list(@Query(new ZodValidationPipe(legalExportQuerySchema)) query: LegalExportQuery) {
    return this.legal.list(query);
  }
}
