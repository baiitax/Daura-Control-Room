import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Pool } from 'pg';
import type {
  ReconciliationDto,
  ReconciliationQuery,
  ReconciliationResolveRequest,
} from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import type { RequestMeta } from '../common/request-meta';
import { R2Service } from '../storage/r2.service';
import { AuditService } from '../common/audit/audit.module';
import { SocketIoService } from '../socket/socket.service';
import type { AuthenticatedUser } from '../common/guards/tokens';

interface ReconRow {
  id: string;
  pu_code: string;
  state: string;
  agent_submission_id: string | null;
  irev_snapshot_id: string;
  vote_variance: number | null;
  party_variance: Record<string, number> | null;
  is_overwrite: boolean;
  computed_at: Date;
  ward_code: string;
  lga_code: string;
  agent_ec8a_key: string | null;
  agent_sha256: string | null;
  irev_file_key: string;
  irev_sha256: string;
  resolved_at: Date | null;
  resolution_notes: string | null;
}

function parseResolution(raw: string | null): ReconciliationDto['resolution'] {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as { decision?: unknown; notes?: unknown };
    if (typeof parsed.decision !== 'string') return null;
    return {
      decision: parsed.decision,
      notes: typeof parsed.notes === 'string' ? parsed.notes : null,
    };
  } catch {
    return null;
  }
}

/**
 * IReV reconciliation reader + adjudication (TRD §2.4, PRD G4): mismatched
 * PUs with side-by-side 15-minute presigned URLs (Agent EC8A vs IReV sheet),
 * SHA-256 hashes and party-by-party variance. The Python worker owns the
 * computed rows; LEGAL/ADMIN own the human `resolve` decision.
 */
