import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { PG_POOL } from '../../db/pg.module';
import { REDIS_CLIENT } from '../../db/redis.module';
import { env } from '../../config/env';
import { IDEMPOTENCY_TTL_SEC, redisKeys } from '@daura/shared-types';

export interface AuditEntry {
  actorUserId?: string | null;
  actorRole?: string | null;
  actorLabel?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  fileSha256?: string | null;
  beforeState?: unknown;
  afterState?: unknown;
  requestId?: string | null;
  idempotencyKey?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  clientTimestamp?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Append-only audit writer (PRD FR-3.3 / Section 84). The database rejects
 * UPDATE/DELETE/TRUNCATE on audit_logs — this service only ever INSERTs.
 */
@Injectable()
export class AuditService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async record(entry: AuditEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO audit_logs
         (actor_user_id, actor_role, actor_label, action, entity_type, entity_id,
          file_sha256, before_state, after_state, request_id, idempotency_key,
          ip_address, user_agent, client_timestamp, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11,
               $12::inet, $13, $14, $15::jsonb)`,
      [
        entry.actorUserId ?? null,
        entry.actorRole ?? null,
        entry.actorLabel ?? null,
        entry.action,
        entry.entityType,
        entry.entityId ?? null,
        entry.fileSha256 ?? null,
        entry.beforeState === undefined ? null : JSON.stringify(entry.beforeState),
        entry.afterState === undefined ? null : JSON.stringify(entry.afterState),
        entry.requestId ?? null,
        entry.idempotencyKey ?? null,
        entry.ipAddress ?? null,
        entry.userAgent ?? null,
        entry.clientTimestamp ?? null,
        entry.metadata === undefined ? null : JSON.stringify(entry.metadata),
      ],
    );
  }
}

/**
 * Idempotency replay cache (TRD §5 `idem:<uuid>`, 24 h). First writer wins:
 * a retried 2G/3G request returns the original response without touching the
 * database again. The DB UNIQUE(client_event_id) remains the hard guarantee.
 */
@Injectable()
export class IdempotencyService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async getCached<T>(key: string): Promise<{ status: number; body: T } | null> {
    const raw = await this.redis.get(redisKeys.idempotency(key));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as { status: number; body: T };
    } catch {
      return null;
    }
  }

  async cache(
    key: string,
    status: number,
    body: unknown,
  ): Promise<void> {
    await this.redis.set(
      redisKeys.idempotency(key),
      JSON.stringify({ status, body }),
      'EX',
      IDEMPOTENCY_TTL_SEC,
    );
  }

  /** Simple fixed-window counter (auth/write rate limits, TRD §1.1). */
  async hit(windowKey: string, limit: number, windowSec: number): Promise<boolean> {
    const count = await this.redis.incr(windowKey);
    if (count === 1) {
      await this.redis.expire(windowKey, windowSec);
    }
    return count <= limit;
  }

  get configured(): boolean {
    return env.redisUrl.length > 0;
  }
}
