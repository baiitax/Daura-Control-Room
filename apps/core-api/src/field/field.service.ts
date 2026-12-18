import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { randomBytes } from 'node:crypto';
import {
  GEOFENCE_WARNING_METERS,
  evaluateAnomalies,
  type FieldStatusRequest,
  type FieldStatusResponse,
  type PresignRequest,
  type PresignResponse,
  type ResultCommitRequest,
  type ResultCommitResponse,
  type MilestoneEventType,
  type MySubmissionsResponse,
  type PuStatusEventsResponse,
  type SosRequest,
  type SosResponse,
  type VerificationState,
  redisKeys,
} from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import { REDIS_CLIENT } from '../db/redis.module';
import { R2Service } from '../storage/r2.service';
import { AuditService, IdempotencyService } from '../common/audit/audit.module';
import { WsRelayService } from '../common/relay/ws-relay.service';
import { evaluateGeofence } from '../common/geo/geofence';
import { env } from '../config/env';
import type { AuthenticatedUser } from '../common/guards/tokens';

/** Hard cap above the 200 KB compression target (FR-1.3) with headroom. */
const MAX_EC8A_BYTES = 256 * 1024;
/** SEC-02: keys rejected for size are remembered so a retry can never slip
 *  through even when the store sweep (DeleteObject) is unsupported/fails. */
const EC8A_REJECTED_PREFIX = 'ec8a:rejected:';
const EC8A_REJECTED_TTL_SEC = 86_400;

/**
 * SEC-02 (red-team): magic-byte validation — the declared Content-Type is
 * client input, so the stored bytes must actually match an EC8A format
 * (presign for purpose=ec8a accepts image/jpeg or image/webp only).
 */
function isEc8aMagic(b: Buffer): boolean {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return true; // JPEG SOI
  }
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return true; // RIFF….WEBP
  }
  return false;
}

interface PuRow {
  pu_code: string;
  ward_id: number;
  lga_id: number;
  registered_voters: number;
  /** Surveyed coordinates (null when the register has no fix). */
  lat: number | null;
  lng: number | null;
}

export interface RequestMeta {
  ip: string;
  userAgent?: string;
}

/**
 * Field Write API business logic (TRD §2.2 / §2.3):
 * idempotent milestones, presigned EC8A uploads, result commit with
 * server-side SHA-256 + automatic anomaly evaluation (PRD FR-3.1).
 */