@Injectable()
export class IrevService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly r2: R2Service,
    private readonly audit: AuditService,
    private readonly sockets: SocketIoService,
  ) {}

  async list(query: ReconciliationQuery): Promise<{
    items: ReconciliationDto[];
    total: number;
  }> {
    const resolvedFilter =
      query.resolved === undefined
        ? null
        : query.resolved === 'true';
    // CALC-03 (red-team): one row per PU — the LATEST verdict — before any
    // filter, so a re-OCR'd/re-reconciled PU never appears twice (and stale
    // historical rows cannot pass the state/resolved filters).
    const { rows: countRows } = await this.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM (
         SELECT DISTINCT ON (r.pu_code) r.state, r.resolved_at
           FROM reconciliations r
           JOIN polling_units p ON p.pu_code = r.pu_code
          WHERE ($2::int IS NULL OR p.lga_id = $2)
            AND ($3::int IS NULL OR p.ward_id = $3)
          ORDER BY r.pu_code, r.computed_at DESC
       ) latest
        WHERE ($1::text IS NULL OR latest.state = $1::reconciliation_state)
          AND ($4::boolean IS NULL OR (latest.resolved_at IS NOT NULL) = $4)`,
      [
        query.status ?? null,
        query.lga_id ?? null,
        query.ward_id ?? null,
        resolvedFilter,
      ],
    );

    const { rows } = await this.pool.query<ReconRow>(
      `SELECT latest.* FROM (
         SELECT DISTINCT ON (r.pu_code)
                r.id, r.pu_code, r.state AS state,
                r.agent_submission_id, r.irev_snapshot_id,
                r.vote_variance, r.party_variance, r.computed_at,
                w.code AS ward_code, l.code AS lga_code,
                s.ec8a_file_key AS agent_ec8a_key,
                s.ec8a_sha256 AS agent_sha256,
                snap.file_key AS irev_file_key,
                snap.file_sha256 AS irev_sha256,
                COALESCE(snap.is_overwrite, false) AS is_overwrite,
                r.resolved_at, r.notes AS resolution_notes
           FROM reconciliations r
           JOIN polling_units p ON p.pu_code = r.pu_code
           JOIN wards w ON w.id = p.ward_id
           JOIN lgas l  ON l.id = p.lga_id
           JOIN irev_snapshots snap ON snap.id = r.irev_snapshot_id
           LEFT JOIN agent_submissions s ON s.id = r.agent_submission_id
          WHERE ($2::int IS NULL OR p.lga_id = $2)
            AND ($3::int IS NULL OR p.ward_id = $3)
          ORDER BY r.pu_code, r.computed_at DESC
       ) latest
       WHERE ($1::text IS NULL OR latest.state = $1::reconciliation_state)
         AND ($4::boolean IS NULL OR (latest.resolved_at IS NOT NULL) = $4)
       ORDER BY CASE latest.state
                 WHEN 'DISCREPANCY_CRITICAL' THEN 0
                 WHEN 'IREV_UNREADABLE' THEN 1
                 WHEN 'PENDING_OCR_REVIEW' THEN 2
                 WHEN 'AGENT_AHEAD' THEN 3
                 WHEN 'IREV_AHEAD' THEN 4
                 ELSE 5 END,
               latest.computed_at DESC
       LIMIT $5 OFFSET $6`,
      [
        query.status ?? null,
        query.lga_id ?? null,
        query.ward_id ?? null,
        resolvedFilter,
        query.limit,
        query.offset,
      ],
    );

    const items: ReconciliationDto[] = [];
    for (const row of rows) {
      items.push({
        id: row.id,
        pu_code: row.pu_code,
        ward_code: row.ward_code,
        lga_code: row.lga_code,
        state: row.state as ReconciliationDto['state'],
        agent_submission_id: row.agent_submission_id,
        irev_snapshot_id: row.irev_snapshot_id,
        agent_ec8a_url: row.agent_ec8a_key
          ? await this.r2.presignGet(row.agent_ec8a_key)
          : null,
        irev_sheet_url: await this.r2.presignGet(row.irev_file_key),
        agent_sha256: row.agent_sha256,
        irev_sha256: row.irev_sha256,
        vote_variance: row.vote_variance,
        party_variance: row.party_variance,
        is_overwrite: row.is_overwrite,
        computed_at: row.computed_at.toISOString(),
        resolved_at: row.resolved_at?.toISOString() ?? null,
        resolution: parseResolution(row.resolution_notes),
      });
    }
    return { items, total: Number(countRows[0]?.total ?? 0) };
  }

  /**
   * PRD G4 — adjudicate an OPEN discrepancy (first write wins). Records the
   * decision + adjudicator in the append-only audit trail and pushes
   * `irev:resolved` to the wall + legal desk.
   */
  async resolve(
    id: string,
    dto: ReconciliationResolveRequest,
    user: AuthenticatedUser,
    meta: RequestMeta,
  ): Promise<{ id: string; resolved_at: string; decision: string }> {
    const notes = JSON.stringify({
      decision: dto.decision,
      notes: dto.notes ?? null,
    });
    const { rows: existingRows } = await this.pool.query<{
      state: string;
      resolved_at: Date | null;
    }>(
      'SELECT state::text AS state, resolved_at FROM reconciliations WHERE id = $1',
      [id],
    );
    const existing = existingRows[0];
    if (existing === undefined) {
      throw new NotFoundException({
        code: 'RECONCILIATION_NOT_FOUND',
        message: 'No reconciliation with that id',
      });
    }
    if (existing.resolved_at !== null) {
      throw new ConflictException({
        code: 'ALREADY_RESOLVED',
        message: 'This discrepancy has already been adjudicated',
      });
    }
    if (existing.state === 'MATCHED') {
      throw new ConflictException({
        code: 'NOT_OPEN_DISCREPANCY',
        message: 'MATCHED rows need no adjudication — only open discrepancies resolve',
      });
    }

    const { rows } = await this.pool.query<{
      id: string;
      pu_code: string;
      state: string;
      resolved_at: Date;
    }>(
      `UPDATE reconciliations
          SET resolved_by = $2,
              resolved_at = now(),
              notes = $3
        WHERE id = $1
          AND resolved_at IS NULL
        RETURNING id, pu_code, state::text AS state, resolved_at`,
      [id, user.sub, notes],
    );
    const row = rows[0];
    if (row === undefined) {
      // Lost a first-write-wins race with another adjudicator.
      throw new ConflictException({
        code: 'ALREADY_RESOLVED',
        message: 'This discrepancy has already been adjudicated',
      });
    }

    await this.audit.record({
      actorUserId: user.sub,
      actorRole: user.role,
      action: 'RECONCILIATION_RESOLVED',
      entityType: 'reconciliations',
      entityId: row.id,
      ipAddress: meta.ip,
      userAgent: meta.userAgent,
      afterState: { decision: dto.decision, notes: dto.notes ?? null },
    });
    this.sockets.emitIrevResolved({
      reconciliation_id: row.id,
      pu_code: row.pu_code,
      state: row.state,
      decision: dto.decision,
      resolved_by: user.sub,
    });

    return {
      id: row.id,
      resolved_at: row.resolved_at.toISOString(),
      decision: dto.decision,
    };
  }
}
