import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import type {
  ClerkQueueItem,
  ClerkQueueQuery,
  ClerkVerifyRequest,
} from '@daura/shared-types';
import { redisKeys } from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import type { RequestMeta } from '../common/request-meta';
import { REDIS_CLIENT } from '../db/redis.module';
import { AuditService } from '../common/audit/audit.module';
import { GatewayService } from '../webhooks/gateway.service';
import { R2Service } from '../storage/r2.service';
import { SocketIoService } from '../socket/socket.service';
import type { AuthenticatedUser } from '../common/guards/tokens';

interface QueueRow {
  submission_id: string;
  pu_code: string;
  pu_name: string;
  ward_name: string;
  lga_name: string;
  lga_code: string;
  agent_name: string | null;
  agent_phone: string | null;
  channel: string;
  accredited_voters: number;
  valid_votes: number;
  rejected_votes: number;
  party_scores: Record<string, number>;
  anomaly_flags: string[];
  ec8a_sha256: string | null;
  ec8a_file_key: string | null;
  client_timestamp: Date | null;
  server_timestamp: Date;
}

/**
 * Desk Clerk Verification (TRD §2.4 / PRD FR-3.4): FIFO queue of SUBMITTED
 * results with 15-minute presigned EC8A URLs; decisions move the dual-stage
 * state machine, invalidate the PVT cache, broadcast `pvt:updated`, and
 * SMS the agent on rejection (re-upload request).
 */
