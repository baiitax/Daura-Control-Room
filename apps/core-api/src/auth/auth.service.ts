import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import * as jwt from 'jsonwebtoken';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { verify as argonVerify } from '@node-rs/argon2';
import type {
  AgentLoginRequest,
  DeskLoginRequest,
  DeskLoginResponseData,
} from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import { REDIS_CLIENT } from '../db/redis.module';
import { AuditService } from '../common/audit/audit.module';
import { IdempotencyService } from '../common/audit/audit.module';
import { env } from '../config/env';

interface AgentRow {
  id: string;
  full_name: string;
  role: string;
  pin_hash: string;
  device_fingerprint: string | null;
  is_active: boolean;
  sms_secret: string | null;
}

interface AssignedPuRow {
  pu_code: string;
  pu_name: string;
  registered_voters: number;
  ward_name: string;
  lga_name: string;
}

export interface LoginResult {
  access_token: string;
  refresh_token: string;
  agent: {
    id: string;
    full_name: string;
    role: string;
    assigned_pu: AssignedPuRow;
    /** SEC-05 per-agent HMAC secret for RES SMS msgAuth (never leaves the PWA). */
    sms_secret: string | null;
  };
}

export type DeskLoginResult = DeskLoginResponseData;

const REFRESH_PREFIX = 'auth:refresh:';
const LOGIN_RATE_KEY = 'auth:rl:ip:';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Agent authentication & device binding (PRD FR-1.1 / TRD §2.1).
 * - phone_e164 + 6-digit PIN (Argon2id verify, constant-time)
 * - device_fingerprint must match the bound device (Super Admin reset to move)
 * - 15-minute JWT access + 7-day rotating refresh token stored server-side
 *   (revocable: deleting the Redis key invalidates the session)
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async login(dto: AgentLoginRequest, ip: string): Promise<LoginResult> {
    // TRD §1.1: 10 req/min per IP on auth routes (WAF mirrored in-app).
    const allowed = await this.idempotency.hit(
      `${LOGIN_RATE_KEY}${ip}`,
      env.rateLimitAuthPerMin,
      60,
    );
    if (!allowed) {
      throw new UnprocessableEntityException({
        code: 'RATE_LIMITED',
        message: 'Too many authentication attempts — retry in one minute',
      });
    }

    const { rows } = await this.pool.query<AgentRow>(
      `SELECT id, full_name, role, pin_hash, device_fingerprint, is_active, sms_secret
         FROM users WHERE phone_e164 = $1`,
      [dto.phone_e164],
    );
    const user = rows[0];

    // Same error for unknown phone / bad PIN / inactive — no enumeration.
    const invalid = new UnauthorizedException({
      code: 'INVALID_CREDENTIALS',
      message: 'Phone number or PIN is incorrect',
    });
    if (!user || !user.is_active) {
      await this.audit.record({
        action: 'LOGIN_FAILED',
        entityType: 'users',
        entityId: dto.phone_e164,
        actorLabel: 'ANONYMOUS',
        ipAddress: ip,
        metadata: { reason: user ? 'inactive' : 'unknown_phone' },
      });
      throw invalid;
    }

    let pinOk = false;
    try {
      pinOk = await argonVerify(user.pin_hash, dto.pin);
    } catch {
      pinOk = false;
    }
    if (!pinOk) {
      await this.audit.record({
        action: 'LOGIN_FAILED',
        entityType: 'users',
        entityId: user.id,
        actorUserId: user.id,
        actorRole: user.role,
        ipAddress: ip,
        metadata: { reason: 'bad_pin' },
      });
      throw invalid;
    }

    // FR-1.1: the session binds to the registered device; changing devices
    // requires a Super Admin reset (clearing users.device_fingerprint).
    if (
      user.device_fingerprint !== null &&
      !constantTimeEquals(user.device_fingerprint, dto.device_fingerprint)
    ) {
      await this.audit.record({
        action: 'DEVICE_MISMATCH',
        entityType: 'users',
        entityId: user.id,
        actorUserId: user.id,
        actorRole: user.role,
        ipAddress: ip,
        metadata: { provided_fingerprint: dto.device_fingerprint },
      });
      throw new ForbiddenException({
        code: 'DEVICE_MISMATCH',
        message: 'Device not recognised — contact your Super Admin for a reset',
      });
    }

    if (user.role !== 'PU_AGENT') {
      // agent-login is PU_AGENT-only for now; command-desk roles authenticate
      // through the Situation Room login (sprint 3).
      throw new ForbiddenException({
        code: 'ROLE_NOT_SUPPORTED',
        message: 'This login endpoint is reserved for Polling Unit Agents',
      });
    }

    const pu = await this.loadAssignedPu(user.id);
    if (!pu) {
      throw new ForbiddenException({
        code: 'NO_PU_ASSIGNED',
        message: 'Agent has no assigned polling unit',
      });
    }

    const accessToken = jwt.sign(
      {
        sub: user.id,
        role: user.role,
        pu_code: pu.pu_code,
        device_fingerprint: user.device_fingerprint,
      },
      env.jwtAccessSecret,
      { expiresIn: env.jwtAccessTtlSec },
    );

    const refreshToken = randomBytes(32).toString('hex');
    await this.redis.set(
      `${REFRESH_PREFIX}${sha256Hex(refreshToken)}`,
      JSON.stringify({ sub: user.id, fp: user.device_fingerprint }),
      'EX',
      env.jwtRefreshTtlSec,
    );

    await this.pool.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [
      user.id,
    ]);
    await this.audit.record({
      action: 'LOGIN_SUCCESS',
      entityType: 'users',
      entityId: user.id,
      actorUserId: user.id,
      actorRole: user.role,
      ipAddress: ip,
      metadata: { pu_code: pu.pu_code },
    });

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      agent: {
        id: user.id,
        full_name: user.full_name,
        role: user.role,
        assigned_pu: pu,
        sms_secret: user.sms_secret,
      },
    };
  }

  /**
   * Command-desk login (TRD §2.1, P3): phone + PIN for every non-agent role
   * (CLERK, INCIDENT_OPS, LEGAL, EXEC, LGA_CMD, WARD_SUP, ADMIN). Desk
   * machines are not field devices — no device_fingerprint binding, and the
   * PU_AGENT role is refused here (agents must use agent-login so the device
   * binding can never be bypassed).
   */
  async deskLogin(
    dto: DeskLoginRequest,
    ip: string,
  ): Promise<DeskLoginResult> {
    const allowed = await this.idempotency.hit(
      `${LOGIN_RATE_KEY}${ip}`,
      env.rateLimitAuthPerMin,
      60,
    );
    if (!allowed) {
      throw new UnprocessableEntityException({
        code: 'RATE_LIMITED',
        message: 'Too many authentication attempts — retry in one minute',
      });
    }

    const { rows } = await this.pool.query<AgentRow>(
      `SELECT id, full_name, role, pin_hash, device_fingerprint, is_active
         FROM users WHERE phone_e164 = $1`,
      [dto.phone_e164],
    );
    const user = rows[0];

    const invalid = new UnauthorizedException({
      code: 'INVALID_CREDENTIALS',
      message: 'Phone number or PIN is incorrect',
    });
    if (!user || !user.is_active || user.role === 'PU_AGENT') {
      await this.audit.record({
        action: 'LOGIN_FAILED',
        entityType: 'users',
        entityId: user ? user.id : dto.phone_e164,
        actorUserId: user ? user.id : null,
        actorRole: user ? user.role : null,
        actorLabel: user ? null : 'ANONYMOUS',
        ipAddress: ip,
        metadata: {
          reason: !user
            ? 'unknown_phone'
            : !user.is_active
              ? 'inactive'
              : 'agent_on_desk_login',
        },
      });
      if (user?.role === 'PU_AGENT') {
        throw new ForbiddenException({
          code: 'ROLE_NOT_SUPPORTED',
          message: 'Agents must sign in through the Field PWA login',
        });
      }
      throw invalid;
    }

    let pinOk = false;
    try {
      pinOk = await argonVerify(user.pin_hash, dto.pin);
    } catch {
      pinOk = false;
    }
    if (!pinOk) {
      await this.audit.record({
        action: 'LOGIN_FAILED',
        entityType: 'users',
        entityId: user.id,
        actorUserId: user.id,
        actorRole: user.role,
        ipAddress: ip,
        metadata: { reason: 'bad_pin' },
      });
      throw invalid;
    }

    const accessToken = jwt.sign(
      { sub: user.id, role: user.role, pu_code: null, device_fingerprint: null },
      env.jwtAccessSecret,
      { expiresIn: env.jwtAccessTtlSec },
    );
    const refreshToken = randomBytes(32).toString('hex');
    await this.redis.set(
      `${REFRESH_PREFIX}${sha256Hex(refreshToken)}`,
      JSON.stringify({ sub: user.id, fp: null }),
      'EX',
      env.jwtRefreshTtlSec,
    );
    await this.pool.query(
      'UPDATE users SET last_login_at = NOW() WHERE id = $1',
      [user.id],
    );
    await this.audit.record({
      action: 'LOGIN_SUCCESS',
      entityType: 'users',
      entityId: user.id,
      actorUserId: user.id,
      actorRole: user.role,
      ipAddress: ip,
      metadata: { desk: true },
    });

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      user: {
        id: user.id,
        full_name: user.full_name,
        role: user.role as DeskLoginResult['user']['role'],
      },
    };
  }

  /**
   * Rotating refresh (TRD §1.1: 7-day offline TTL for the Field PWA).
   * The presented token is consumed before a new pair is issued, so a stolen
   * refresh token can only be used once and reuse of an old token fails.
   * Handles both agent sessions (PU-bound) and command-desk sessions.
   */
  async refresh(
    refreshToken: string,
    ip: string,
  ): Promise<LoginResult | DeskLoginResult> {
    const key = `${REFRESH_PREFIX}${sha256Hex(refreshToken)}`;
    const raw = await this.redis.get(key);
    if (!raw) {
      throw new UnauthorizedException({
        code: 'INVALID_REFRESH_TOKEN',
        message: 'Refresh token is invalid or expired',
      });
    }
    await this.redis.del(key); // rotate: single-use

    const session = JSON.parse(raw) as { sub: string; fp: string | null };
    const { rows } = await this.pool.query<AgentRow>(
      `SELECT id, full_name, role, pin_hash, device_fingerprint, is_active, sms_secret
         FROM users WHERE id = $1`,
      [session.sub],
    );
    const user = rows[0];
    if (!user || !user.is_active) {
      throw new UnauthorizedException({
        code: 'INVALID_REFRESH_TOKEN',
        message: 'Refresh token is invalid or expired',
      });
    }
    const isAgent = user.role === 'PU_AGENT';
    const pu = isAgent ? await this.loadAssignedPu(user.id) : null;
    if (isAgent && !pu) {
      throw new ForbiddenException({
        code: 'NO_PU_ASSIGNED',
        message: 'Agent has no assigned polling unit',
      });
    }

    const accessToken = jwt.sign(
      {
        sub: user.id,
        role: user.role,
        pu_code: pu?.pu_code ?? null,
        device_fingerprint: isAgent ? user.device_fingerprint : null,
      },
      env.jwtAccessSecret,
      { expiresIn: env.jwtAccessTtlSec },
    );
    const newRefresh = randomBytes(32).toString('hex');
    await this.redis.set(
      `${REFRESH_PREFIX}${sha256Hex(newRefresh)}`,
      JSON.stringify({
        sub: user.id,
        fp: isAgent ? user.device_fingerprint : null,
      }),
      'EX',
      env.jwtRefreshTtlSec,
    );

    await this.audit.record({
      action: 'TOKEN_REFRESHED',
      entityType: 'users',
      entityId: user.id,
      actorUserId: user.id,
      actorRole: user.role,
      ipAddress: ip,
    });

    if (!isAgent || !pu) {
      return {
        access_token: accessToken,
        refresh_token: newRefresh,
        user: {
          id: user.id,
          full_name: user.full_name,
          role: user.role as DeskLoginResult['user']['role'],
        },
      };
    }

    return {
      access_token: accessToken,
      refresh_token: newRefresh,
      agent: {
        id: user.id,
        full_name: user.full_name,
        role: user.role,
        assigned_pu: pu,
        sms_secret: user.sms_secret,
      },
    };
  }

  private async loadAssignedPu(userId: string): Promise<AssignedPuRow | null> {
    const { rows } = await this.pool.query<AssignedPuRow>(
      `SELECT p.pu_code,
              p.name             AS pu_name,
              p.registered_voters,
              w.name             AS ward_name,
              l.name             AS lga_name
         FROM users u
         JOIN polling_units p ON p.pu_code = u.assigned_pu_code
         JOIN wards w         ON w.id = p.ward_id
         JOIN lgas l          ON l.id = p.lga_id
        WHERE u.id = $1`,
      [userId],
    );
    return rows[0] ?? null;
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
