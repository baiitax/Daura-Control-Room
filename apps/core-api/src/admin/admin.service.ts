import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import type { IrevActivateRequest } from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import { REDIS_CLIENT } from '../db/redis.module';
import { AuditService } from '../common/audit/audit.module';
import { redisKeys } from '@daura/shared-types';
import type { AuthenticatedUser } from '../common/guards/tokens';

/**
 * Admin: IReV election activation (TRD §3.3 / PRD FR-4.1). The live 2027
 * Katsina North Senatorial IReV election id is posted on Election Day
 * morning; it is persisted durably in PostgreSQL and mirrored to the Redis
 * key the Celery beat scheduler reads. Flipping it off wakes no polling
 * (FEATURE_IREV_POLLING must also be enabled in the worker deployment).
 */
@Injectable()
export class AdminService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly audit: AuditService,
  ) {}

  async activateIrev(dto: IrevActivateRequest, user: AuthenticatedUser): Promise<{
    status: 'ok';
    irev_election_id: string;
    activated_at: string;
  }> {
    const { rows } = await this.pool.query<{ activated_at: Date }>(
      `INSERT INTO irev_election_config (id, election_id, is_active, activated_by)
       VALUES (1, $1, TRUE, $2)
       ON CONFLICT (id) DO UPDATE
         SET election_id = EXCLUDED.election_id,
             is_active = TRUE,
             activated_by = EXCLUDED.activated_by,
             activated_at = NOW()
       RETURNING activated_at`,
      [dto.irev_election_id, user.sub],
    );
    const activatedAt = rows[0]?.activated_at ?? new Date();

    await this.redis.set(
      redisKeys.configIrevElectionId(),
      dto.irev_election_id,
    );

    await this.audit.record({
      actorUserId: user.sub,
      actorRole: user.role,
      action: 'IREV_ELECTION_ACTIVATED',
      entityType: 'irev_election_config',
      entityId: '1',
      afterState: { irev_election_id: dto.irev_election_id },
    });

    return {
      status: 'ok',
      irev_election_id: dto.irev_election_id,
      activated_at: activatedAt.toISOString(),
    };
  }
}