@Injectable()
export class ClerkService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly audit: AuditService,
    private readonly r2: R2Service,
    private readonly gateway: GatewayService,
    private readonly sockets: SocketIoService,
  ) {}

  async queue(query: ClerkQueueQuery): Promise<{
    items: ClerkQueueItem[];
    total: number;
  }> {
    const { rows: countRows } = await this.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total
         FROM agent_submissions s
        WHERE s.verification_status = 'SUBMITTED'
          AND ($1::int IS NULL OR s.lga_id = $1)
          AND ($2::int IS NULL OR s.ward_id = $2)`,
      [query.lga_id ?? null, query.ward_id ?? null],
    );

    const { rows } = await this.pool.query<QueueRow>(
      `SELECT s.id AS submission_id, s.pu_code,
              p.name AS pu_name, w.name AS ward_name,
              l.name AS lga_name, l.code AS lga_code,
              u.full_name AS agent_name, u.phone_e164 AS agent_phone,
              s.channel::text AS channel,
              s.accredited_voters, s.valid_votes, s.rejected_votes,
              s.party_scores, s.anomaly_flags::text[] AS anomaly_flags,
              s.ec8a_sha256, s.ec8a_file_key,
              s.client_timestamp, s.server_timestamp
         FROM agent_submissions s
         JOIN polling_units p ON p.pu_code = s.pu_code
         JOIN wards w         ON w.id = s.ward_id
         JOIN lgas l          ON l.id = s.lga_id
         LEFT JOIN users u    ON u.id = s.agent_user_id
        WHERE s.verification_status = 'SUBMITTED'
          AND ($1::int IS NULL OR s.lga_id = $1)
          AND ($2::int IS NULL OR s.ward_id = $2)
        ORDER BY s.server_timestamp ASC
        LIMIT $3 OFFSET $4`,
      [
        query.lga_id ?? null,
        query.ward_id ?? null,
        query.limit,
        query.offset,
      ],
    );

    const items: ClerkQueueItem[] = [];
    for (const row of rows) {
      items.push({
        submission_id: row.submission_id,
        pu_code: row.pu_code,
        pu_name: row.pu_name,
        ward_name: row.ward_name,
        lga_name: row.lga_name,
        agent_name: row.agent_name ?? 'UNKNOWN',
        channel: row.channel as ClerkQueueItem['channel'],
        accredited_voters: row.accredited_voters,
        valid_votes: row.valid_votes,
        rejected_votes: row.rejected_votes,
        party_scores: row.party_scores,
        anomaly_flags: row.anomaly_flags as ClerkQueueItem['anomaly_flags'],
        ec8a_sha256: row.ec8a_sha256,
        ec8a_url: row.ec8a_file_key
          ? await this.r2.presignGet(row.ec8a_file_key)
          : null,
        // WF-05: photoless rows surface a red call-back chip on the desk.
        photo_missing: row.ec8a_file_key == null,
        client_timestamp: row.client_timestamp
          ? row.client_timestamp.toISOString()
          : null,
        server_timestamp: row.server_timestamp.toISOString(),
      });
    }
    return { items, total: Number(countRows[0]?.total ?? 0) };
  }

  async verify(
    submissionId: string,
    dto: ClerkVerifyRequest,
    user: AuthenticatedUser,
    meta: RequestMeta,
  ): Promise<{ submission_id: string; verification_status: string }> {
    let ec8aHash = '';
    let lgaCode = '';
    let agentPhone: string | null = null;
    let puCode = '';
    // WF-04: the row this decision supersedes (chain-of-custody link).
    let supersedesId: string | null = null;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{
        id: string;
        pu_code: string;
        lga_id: number;
        lga_code: string;
        verification_status: string;
        ec8a_sha256: string;
        ec8a_file_key: string | null;
        valid_votes: number;
        agent_phone: string | null;
        party_scores: Record<string, number>;
      }>(
        `SELECT s.id, s.pu_code, s.lga_id, l.code AS lga_code,
                s.verification_status::text AS verification_status,
                s.ec8a_sha256, s.ec8a_file_key, s.valid_votes, s.party_scores,
                u.phone_e164 AS agent_phone
           FROM agent_submissions s
           JOIN lgas l ON l.id = s.lga_id
           LEFT JOIN users u ON u.id = s.agent_user_id
          WHERE s.id = $1
          FOR UPDATE OF s`,
        [submissionId],
      );
      const submission = rows[0];
      if (!submission) {
        throw new NotFoundException({
          code: 'SUBMISSION_NOT_FOUND',
          message: 'Submission not found',
        });
      }
      if (submission.verification_status !== 'SUBMITTED') {
        throw new ConflictException({
          code: 'ALREADY_ACTIONED',
          message: `Submission is ${submission.verification_status} — only SUBMITTED items can be verified`,
        });
      }

      // Snapshot for post-commit side effects (audit, WS deltas, SMS).
      ec8aHash = submission.ec8a_sha256;
      lgaCode = submission.lga_code;
      agentPhone = submission.agent_phone;
      puCode = submission.pu_code;

      if (dto.decision === 'VERIFIED') {
        // WF-05 (red-team): photoless (SMS/USSD) rows need the explicit
        // voice call-back override — evidence or a recorded call-back,
        // enforced again by chk_verified_requires_photo (0008).
        if (
          !submission.ec8a_file_key &&
          (!dto.photoless_call_back ||
            !dto.notes ||
            !/call-back confirmed/i.test(dto.notes))
        ) {
          throw new ConflictException({
            code: 'PHOTO_REQUIRED',
            message:
              'No EC8A photo on this row — set photoless_call_back and record notes containing "call-back confirmed"',
          });
        }
        // One VERIFIED per PU (partial UNIQUE): supersede any previous one —
        // never silently drop it (both rows stay in history, SUPERSEDED keeps
        // the evidence chain intact).
        const { rows: superseded } = await client.query<{ id: string }>(
          `UPDATE agent_submissions
              SET verification_status = 'SUPERSEDED', updated_at = NOW()
            WHERE pu_code = $1
              AND verification_status = 'VERIFIED'
              AND id <> $2
          RETURNING id`,
          [submission.pu_code, submissionId],
        );
        // WF-04 (red-team): stamp the revision chain on the new row so a
        // reviewer can machine-link "what did this replace?".
        supersedesId = superseded[0]?.id ?? null;
        await client.query(
          `UPDATE agent_submissions
              SET verification_status = 'VERIFIED',
                  clerk_user_id = $2,
                  clerk_notes = $3,
                  supersedes_submission_id = COALESCE($4, supersedes_submission_id),
                  verified_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1`,
          [submissionId, user.sub, dto.notes ?? null, supersedesId],
        );
      } else if (dto.decision === 'REJECTED_UNCLEAR') {
        await client.query(
          `UPDATE agent_submissions
              SET verification_status = 'REJECTED_UNCLEAR',
                  clerk_user_id = $2,
                  clerk_notes = $3,
                  rejected_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1`,
          [submissionId, user.sub, dto.notes ?? null],
        );
      } else {
        await client.query(
          `UPDATE agent_submissions
              SET verification_status = 'FLAGGED_DISPUTE',
                  clerk_user_id = $2,
                  clerk_notes = $3,
                  updated_at = NOW()
            WHERE id = $1`,
          [submissionId, user.sub, dto.notes ?? null],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    const auditAction =
      dto.decision === 'VERIFIED'
        ? 'SUBMISSION_VERIFIED'
        : dto.decision === 'REJECTED_UNCLEAR'
          ? 'SUBMISSION_REJECTED'
          : 'SUBMISSION_FLAGGED';

    await this.audit.record({
      actorUserId: user.sub,
      actorRole: user.role,
      action: auditAction,
      entityType: 'agent_submissions',
      entityId: submissionId,
      fileSha256: ec8aHash,
      ipAddress: meta.ip,
      userAgent: meta.userAgent,
      afterState: {
        decision: dto.decision,
        notes: dto.notes ?? null,
        // WF-04: which submission this decision replaced (chain of custody).
        supersedes_submission_id: supersedesId,
      },
    });

    // WF-01 (red-team): the reconciliation basis row just changed state —
    // queue a recompute so the Legal hub never shows a stale verdict.
    await this.redis
      .sadd(redisKeys.irevRecompute(), puCode)
      .catch(() => undefined);

    // TRD §2.4 side effects: PVT cache invalidation + WS broadcast.
    const deltas = await this.pvtDeltas(lgaCode);
    await this.redis.del(redisKeys.pvtZoneSummary());
    await this.redis.del(redisKeys.lgaTally(lgaCode));
    this.sockets.emitPvtUpdated({
      lga_code: lgaCode,
      lga_room: `lga:${lgaCode.replace('/', '-')}`,
      reason: 'clerk_verification',
      decision: dto.decision,
      deltas,
    });

    // Rejection → re-upload SMS to the agent (recorded in sms_outbox even
    // when no gateway is configured — failover proof).
    if (dto.decision === 'REJECTED_UNCLEAR' && agentPhone) {
      await this.gateway.send(
        agentPhone,
        `DAURA: EC8A for PU ${puCode} was REJECTED (unclear photo). Retake and resend now.`,
      );
    }

    return {
      submission_id: submissionId,
      verification_status: dto.decision,
    };
  }

  /** LGA + zone verified-vote deltas produced by this decision (WS payload). */
  private async pvtDeltas(
    lgaCode: string,
  ): Promise<Record<string, unknown>> {
    const { rows } = await this.pool.query<{
      lga_valid: string;
      zone_valid: string;
    }>(
      `SELECT COALESCE((SELECT sum(valid_votes)::text FROM agent_submissions s
          JOIN lgas l2 ON l2.id = s.lga_id
          WHERE s.verification_status = 'VERIFIED' AND l2.code = $1), '0') AS lga_valid,
          COALESCE((SELECT sum(valid_votes)::text FROM agent_submissions
          WHERE verification_status = 'VERIFIED'), '0') AS zone_valid`,
      [lgaCode],
    );
    return {
      lga_valid_votes: Number(rows[0]?.lga_valid ?? 0),
      zone_valid_votes: Number(rows[0]?.zone_valid ?? 0),
    };
  }
}