@Injectable()
export class FieldService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly r2: R2Service,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly relay: WsRelayService,
  ) {}

  // -------------------------------------------------------------------------
  // POST /api/v1/field/status — milestone check-in (TRD §2.2)
  // -------------------------------------------------------------------------
  async submitStatus(
    dto: FieldStatusRequest,
    user: AuthenticatedUser,
    idempotencyKey: string,
    meta: RequestMeta,
  ): Promise<FieldStatusResponse> {
    this.assertOwnPu(user, dto.pu_code);
    await this.assertWriteRate(meta.ip);

    if (idempotencyKey !== dto.client_event_id) {
      throw new UnprocessableEntityException({
        code: 'IDEMPOTENCY_MISMATCH',
        message: 'Idempotency-Key header must equal body client_event_id',
      });
    }

    const cached = await this.idempotency.getCached<FieldStatusResponse>(
      idempotencyKey,
    );
    if (cached) return cached.body;

    const pu = await this.loadPu(dto.pu_code);
    const geofence = evaluateGeofence(
      dto.gps_lat !== undefined && dto.gps_lng !== undefined
        ? { lat: dto.gps_lat, lng: dto.gps_lng }
        : null,
      pu.lat !== null && pu.lng !== null ? { lat: pu.lat, lng: pu.lng } : null,
      GEOFENCE_WARNING_METERS,
    );

    const { rows } = await this.pool.query<{
      id: string;
      server_timestamp: Date;
    }>(
      `INSERT INTO pu_status_events
         (client_event_id, pu_code, user_id, event_type, channel,
          turnout_estimate, gps_lat, gps_lng, geofence_distance_m,
          geofence_warning, client_timestamp)
       VALUES ($1, $2, $3, $4, 'PWA', $5, $6, $7, $8, $9, $10)
       ON CONFLICT (client_event_id) DO NOTHING
       RETURNING id, server_timestamp`,
      [
        dto.client_event_id,
        dto.pu_code,
        user.sub,
        dto.event_type,
        dto.turnout_estimate ?? null,
        dto.gps_lat ?? null,
        dto.gps_lng ?? null,
        geofence.distanceM,
        geofence.warning,
        dto.client_timestamp,
      ],
    );

    const inserted = rows[0];
    if (!inserted) {
      // Retry of an already-stored event — replay the original outcome.
      const existing = await this.pool.query<{
        id: string;
        geofence_distance_m: number | null;
        geofence_warning: boolean;
        server_timestamp: Date;
      }>(
        `SELECT id, geofence_distance_m, geofence_warning, server_timestamp
           FROM pu_status_events WHERE client_event_id = $1`,
        [dto.client_event_id],
      );
      const row = existing.rows[0];
      if (!row) throw new NotFoundException('event vanished during replay');
      const replay: FieldStatusResponse = {
        event_id: row.id,
        geofence_distance_m: row.geofence_distance_m,
        geofence_warning: row.geofence_warning,
        server_timestamp: row.server_timestamp.toISOString(),
      };
      await this.idempotency.cache(idempotencyKey, 201, replay);
      return replay;
    }

    const response: FieldStatusResponse = {
      event_id: inserted.id,
      geofence_distance_m: geofence.distanceM,
      geofence_warning: geofence.warning,
      server_timestamp: inserted.server_timestamp.toISOString(),
    };

    await this.audit.record({
      actorUserId: user.sub,
      actorRole: user.role,
      action: 'FIELD_STATUS_CREATED',
      entityType: 'pu_status_events',
      entityId: inserted.id,
      idempotencyKey,
      ipAddress: meta.ip,
      userAgent: meta.userAgent,
      clientTimestamp: dto.client_timestamp,
      afterState: {
        pu_code: dto.pu_code,
        event_type: dto.event_type,
        geofence_distance_m: geofence.distanceM,
        geofence_warning: geofence.warning,
      },
    });
    await this.idempotency.cache(idempotencyKey, 201, response);
    return response;
  }

  // -------------------------------------------------------------------------
  // POST /api/v1/field/results/presign (TRD §2.3 step 1)
  // -------------------------------------------------------------------------
  async presign(
    dto: PresignRequest,
    user: AuthenticatedUser,
    meta: RequestMeta,
  ): Promise<PresignResponse> {
    this.assertOwnPu(user, dto.pu_code);
    await this.assertWriteRate(meta.ip);

    // No file extension: file_key must satisfy the strict contract
    // ^[\w\-/]+$ (no dots) — Content-Type rides on the presigned PUT.
    const purpose = dto.purpose ?? 'ec8a';
    const puSlug = dto.pu_code.replace(/\//g, '-');
    const prefix = purpose === 'sos_media' ? 'sos' : 'agent';
    const fileKey = `${prefix}/${puSlug}/${Date.now()}-${randomBytes(3).toString('hex')}`;
    const uploadUrl = await this.r2.presignPut(fileKey, dto.mime_type);

    return {
      upload_url: uploadUrl,
      file_key: fileKey,
      expires_in_sec: 300,
    };
  }

  // -------------------------------------------------------------------------
  // POST /api/v1/field/sos — one-tap PWA incident alert (PRD FR-1.5)
  // -------------------------------------------------------------------------
  async submitSos(
    dto: SosRequest,
    user: AuthenticatedUser,
    idempotencyKey: string,
    meta: RequestMeta,
  ): Promise<SosResponse> {
    await this.assertWriteRate(meta.ip);

    if (idempotencyKey !== dto.client_event_id) {
      throw new UnprocessableEntityException({
        code: 'IDEMPOTENCY_MISMATCH',
        message: 'Idempotency-Key header must equal body client_event_id',
      });
    }

    const cached = await this.idempotency.getCached<SosResponse>(idempotencyKey);
    if (cached) return cached.body;

    // The alert is bound to the agent's own PU (never a client-chosen unit).
    const puCode = user.pu_code;
    if (!puCode) {
      throw new ForbiddenException({
        code: 'NO_PU_ASSIGNED',
        message: 'Agent has no assigned polling unit',
      });
    }
    const pu = await this.loadPu(puCode);

    const severity =
      dto.category === 'THUGGERY_DISRUPTION' ||
      dto.category === 'RESULT_TAMPERING'
        ? 'HIGH'
        : 'MEDIUM';
    const mediaKeys = [dto.photo_file_key, dto.audio_file_key].filter(
      (key): key is string => key !== undefined,
    );

    const { rows } = await this.pool.query<{
      id: string;
      opened_at: Date;
    }>(
      `INSERT INTO incidents
         (client_event_id, category, severity, status, channel,
          reporter_user_id, pu_code, ward_id, lga_id, description,
          media_file_keys)
       VALUES ($1, $2, $3::incident_severity, 'OPEN', 'PWA',
               $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (client_event_id) DO NOTHING
       RETURNING id, opened_at`,
      [
        dto.client_event_id,
        dto.category,
        severity,
        user.sub,
        puCode,
        pu.ward_id,
        pu.lga_id,
        dto.note ?? dto.category,
        JSON.stringify(mediaKeys),
      ],
    );

    const inserted = rows[0];
    if (!inserted) {
      const existing = await this.pool.query<{
        id: string;
        opened_at: Date;
      }>(
        `SELECT id, opened_at FROM incidents WHERE client_event_id = $1`,
        [dto.client_event_id],
      );
      const row = existing.rows[0];
      if (!row) throw new NotFoundException('incident vanished during replay');
      const replay: SosResponse = {
        incident_id: row.id,
        status: 'OPEN',
        server_timestamp: row.opened_at.toISOString(),
      };
      await this.idempotency.cache(idempotencyKey, 201, replay);
      return replay;
    }

    const response: SosResponse = {
      incident_id: inserted.id,
      status: 'OPEN',
      server_timestamp: inserted.opened_at.toISOString(),
    };
    await this.audit.record({
      actorUserId: user.sub,
      actorRole: user.role,
      action: 'INCIDENT_CREATED',
      entityType: 'incidents',
      entityId: inserted.id,
      idempotencyKey,
      ipAddress: meta.ip,
      userAgent: meta.userAgent,
      clientTimestamp: dto.client_timestamp,
      afterState: {
        category: dto.category,
        severity,
        pu_code: puCode,
        media_count: mediaKeys.length,
      },
    });
    // Situation Room push (TRD §3.1): cmd-api owns the sockets.
    await this.relay.incidentCreated(dto.client_event_id);
    await this.idempotency.cache(idempotencyKey, 201, response);
    return response;
  }

  // -------------------------------------------------------------------------
  // POST /api/v1/field/results — result commit (TRD §2.3 step 2)
  // -------------------------------------------------------------------------
  async commitResult(
    dto: ResultCommitRequest,
    user: AuthenticatedUser,
    idempotencyKey: string,
    meta: RequestMeta,
  ): Promise<ResultCommitResponse> {
    this.assertOwnPu(user, dto.pu_code);
    await this.assertWriteRate(meta.ip);

    const cached = await this.idempotency.getCached<ResultCommitResponse>(
      idempotencyKey,
    );
    if (cached) return cached.body;

    // SEC-02 (red-team): a previously rejected oversized key stays rejected.
    const rejected = await this.redis
      .get(EC8A_REJECTED_PREFIX + dto.ec8a_file_key)
      .catch(() => null);
    if (rejected === 'BAD_FORMAT') {
      throw new UnsupportedMediaTypeException({
        code: 'EC8A_BAD_FORMAT',
        message: 'Compressed Form EC8A must be a JPEG or WebP image',
      });
    }
    if (rejected) {
      // 'TOO_LARGE' (and any legacy '1' from earlier builds)
      throw new PayloadTooLargeException({
        code: 'EC8A_TOO_LARGE',
        message: `Compressed Form EC8A must be ≤ ${MAX_EC8A_BYTES / 1024} KB`,
      });
    }
    // Probe Content-Length FIRST — hashObject buffers the whole object, so
    // an oversized upload must never reach it (OOM guard), and the abusive
    // object is swept immediately (best-effort: some stores lack DELETE).
    let contentLength: number;
    try {
      ({ contentLength } = await this.r2.headObject(dto.ec8a_file_key));
    } catch {
      throw new NotFoundException({
        code: 'EC8A_OBJECT_MISSING',
        message: 'Upload the compressed Form EC8A before committing the tally',
      });
    }
    if (contentLength > MAX_EC8A_BYTES) {
      await this.redis
        .set(
          EC8A_REJECTED_PREFIX + dto.ec8a_file_key,
          'TOO_LARGE',
          'EX',
          EC8A_REJECTED_TTL_SEC,
        )
        .catch(() => undefined);
      await this.r2.deleteObject(dto.ec8a_file_key).catch(() => undefined);
      throw new PayloadTooLargeException({
        code: 'EC8A_TOO_LARGE',
        message: `Compressed Form EC8A must be ≤ ${MAX_EC8A_BYTES / 1024} KB`,
      });
    }
    // SEC-02 (red-team): magic-byte check — reject payloads that are not
    // actually JPEG/WebP regardless of the declared Content-Type; sweep +
    // denylist the same way as the oversize path.
    const raw = await this.r2.getObjectBytes(dto.ec8a_file_key);
    if (!isEc8aMagic(raw)) {
      await this.redis
        .set(
          EC8A_REJECTED_PREFIX + dto.ec8a_file_key,
          'BAD_FORMAT',
          'EX',
          EC8A_REJECTED_TTL_SEC,
        )
        .catch(() => undefined);
      await this.r2.deleteObject(dto.ec8a_file_key).catch(() => undefined);
      throw new UnsupportedMediaTypeException({
        code: 'EC8A_BAD_FORMAT',
        message: 'Compressed Form EC8A must be a JPEG or WebP image',
      });
    }
    // Server-side hashing: the stored digest covers the bytes that actually
    // landed in storage (Section 84 evidence integrity, rule #3).
    const { bytes, sha256 } = await this.r2.hashObject(dto.ec8a_file_key);
    if (bytes > MAX_EC8A_BYTES) {
      // Belt + braces: never store evidence above the cap.
      throw new PayloadTooLargeException({
        code: 'EC8A_TOO_LARGE',
        message: `Compressed Form EC8A must be ≤ ${MAX_EC8A_BYTES / 1024} KB`,
      });
    }

    const pu = await this.loadPu(dto.pu_code);
    const geofence = evaluateGeofence(
      dto.gps_lat !== undefined && dto.gps_lng !== undefined
        ? { lat: dto.gps_lat, lng: dto.gps_lng }
        : null,
      pu.lat !== null && pu.lng !== null ? { lat: pu.lat, lng: pu.lng } : null,
      GEOFENCE_WARNING_METERS,
    );

    // PRD FR-3.1 — flags are recorded, never used to drop evidence.
    const anomalies = evaluateAnomalies({
      accreditedVoters: dto.accredited_voters,
      validVotes: dto.valid_votes,
      rejectedVotes: dto.rejected_votes,
      registeredVoters: pu.registered_voters,
      geofenceDistanceM: geofence.distanceM,
      partyScores: dto.party_scores,
    });

    // Photoless SMS/USSD tally for this PU? The PWA sync is authoritative and
    // upgrades that SUBMITTED row (audit-logged — no silent overwrite).
    const upgrade = await this.pool.query<{ id: string }>(
      `SELECT id FROM agent_submissions
        WHERE pu_code = $1 AND verification_status = 'SUBMITTED'
          AND ec8a_file_key IS NULL
        ORDER BY server_timestamp DESC
        LIMIT 1`,
      [dto.pu_code],
    );
    const upgradeRow = upgrade.rows[0];

    let submissionId: string;
    let status: VerificationState;
    let storedFlags: string[];
    let action: string;

    if (upgradeRow) {
      const updated = await this.pool.query<{
        id: string;
        verification_status: VerificationState;
        anomaly_flags: string[];
      }>(
        `UPDATE agent_submissions SET
           client_event_id = $1,
           agent_user_id = $2,
           channel = 'PWA',
           accredited_voters = $3,
           valid_votes = $4,
           rejected_votes = $5,
           party_scores = $6::jsonb,
           ec8a_file_key = $7,
           ec8a_sha256 = $8,
           gps_lat = $9, gps_lng = $10,
           geofence_distance_m = $11,
           geofence_warning = $12,
           anomaly_flags = $13,
           client_timestamp = $14,
           updated_at = NOW()
         WHERE id = $15
         RETURNING id, verification_status, anomaly_flags::text[]`,
        [
          idempotencyKey,
          user.sub,
          dto.accredited_voters,
          dto.valid_votes,
          dto.rejected_votes,
          JSON.stringify(dto.party_scores),
          dto.ec8a_file_key,
          sha256,
          dto.gps_lat ?? null,
          dto.gps_lng ?? null,
          geofence.distanceM,
          geofence.warning,
          anomalies.flags,
          dto.client_timestamp ?? null,
          upgradeRow.id,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new UnprocessableEntityException('upgrade target missing');
      submissionId = row.id;
      status = row.verification_status;
      storedFlags = row.anomaly_flags;
      action = 'SUBMISSION_UPGRADED_FROM_SMS';
    } else {
      const inserted = await this.pool.query<{
        id: string;
        verification_status: VerificationState;
        anomaly_flags: string[];
      }>(
        `INSERT INTO agent_submissions
           (client_event_id, pu_code, ward_id, lga_id, agent_user_id, channel,
            accredited_voters, valid_votes, rejected_votes, party_scores,
            ec8a_file_key, ec8a_sha256, gps_lat, gps_lng,
            geofence_distance_m, geofence_warning, anomaly_flags,
            client_timestamp)
         VALUES ($1, $2, $3, $4, $5, 'PWA', $6, $7, $8, $9::jsonb,
                 $10, $11, $12, $13, $14, $15, $16, $17)
         ON CONFLICT (client_event_id) DO NOTHING
         RETURNING id, verification_status, anomaly_flags::text[]`,
        [
          idempotencyKey,
          dto.pu_code,
          pu.ward_id,
          pu.lga_id,
          user.sub,
          dto.accredited_voters,
          dto.valid_votes,
          dto.rejected_votes,
          JSON.stringify(dto.party_scores),
          dto.ec8a_file_key,
          sha256,
          dto.gps_lat ?? null,
          dto.gps_lng ?? null,
          geofence.distanceM,
          geofence.warning,
          anomalies.flags,
          dto.client_timestamp ?? null,
        ],
      );
      const row = inserted.rows[0];
      if (!row) {
        // Concurrent retry won the insert — replay its outcome.
        const existing = await this.pool.query<{
          id: string;
          verification_status: VerificationState;
          anomaly_flags: string[];
        }>(
          `SELECT id, verification_status, anomaly_flags::text[]
             FROM agent_submissions WHERE client_event_id = $1`,
          [idempotencyKey],
        );
        const replayRow = existing.rows[0];
        if (!replayRow) throw new UnprocessableEntityException('commit conflict');
        submissionId = replayRow.id;
        status = replayRow.verification_status;
        storedFlags = replayRow.anomaly_flags;
        action = 'SUBMISSION_REPLAYED';
      } else {
        submissionId = row.id;
        status = row.verification_status;
        storedFlags = row.anomaly_flags;
        action = 'SUBMISSION_CREATED';
      }
    }

    const response: ResultCommitResponse = {
      submission_id: submissionId,
      ec8a_sha256: sha256,
      anomaly_flags: storedFlags as ResultCommitResponse['anomaly_flags'],
      verification_status: status,
    };

    await this.audit.record({
      actorUserId: user.sub,
      actorRole: user.role,
      action,
      entityType: 'agent_submissions',
      entityId: submissionId,
      fileSha256: sha256,
      idempotencyKey,
      ipAddress: meta.ip,
      userAgent: meta.userAgent,
      clientTimestamp: dto.client_timestamp ?? null,
      afterState: {
        pu_code: dto.pu_code,
        accredited_voters: dto.accredited_voters,
        valid_votes: dto.valid_votes,
        rejected_votes: dto.rejected_votes,
        party_scores: dto.party_scores,
        anomaly_flags: storedFlags,
        object_bytes: bytes,
      },
    });
    // WF-01 (red-team): the basis row changed — queue a reconciliation
    // recompute (irev-worker beat drains `irev:recompute`).
    await this.redis
      .sadd(redisKeys.irevRecompute(), dto.pu_code)
      .catch(() => undefined);
    await this.idempotency.cache(idempotencyKey, 201, response);
    return response;
  }

  // -------------------------------------------------------------------------
  // helpers
  // -------------------------------------------------------------------------
  private assertOwnPu(user: AuthenticatedUser, puCode: string): void {
    if (user.pu_code !== puCode) {
      throw new ForbiddenException({
        code: 'PU_MISMATCH',
        message: 'Agent session is bound to a different polling unit',
      });
    }
  }

  private async assertWriteRate(ip: string): Promise<void> {
    const limit = env.rateLimitWritePerMin;
    if (limit <= 0) return; // WAF owns the write limit (G1 gate / edge config)
    const allowed = await this.idempotency.hit(
      `write:rl:ip:${ip}`,
      limit, // TRD §1.1 default: 60 req/min per IP on write routes
      60,
    );
    if (!allowed) {
      throw new UnprocessableEntityException({
        code: 'RATE_LIMITED',
        message: 'Write rate limit exceeded — retry in one minute',
      });
    }
  }

  private async loadPu(puCode: string): Promise<PuRow> {
    // Coordinates are extracted in SQL — node-postgres returns PostGIS
    // geometry as opaque WKB hex, not an {x,y} object.
    const { rows } = await this.pool.query<PuRow>(
      `SELECT pu_code, ward_id, lga_id, registered_voters,
              CASE WHEN location IS NULL THEN NULL ELSE ST_Y(location) END AS lat,
              CASE WHEN location IS NULL THEN NULL ELSE ST_X(location) END AS lng
         FROM polling_units WHERE pu_code = $1`,
      [puCode],
    );
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PU_NOT_FOUND',
        message: `Polling unit ${puCode} is not in the register`,
      });
    }
    return row;
  }

  // -------------------------------------------------------------------------
  // GET /api/v1/field/submissions/mine — own-PU submissions for the PWA
  // receipt loop (PWA P1-4: delivery receipt + clerk verification state).
  // Scoped to the caller's bound pu_code; agents only hold the
  // field:submit_result capability, so other roles cannot reach this at all.
  // -------------------------------------------------------------------------
  async mySubmissions(user: AuthenticatedUser): Promise<MySubmissionsResponse> {
    if (!user.pu_code) {
      throw new ForbiddenException({
        code: 'NO_PU_BINDING',
        message: 'Account is not bound to a polling unit',
      });
    }
    const rows = await this.pool.query<{
      id: string;
      client_event_id: string | null;
      pu_code: string;
      channel: 'PWA' | 'SMS' | 'USSD';
      accredited_voters: number;
      valid_votes: number;
      rejected_votes: number;
      party_scores: Record<string, number>;
      ec8a_sha256: string | null;
      geofence_distance_m: number | null;
      geofence_warning: boolean;
      anomaly_flags: MySubmissionsResponse['items'][number]['anomaly_flags'];
      verification_status: VerificationState;
      clerk_notes: string | null;
      verified_at: Date | null;
      client_timestamp: Date | null;
      server_timestamp: Date;
    }>(
      `SELECT id, client_event_id, pu_code, channel, accredited_voters,
              valid_votes, rejected_votes, party_scores, ec8a_sha256,
              geofence_distance_m, geofence_warning, anomaly_flags::text[] AS anomaly_flags,
              verification_status, clerk_notes, verified_at, client_timestamp,
              server_timestamp
         FROM agent_submissions
        WHERE pu_code = $1
        ORDER BY server_timestamp DESC
        LIMIT 20`,
      [user.pu_code],
    );
    const iso = (value: Date | null): string | null =>
      value === null ? null : new Date(value).toISOString();
    return {
      items: rows.rows.map((row) => ({
        submission_id: row.id,
        client_event_id: row.client_event_id,
        pu_code: row.pu_code,
        channel: row.channel,
        accredited_voters: row.accredited_voters,
        valid_votes: row.valid_votes,
        rejected_votes: row.rejected_votes,
        party_scores: row.party_scores,
        ec8a_sha256: row.ec8a_sha256,
        geofence_distance_m: row.geofence_distance_m,
        geofence_warning: row.geofence_warning,
        anomaly_flags: row.anomaly_flags,
        verification_status: row.verification_status,
        clerk_notes: row.clerk_notes,
        verified_at: iso(row.verified_at),
        client_timestamp: iso(row.client_timestamp),
        server_timestamp: iso(row.server_timestamp) as string,
      })),
      total: rows.rowCount ?? 0,
    };
  }

  // -------------------------------------------------------------------------
  // GET /field/status — server-derived milestones (PWA P2-13). Local
  // localStorage stays the source while offline; on connect the client
  // unions these rows in so a device rebind (wiped storage) still renders
  // the checklist — and supervisors see the same truth.
  // -------------------------------------------------------------------------
  async statusEvents(user: AuthenticatedUser): Promise<PuStatusEventsResponse> {
    if (!user.pu_code) {
      throw new ForbiddenException({
        code: 'NO_PU_BINDING',
        message: 'Account is not bound to a polling unit',
      });
    }
    const rows = await this.pool.query<{
      event_type: MilestoneEventType;
      client_timestamp: Date | null;
      server_timestamp: Date;
      turnout_estimate: number | null;
    }>(
      // One row per milestone — the earliest occurrence (the checklist
      // renders at most these five ticks; DISTINCT ON uses idx_pse_type).
      `SELECT DISTINCT ON (event_type)
              event_type, client_timestamp, server_timestamp, turnout_estimate
         FROM pu_status_events
        WHERE pu_code = $1
        ORDER BY event_type, server_timestamp ASC`,
      [user.pu_code],
    );
    const iso = (value: Date | null): string | null =>
      value === null ? null : new Date(value).toISOString();
    return {
      items: rows.rows.map((row) => ({
        event_type: row.event_type,
        client_timestamp: iso(row.client_timestamp),
        server_timestamp: new Date(row.server_timestamp).toISOString(),
        turnout_estimate: row.turnout_estimate,
      })),
      total: rows.rowCount ?? 0,
    };
  }
}
