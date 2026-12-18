import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import type { Pool } from 'pg';
import type {
  IncidentDto,
  IncidentQuery,
  IncidentUpdateRequest,
  UserRole,
} from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import type { RequestMeta } from '../common/request-meta';
import { AuditService } from '../common/audit/audit.module';
import { SocketIoService } from '../socket/socket.service';
import { R2Service } from '../storage/r2.service';
import { loadIncidentDto } from './incident-row';
import type { AuthenticatedUser } from '../common/guards/tokens';

const TRANSITIONS: Record<string, readonly string[]> = {
  OPEN: ['DISPATCHED', 'RESOLVED'],
  DISPATCHED: ['RESOLVED'],
  RESOLVED: [],
};

interface ScopeRow {
  ward_id: number | null;
  lga_id: number | null;
}

/**
 * Incident Command & Dispatch Board (PRD FR-5.3). Reads are scoped by the
 * caller's data scope (WARD_SUP → own ward, LGA_CMD → own LGA,
 * INCIDENT_OPS/ADMIN → zone); lifecycle moves are OPEN → DISPATCHED →
 * RESOLVED only, each written to `incident_updates` + `audit_logs` and
 * pushed over Socket.io.
 */
@Injectable()
export class IncidentsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly audit: AuditService,
    private readonly sockets: SocketIoService,
    private readonly r2: R2Service,
  ) {}

  private async scopeOf(
    user: AuthenticatedUser,
  ): Promise<{ wardId: number | null; lgaId: number | null }> {
    if (user.role === 'WARD_SUP' || user.role === 'LGA_CMD') {
      const { rows } = await this.pool.query<ScopeRow>(
        `SELECT assigned_ward_id AS ward_id, assigned_lga_id AS lga_id
           FROM users WHERE id = $1`,
        [user.sub],
      );
      const row = rows[0];
      if (
        !row ||
        (user.role === 'WARD_SUP' && row.ward_id === null) ||
        (user.role === 'LGA_CMD' && row.lga_id === null)
      ) {
        throw new ForbiddenException({
          code: 'NO_SCOPE_ASSIGNED',
          message: 'Account has no assigned ward/LGA',
        });
      }
      return {
        wardId: user.role === 'WARD_SUP' ? row.ward_id : null,
        lgaId: user.role === 'LGA_CMD' ? row.lga_id : null,
      };
    }
    return { wardId: null, lgaId: null }; // INCIDENT_OPS / ADMIN → zone
  }

  async list(
    query: IncidentQuery,
    user: AuthenticatedUser,
  ): Promise<{ items: IncidentDto[]; total: number }> {
    const scope = await this.scopeOf(user);
    const wardId = scope.wardId ?? query.ward_id ?? null;
    const lgaId = scope.lgaId ?? query.lga_id ?? null;

    const { rows } = await this.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total
         FROM incidents i
        WHERE ($1::int IS NULL OR i.ward_id = $1)
          AND ($2::int IS NULL OR i.lga_id = $2)
          AND ($3::incident_status IS NULL OR i.status = $3)
          AND ($4::incident_severity IS NULL OR i.severity = $4)`,
      [wardId, lgaId, query.status ?? null, query.severity ?? null],
    );

    const list = await this.pool.query<{ id: string }>(
      `SELECT i.id
         FROM incidents i
        WHERE ($1::int IS NULL OR i.ward_id = $1)
          AND ($2::int IS NULL OR i.lga_id = $2)
          AND ($3::incident_status IS NULL OR i.status = $3)
          AND ($4::incident_severity IS NULL OR i.severity = $4)
        ORDER BY CASE i.status
                   WHEN 'OPEN' THEN 0 WHEN 'DISPATCHED' THEN 1 ELSE 2 END,
                 CASE i.severity
                   WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1
                   WHEN 'MEDIUM' THEN 2 ELSE 3 END,
                 i.opened_at DESC
        LIMIT $5 OFFSET $6`,
      [
        wardId,
        lgaId,
        query.status ?? null,
        query.severity ?? null,
        query.limit,
        query.offset,
      ],
    );

    const items: IncidentDto[] = [];
    for (const row of list.rows) {
      const dto = await loadIncidentDto(
        this.pool,
        row.id,
        'id',
        (key) => this.r2.presignGet(key),
      );
      if (dto) items.push(dto);
    }
    return { items, total: Number(rows[0]?.total ?? 0) };
  }

  async update(
    incidentId: string,
    dto: IncidentUpdateRequest,
    user: AuthenticatedUser,
    meta: RequestMeta,
  ): Promise<IncidentDto> {
    if (user.role === 'WARD_SUP') {
      // Ward supervisors may observe but never dispatch (PRD §3 matrix).
      throw new ForbiddenException({
        code: 'CAPABILITY_DENIED',
        message: 'RBAC denied: role WARD_SUP lacks incident:update_lifecycle',
      });
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{
        id: string;
        status: IncidentStatus;
        lga_id: number | null;
        ward_id: number | null;
      }>(
        `SELECT id, status::text AS status, lga_id, ward_id
           FROM incidents WHERE id = $1 FOR UPDATE`,
        [incidentId],
      );
      const incident = rows[0];
      if (!incident) {
        throw new NotFoundException({
          code: 'INCIDENT_NOT_FOUND',
          message: 'Incident not found',
        });
      }

      // Scope: LGA_CMD may only touch incidents inside its own LGA.
      if (user.role === 'LGA_CMD') {
        const { rows: scopeRows } = await this.pool.query<{
          lga_id: number | null;
        }>('SELECT assigned_lga_id AS lga_id FROM users WHERE id = $1', [
          user.sub,
        ]);
        if (scopeRows[0]?.lga_id !== incident.lga_id) {
          throw new ForbiddenException({
            code: 'SCOPE_DENIED',
            message: 'Incident belongs to another LGA',
          });
        }
      }

      const allowed = TRANSITIONS[incident.status] ?? [];
      if (!allowed.includes(dto.status)) {
        throw new ConflictException({
          code: 'INVALID_TRANSITION',
          message: `Cannot move ${incident.status} → ${dto.status}`,
        });
      }

      let assignedTo: string | null = null;
      if (dto.status === 'DISPATCHED' && incident.lga_id !== null) {
        const { rows: cmdRows } = await this.pool.query<{ id: string }>(
          `SELECT id FROM users
            WHERE role = 'LGA_CMD' AND assigned_lga_id = $1 AND is_active
            ORDER BY created_at ASC LIMIT 1`,
          [incident.lga_id],
        );
        assignedTo = cmdRows[0]?.id ?? null;
      }

      const { rows: updatedRows } = await client.query(
        `UPDATE incidents
            SET status = $2::incident_status,
                dispatched_at = CASE WHEN $2 = 'DISPATCHED' THEN NOW()
                                     ELSE dispatched_at END,
                resolved_at   = CASE WHEN $2 = 'RESOLVED' THEN NOW()
                                     ELSE resolved_at END,
                assigned_to   = COALESCE($3, assigned_to),
                updated_at    = NOW()
          WHERE id = $1
          RETURNING id`,
        [incidentId, dto.status, assignedTo],
      );
      if (!updatedRows[0]) throw new NotFoundException('incident vanished');

      await client.query(
        `INSERT INTO incident_updates
           (incident_id, from_status, to_status, note, actor_user_id)
         VALUES ($1, $2::incident_status, $3::incident_status, $4, $5)`,
        [incidentId, incident.status, dto.status, dto.note ?? null, user.sub],
      );
      await client.query('COMMIT');

      await this.audit.record({
        actorUserId: user.sub,
        actorRole: user.role,
        action:
          dto.status === 'DISPATCHED'
            ? 'INCIDENT_DISPATCHED'
            : 'INCIDENT_RESOLVED',
        entityType: 'incidents',
        entityId: incidentId,
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
        beforeState: { status: incident.status },
        afterState: { status: dto.status, note: dto.note ?? null },
        metadata: assignedTo ? { assigned_to: assignedTo } : undefined,
      });

      const full = await loadIncidentDto(
        this.pool,
        incidentId,
        'id',
        (key) => this.r2.presignGet(key),
      );
      if (!full) throw new NotFoundException('incident vanished');
      this.sockets.emitIncidentUpdated(
        full as unknown as Record<string, unknown>,
      );
      return full;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

type IncidentStatus = 'OPEN' | 'DISPATCHED' | 'RESOLVED';
