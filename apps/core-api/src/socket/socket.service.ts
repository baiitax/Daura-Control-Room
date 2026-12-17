import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Server, type Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import * as jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
import type { UserRole } from '@daura/shared-types';
import {
  IREV_EVENTS_CHANNEL,
  WS_EVENTS,
  WS_RELAY_CHANNEL,
  WS_ROOM_ROLES,
  WS_ROOMS,
} from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import { REDIS_CLIENT } from '../db/redis.module';
import { env } from '../config/env';
import { loadIncidentDto, incidentFanoutRooms } from '../incidents/incident-row';

interface SocketData {
  userId: string;
  role: UserRole;
}

/**
 * Situation Room WebSocket gateway (TRD §3.1) — command-api only.
 *
 * - JWT handshake; room membership is enforced server-side from the PRD §3
 *   RBAC matrix (WS_ROOM_ROLES) plus the caller's assigned ward/LGA.
 * - Redis adapter (TRD §3): broadcasts survive multi-instance cmd-api.
 * - Subscribes to `ws:events` (field-api relay: PWA/SMS/USSD incidents) and
 *   `irev_events` (Python worker: reconciliation + overwrite alerts).
 */
@Injectable()
export class SocketIoService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SocketIoService.name);
  private io: Server | null = null;
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private readonly extraSubs: Redis[] = [];

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  onApplicationBootstrap(): void {
    const httpServer = this.httpAdapterHost.httpAdapter.getHttpServer();
    this.pubClient = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
    this.subClient = new Redis(env.redisUrl, { maxRetriesPerRequest: null });

    this.io = new Server(httpServer, {
      serveClient: false,
      cors: { origin: env.corsOrigins, methods: ['GET', 'POST'] },
      adapter: createAdapter(this.pubClient, this.subClient),
    });

    this.io.use((socket, next) => {
      const token =
        (socket.handshake.auth as { token?: string } | undefined)?.token ??
        '';
      try {
        const payload = jwt.verify(token, env.jwtAccessSecret) as jwt.JwtPayload;
        const userId = String(payload['sub'] ?? '');
        const role = payload['role'] as UserRole | undefined;
        if (!userId || !role) throw new Error('missing claims');
        socket.data.userId = userId;
        socket.data.role = role;
        next();
      } catch {
        next(new Error('UNAUTHORIZED'));
      }
    });

    this.io.on('connection', (socket) => {
      void this.joinRooms(socket);
    });

    // Cross-process relay from field-api (SOS on any channel).
    const relaySub = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
    this.extraSubs.push(relaySub);
    void relaySub.subscribe(WS_RELAY_CHANNEL);
    relaySub.on('message', (channel, message) => {
      if (channel === WS_RELAY_CHANNEL) void this.onRelayMessage(message);
    });

    // Python IReV worker events (TRD §3.3 isolation rule).
    const irevSub = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
    this.extraSubs.push(irevSub);
    void irevSub.subscribe(IREV_EVENTS_CHANNEL);
    irevSub.on('message', (channel, message) => {
      if (channel === IREV_EVENTS_CHANNEL) void this.onIrevMessage(message);
    });

    this.logger.log('Socket.io attached (JWT handshake + redis adapter)');
  }

  async onModuleDestroy(): Promise<void> {
    await this.io?.close();
    const clients = [this.pubClient, this.subClient, ...this.extraSubs];
    await Promise.all(clients.map((c) => c?.quit() ?? Promise.resolve()));
  }

  // -------------------------------------------------------------------------
  // Room membership (server-enforced — never trusted from the client)
  // -------------------------------------------------------------------------

  private async joinRooms(socket: Socket): Promise<void> {
    const role = socket.data.role as UserRole;
    const userId = socket.data.userId as string;

    for (const [room, roles] of Object.entries(WS_ROOM_ROLES)) {
      if (roles.includes(role)) void socket.join(room);
    }

    // Scoped live rooms: own LGA / own ward (ADMIN joins none — it already
    // has the zone + desk rooms).
    if (role === 'LGA_CMD' || role === 'WARD_SUP') {
      try {
        const { rows } = await this.pool.query<{
          lga_code: string | null;
          ward_code: string | null;
        }>(
          `SELECT l.code AS lga_code, w.code AS ward_code
             FROM users u
             LEFT JOIN lgas l ON l.id = u.assigned_lga_id
             LEFT JOIN wards w ON w.id = u.assigned_ward_id
            WHERE u.id = $1`,
          [userId],
        );
        const row = rows[0];
        if (role === 'LGA_CMD' && row?.lga_code) {
          void socket.join(`lga:${row.lga_code.replace('/', '-')}`);
        }
        if (role === 'WARD_SUP' && row?.ward_code) {
          void socket.join(`ward:${row.ward_code.replace(/\//g, '-')}`);
        }
      } catch (error) {
        this.logger.warn(`room resolve failed: ${(error as Error).message}`);
      }
    }
    this.logger.debug(`socket ${socket.id} role=${role} joined`);
  }

  // -------------------------------------------------------------------------
  // Emitters used by clerk / incidents / legal services (same process)
  // -------------------------------------------------------------------------

  private emit(room: string, event: string, payload: unknown): void {
    if (!this.io) return;
    this.io.to(room).emit(event, payload);
  }

  emitPvtUpdated(payload: Record<string, unknown>): void {
    this.emit(WS_ROOMS.ZONE, WS_EVENTS.PVT_UPDATED, payload);
    const lgaRoom = payload['lga_room'];
    if (typeof lgaRoom === 'string' && lgaRoom.length > 0) {
      this.emit(lgaRoom, WS_EVENTS.PVT_UPDATED, payload);
    }
  }

  emitIncidentCreated(payload: Record<string, unknown>): void {
    for (const room of incidentFanoutRooms(payload)) {
      this.emit(room, WS_EVENTS.INCIDENT_CREATED, payload);
    }
  }

  emitIncidentUpdated(payload: Record<string, unknown>): void {
    for (const room of incidentFanoutRooms(payload)) {
      this.emit(room, WS_EVENTS.INCIDENT_UPDATED, payload);
    }
  }

  emitIrevDiscrepancy(payload: Record<string, unknown>): void {
    this.emit(WS_ROOMS.ZONE, WS_EVENTS.IREV_DISCREPANCY, payload);
  }

  emitIrevResolved(payload: Record<string, unknown>): void {
    this.emit(WS_ROOMS.ZONE, WS_EVENTS.IREV_RESOLVED, payload);
    this.emit(WS_ROOMS.DESK_LEGAL, WS_EVENTS.IREV_RESOLVED, payload);
  }

  emitExportReady(payload: Record<string, unknown>): void {
    this.emit(WS_ROOMS.DESK_LEGAL, WS_EVENTS.EXPORT_READY, payload);
  }

  // -------------------------------------------------------------------------
  // Pub/Sub consumers
  // -------------------------------------------------------------------------

  private async onRelayMessage(message: string): Promise<void> {
    try {
      const parsed = JSON.parse(message) as {
        event?: string;
        data?: { client_event_id?: string };
      };
      if (
        parsed.event !== WS_EVENTS.INCIDENT_CREATED ||
        !parsed.data?.client_event_id
      ) {
        return;
      }
      const dto = await loadIncidentDto(
        this.pool,
        parsed.data.client_event_id,
        'client_event_id',
      );
      if (dto) this.emitIncidentCreated(dto as unknown as Record<string, unknown>);
    } catch (error) {
      this.logger.warn(`relay consume failed: ${(error as Error).message}`);
    }
  }

  private async onIrevMessage(message: string): Promise<void> {
    try {
      const event = JSON.parse(message) as { type?: string; pu_code?: string };
      // Recompute window: cached PVT must not outlive the new reconciliation.
      await this.redis.del('pvt:zone:summary');
      this.emit(WS_ROOMS.ZONE, WS_EVENTS.PVT_UPDATED, {
        reason: 'irev_reconciliation',
        pu_code: event.pu_code ?? null,
      });
      if (event.type === WS_EVENTS.IREV_DISCREPANCY) {
        this.emitIrevDiscrepancy(event as Record<string, unknown>);
      }
    } catch (error) {
      this.logger.warn(`irev event failed: ${(error as Error).message}`);
    }
  }
}
