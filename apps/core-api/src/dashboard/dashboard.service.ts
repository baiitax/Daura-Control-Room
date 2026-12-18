import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import type {
  DashboardAnalytics,
  DashboardKpis,
  DashboardSummary,
  DashboardSystem,
  LgaMapState,
  ZonePartyTally,
} from '@daura/shared-types';
import { redisKeys } from '@daura/shared-types';
import type { AuthenticatedUser } from '../common/guards/tokens';
import { PG_POOL } from '../db/pg.module';
import { REDIS_CLIENT } from '../db/redis.module';
import { R2Service } from '../storage/r2.service';

const SUMMARY_TTL_SEC = 10; // TRD §5: pvt:zone:summary JSON / 10 s

interface LgaAggregateRow {
  lga_id: number;
  lga_code: string;
  lga_name: string;
  pus_total: string;
  pus_reporting: string;
  irev_pus: string;
  pvt_verified: string;
  irev_votes: string;
  critical: string;
  open_incidents: string;
}

/**
 * Situation Room dashboard summary (TRD §2.4): pre-aggregated Zone + 12-LGA
 * map states, PVT vs IReV totals and incident counts, served from Redis in
 * < 20 ms. Recomputed on cache miss and invalidated by clerk verifications
 * and IReV reconciliation events. LGA_CMD receives a slice scoped to its own
 * LGA — it never observes zone-wide figures beyond its assignment.
 */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly r2: R2Service,
  ) {}

  async summary(
    user: AuthenticatedUser,
    lgaCodeFromQuery: string | undefined,
  ): Promise<DashboardSummary> {
    if (user.role === 'LGA_CMD') {
      const own = await this.ownLga(lgaCodeFromQuery, user.sub);
      const cacheKey = `${redisKeys.lgaTally(own.code)}:summary`;
      const cached = await this.redis.get(cacheKey);
      if (cached) return JSON.parse(cached) as DashboardSummary;
      const scoped = await this.compute(own.id);
      await this.redis.set(cacheKey, JSON.stringify(scoped), 'EX', SUMMARY_TTL_SEC);
      return scoped;
    }

    const cached = await this.redis.get(redisKeys.pvtZoneSummary());
    if (cached) return JSON.parse(cached) as DashboardSummary;
    const zone = await this.compute(null);
    await this.redis.set(
      redisKeys.pvtZoneSummary(),
      JSON.stringify(zone),
      'EX',
      SUMMARY_TTL_SEC,
    );
    return zone;
  }

  /**
   * SEC-01 (red-team): the requested `lga_code` MUST match the *caller's*
   * own assignment — never any commander's. `callerId` is the JWT `sub`.
   */
  private async ownLga(
    requested: string | undefined,
    callerId: string,
  ): Promise<{ id: number; code: string }> {
    const { rows } = await this.pool.query<{ id: number; code: string }>(
      `SELECT l.id, l.code FROM lgas l
         JOIN users u ON u.assigned_lga_id = l.id
        WHERE u.id = $1
          AND u.role = 'LGA_CMD'
          AND u.assigned_lga_id IS NOT NULL
          AND ($2::text IS NULL OR l.code = $2)`,
      [callerId, requested ?? null],
    );
    if (!rows[0]) {
      throw new ForbiddenException({
        code: 'SCOPE_DENIED',
        message: 'lga_code is outside your assigned LGA',
      });
    }
    return rows[0];
  }

  private async compute(lgaId: number | null): Promise<DashboardSummary> {
    const scope = lgaId;

    const { rows: totals } = await this.pool.query<{
      pus_total: string;
      pus_reporting: string;
      agents_active: string;
      ec8a_verified: string;
      irev_synced: string;
      active_incidents: string;
      pvt_total: string;
      irev_total: string;
    }>(
      `SELECT
         (SELECT count(*) FROM polling_units
           WHERE ($1::int IS NULL OR lga_id = $1))::text AS pus_total,
         (SELECT count(DISTINCT s.pu_code) FROM agent_submissions s
           WHERE ($1::int IS NULL OR s.lga_id = $1))::text AS pus_reporting,
         (SELECT count(DISTINCT e.user_id) FROM pu_status_events e
           JOIN polling_units p ON p.pu_code = e.pu_code
          WHERE e.event_type = 'CHECK_IN'
            AND e.server_timestamp >= date_trunc('day', NOW())
            AND ($1::int IS NULL OR p.lga_id = $1))::text AS agents_active,
         (SELECT count(*) FROM agent_submissions
           WHERE verification_status = 'VERIFIED'
             AND ($1::int IS NULL OR lga_id = $1))::text AS ec8a_verified,
         (SELECT count(DISTINCT pu_code) FROM irev_snapshots
           WHERE ($1::int IS NULL OR lga_id = $1))::text AS irev_synced,
         (SELECT count(*) FROM incidents
           WHERE status <> 'RESOLVED'
             AND ($1::int IS NULL OR lga_id = $1))::text AS active_incidents,
         COALESCE((SELECT sum(valid_votes) FROM agent_submissions
            WHERE verification_status = 'VERIFIED'
              AND ($1::int IS NULL OR lga_id = $1)), 0)::text AS pvt_total,
         COALESCE((SELECT sum(v::bigint) FROM (
            SELECT DISTINCT ON (pu_code) pu_code, ocr_party_scores
              FROM irev_snapshots
             WHERE ($1::int IS NULL OR lga_id = $1)
             ORDER BY pu_code, discovered_at DESC
          ) latest, jsonb_each_text(latest.ocr_party_scores) e(k, v)
          WHERE v ~ '^[0-9]+$'), 0)::text AS irev_total`,
      [scope],
    );
    const t = totals[0];

    const { rows: partyRows } = await this.pool.query<{
      party: string;
      votes: string;
    }>(
      `SELECT e.key AS party, sum(e.value::bigint)::text AS votes
         FROM agent_submissions s,
              jsonb_each_text(s.party_scores) e(key, value)
        WHERE s.verification_status = 'VERIFIED'
          AND ($1::int IS NULL OR s.lga_id = $1)
        GROUP BY e.key
        ORDER BY sum(e.value::bigint) DESC`,
      [scope],
    );
    const partyTally: ZonePartyTally[] = partyRows.map((row) => ({
      party: row.party,
      votes: Number(row.votes),
    }));
    const leadMargin =
      partyTally.length >= 2
        ? (partyTally[0]?.votes ?? 0) - (partyTally[1]?.votes ?? 0)
        : (partyTally[0]?.votes ?? 0);

    const { rows: incidentRows } = await this.pool.query<{
      open: string;
      dispatched: string;
      resolved: string;
      critical: string;
    }>(
      `SELECT
         count(*) FILTER (WHERE status = 'OPEN')::text AS open,
         count(*) FILTER (WHERE status = 'DISPATCHED')::text AS dispatched,
         count(*) FILTER (WHERE status = 'RESOLVED')::text AS resolved,
         count(*) FILTER (WHERE severity = 'CRITICAL'
                            AND status <> 'RESOLVED')::text AS critical
       FROM incidents WHERE ($1::int IS NULL OR lga_id = $1)`,
      [scope],
    );
    const inc = incidentRows[0];

    const lgas = await this.lgaStates(scope);

    return {
      generated_at: new Date().toISOString(),
      zone: {
        pUs_total: Number(t?.pus_total ?? 0),
        pUs_reporting: Number(t?.pus_reporting ?? 0),
        agents_active: Number(t?.agents_active ?? 0),
        ec8a_verified: Number(t?.ec8a_verified ?? 0),
        irev_synced: Number(t?.irev_synced ?? 0),
        active_incidents: Number(t?.active_incidents ?? 0),
        lead_margin: leadMargin,
      },
      party_tally: partyTally,
      pvt_vs_irev: {
        pvt_total: Number(t?.pvt_total ?? 0),
        irev_total: Number(t?.irev_total ?? 0),
        variance: Number(t?.pvt_total ?? 0) - Number(t?.irev_total ?? 0),
      },
      lgas,
      incidents: {
        open: Number(inc?.open ?? 0),
        dispatched: Number(inc?.dispatched ?? 0),
        resolved: Number(inc?.resolved ?? 0),
        critical: Number(inc?.critical ?? 0),
      },
    };
  }

  private async lgaStates(scope: number | null): Promise<LgaMapState[]> {
    const { rows } = await this.pool.query<LgaAggregateRow>(
      `SELECT l.id AS lga_id, l.code AS lga_code, l.name AS lga_name,
              (SELECT count(*) FROM polling_units p
                WHERE p.lga_id = l.id)::text AS pus_total,
              (SELECT count(DISTINCT s.pu_code) FROM agent_submissions s
                WHERE s.lga_id = l.id)::text AS pus_reporting,
              (SELECT count(DISTINCT pu_code) FROM irev_snapshots
                WHERE lga_id = l.id)::text AS irev_pus,
              COALESCE((SELECT sum(s.valid_votes) FROM agent_submissions s
                WHERE s.lga_id = l.id
                  AND s.verification_status = 'VERIFIED'), 0)::text AS pvt_verified,
              COALESCE((SELECT sum(v::bigint) FROM (
                  SELECT DISTINCT ON (pu_code) pu_code, ocr_party_scores
                    FROM irev_snapshots WHERE lga_id = l.id
                   ORDER BY pu_code, discovered_at DESC
                ) latest, jsonb_each_text(latest.ocr_party_scores) e(k, v)
                WHERE v ~ '^[0-9]+$'), 0)::text AS irev_votes,
              (SELECT count(*) FROM (
                 SELECT DISTINCT ON (r.pu_code) r.state, r.resolved_at
                   FROM reconciliations r
                   JOIN polling_units p ON p.pu_code = r.pu_code
                  WHERE p.lga_id = l.id
                  ORDER BY r.pu_code, r.computed_at DESC
               ) latest
                WHERE latest.state = 'DISCREPANCY_CRITICAL'
                  AND latest.resolved_at IS NULL)::text AS critical,
              (SELECT count(*) FROM incidents i
                WHERE i.lga_id = l.id AND i.status <> 'RESOLVED')::text
                  AS open_incidents
         FROM lgas l
        WHERE $1::int IS NULL OR l.id = $1
        ORDER BY l.code`,
      [scope],
    );

    return rows.map((row) => {
      const pusTotal = Number(row.pus_total);
      const reporting = Number(row.pus_reporting);
      const irevPus = Number(row.irev_pus);
      const pvt = Number(row.pvt_verified);
      const irev = Number(row.irev_votes);
      const status: LgaMapState['status'] =
        Number(row.critical) > 0
          ? 'RED'
          : reporting < pusTotal
            ? 'AMBER'
            : 'GREEN';
      return {
        lga_code: row.lga_code,
        lga_name: row.lga_name,
        status,
        pUs_total: pusTotal,
        pUs_reporting: reporting,
        coverage_pct: pusTotal === 0 ? 0 : Math.round((reporting / pusTotal) * 100),
        irev_pus: irevPus,
        irev_coverage_pct:
          pusTotal === 0 ? 0 : Math.round((irevPus / pusTotal) * 100),
        pvt_verified_votes: pvt,
        irev_votes: irev,
        variance: pvt - irev,
      };
    });
  }

  /**
   * PRD §1.3 instrumented KPIs (P4): morning readiness, EC8A transmission
   * within 20 min of counting, clerk verification median. LGA_CMD receives
   * its own LGA only — same isolation rule as `summary`.
   */
  async kpis(
    user: AuthenticatedUser,
    lgaCodeFromQuery: string | undefined,
  ): Promise<DashboardKpis> {
    let lgaId: number | null = null;
    if (user.role === 'LGA_CMD') {
      lgaId = (await this.ownLga(lgaCodeFromQuery, user.sub)).id;
    } else if (lgaCodeFromQuery !== undefined) {
      const { rows } = await this.pool.query<{ id: number }>(
        'SELECT id FROM lgas WHERE code = $1',
        [lgaCodeFromQuery],
      );
      lgaId = rows[0]?.id ?? null;
    }

    const { rows: readinessRows } = await this.pool.query<{
      deployed: number;
      checked_in: number;
      before_0830: number;
    }>(
      `SELECT
         (SELECT count(*) FROM users u
            JOIN polling_units p ON p.pu_code = u.assigned_pu_code
           WHERE u.role = 'PU_AGENT' AND u.is_active
             AND ($1::int IS NULL OR p.lga_id = $1))::int AS deployed,
         (SELECT count(DISTINCT u.id) FROM users u
            JOIN polling_units p ON p.pu_code = u.assigned_pu_code
            JOIN pu_status_events e ON e.user_id = u.id
           WHERE u.role = 'PU_AGENT' AND u.is_active
             AND ($1::int IS NULL OR p.lga_id = $1)
             AND e.event_type = 'CHECK_IN'
             AND e.gps_lat IS NOT NULL
             AND e.server_timestamp >= date_trunc('day', now()))::int AS checked_in,
         (SELECT count(DISTINCT u.id) FROM users u
            JOIN polling_units p ON p.pu_code = u.assigned_pu_code
            JOIN pu_status_events e ON e.user_id = u.id
           WHERE u.role = 'PU_AGENT' AND u.is_active
             AND ($1::int IS NULL OR p.lga_id = $1)
             AND e.event_type = 'CHECK_IN'
             AND e.gps_lat IS NOT NULL
             AND e.server_timestamp >= date_trunc('day', now())
             AND e.server_timestamp::time < time '08:30')::int AS before_0830`,
      [lgaId],
    );

    const { rows: transmissionRows } = await this.pool.query<{
      total_counting_pus: number;
      within_20min: number;
    }>(
      `WITH counting AS (
         SELECT e.pu_code, min(e.server_timestamp) AS started
           FROM pu_status_events e
          WHERE e.event_type = 'COUNTING_STARTED'
            AND ($1::int IS NULL OR e.pu_code IN (
                  SELECT pu_code FROM polling_units WHERE lga_id = $1))
          GROUP BY e.pu_code
       ),
       first_ec8a AS (
         -- CALC-04: only photo-bearing rows count as EC8A transmission —
         -- a photoless SMS tally must not satisfy the <=20 min metric.
         SELECT s.pu_code, min(s.server_timestamp) AS submitted
           FROM agent_submissions s
          WHERE ($1::int IS NULL OR s.lga_id = $1)
            AND s.ec8a_file_key IS NOT NULL
          GROUP BY s.pu_code
       )
       SELECT count(*)::int AS total_counting_pus,
              count(*) FILTER (
                WHERE f.submitted <= c.started + interval '20 minutes'
              )::int AS within_20min
         FROM counting c
         JOIN first_ec8a f USING (pu_code)`,
      [lgaId],
    );

    const { rows: clerkRows } = await this.pool.query<{
      verified: number;
      median_minutes: string | null;
    }>(
      `SELECT count(*)::int AS verified,
              to_char(
                percentile_disc(0.5) WITHIN GROUP (
                  ORDER BY EXTRACT(EPOCH FROM (s.verified_at - s.server_timestamp)) / 60.0
                ), 'FM9999990.0'
              ) AS median_minutes
         FROM agent_submissions s
        WHERE s.verified_at IS NOT NULL
          AND ($1::int IS NULL OR s.lga_id = $1)`,
      [lgaId],
    );

    const readiness = readinessRows[0] ?? { deployed: 0, checked_in: 0, before_0830: 0 };
    const transmission = transmissionRows[0] ?? { total_counting_pus: 0, within_20min: 0 };
    const clerk = clerkRows[0] ?? { verified: 0, median_minutes: null };
    const pct = (part: number, whole: number): number =>
      whole === 0 ? 0 : Number(((part / whole) * 100).toFixed(1));

    return {
      morning_readiness: {
        deployed: readiness.deployed,
        checked_in: readiness.checked_in,
        before_0830: readiness.before_0830,
        pct: pct(readiness.checked_in, readiness.deployed),
        before_0830_pct: pct(readiness.before_0830, readiness.deployed),
      },
      ec8a_transmission: {
        total_counting_pus: transmission.total_counting_pus,
        within_20min: transmission.within_20min,
        pct: pct(transmission.within_20min, transmission.total_counting_pus),
      },
      clerk_verification: {
        verified: clerk.verified,
        median_minutes:
          clerk.median_minutes === null ? null : Number(clerk.median_minutes),
      },
      generated_at: new Date().toISOString(),
    };
  }

  /**
   * GET /dashboard/analytics — situation-room chart feed (P4 review add-on):
   * hourly submission velocity × channel, verification stack, anomaly
   * breakdown, incident category + response-time stats, per-LGA morning
   * readiness and IReV coverage. LGA_CMD is scoped to its own LGA slice.
   */
  async analytics(
    user: AuthenticatedUser,
    lgaCodeFromQuery: string | undefined,
  ): Promise<DashboardAnalytics> {
    let lgaId: number | null = null;
    if (user.role === 'LGA_CMD') {
      lgaId = (await this.ownLga(lgaCodeFromQuery, user.sub)).id;
    } else if (lgaCodeFromQuery !== undefined) {
      const { rows } = await this.pool.query<{ id: number }>(
        'SELECT id FROM lgas WHERE code = $1',
        [lgaCodeFromQuery],
      );
      lgaId = rows[0]?.id ?? null;
    }
    const s = lgaId;
    const pct = (part: number, whole: number): number =>
      whole === 0 ? 0 : Number(((part / whole) * 100).toFixed(1));

    const [
      subRows,
      verificationRows,
      hourRows,
      anomalyRows,
      categoryRows,
      statusRows,
      incidentRows,
      readinessRows,
      irevRows,
      partyRows,
      wardRows,
    ] = await Promise.all([
      this.pool.query<{
        total: number;
        pwa: number;
        sms: number;
        ussd: number;
        geofence_warnings: number;
        reporting_pus: number;
        verified_pus: number;
      }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE channel = 'PWA')::int AS pwa,
                count(*) FILTER (WHERE channel = 'SMS')::int AS sms,
                count(*) FILTER (WHERE channel = 'USSD')::int AS ussd,
                count(*) FILTER (WHERE geofence_warning)::int AS geofence_warnings,
                count(DISTINCT pu_code)::int AS reporting_pus,
                count(DISTINCT pu_code)
                  FILTER (WHERE verification_status = 'VERIFIED')::int AS verified_pus
           FROM agent_submissions
          WHERE ($1::int IS NULL OR lga_id = $1)`,
        [s],
      ),
      this.pool.query<{ status: string; count: number }>(
        `SELECT verification_status::text AS status, count(*)::int AS count
           FROM agent_submissions
          WHERE ($1::int IS NULL OR lga_id = $1)
          GROUP BY 1 ORDER BY 2 DESC`,
        [s],
      ),
      this.pool.query<{ hour: string; channel: string; n: number }>(
        `SELECT to_char(server_timestamp, 'HH24') AS hour,
                channel::text AS channel, count(*)::int AS n
           FROM agent_submissions
          WHERE server_timestamp >= date_trunc('day', NOW())
            AND ($1::int IS NULL OR lga_id = $1)
          GROUP BY 1, 2
          ORDER BY 1`,
        [s],
      ),
      this.pool.query<{ flag: string; count: number }>(
        `SELECT f::text AS flag, count(*)::int AS count
           FROM agent_submissions sub, unnest(sub.anomaly_flags) f
          WHERE ($1::int IS NULL OR sub.lga_id = $1)
          GROUP BY 1 ORDER BY 2 DESC`,
        [s],
      ),
      this.pool.query<{ category: string; count: number }>(
        `SELECT category::text AS category, count(*)::int AS count
           FROM incidents
          WHERE ($1::int IS NULL OR lga_id = $1)
          GROUP BY 1 ORDER BY 2 DESC`,
        [s],
      ),
      this.pool.query<{ status: string; count: number }>(
        `SELECT status::text AS status, count(*)::int AS count
           FROM incidents
          WHERE ($1::int IS NULL OR lga_id = $1)
          GROUP BY 1 ORDER BY 2 DESC`,
        [s],
      ),
      this.pool.query<{
        open: number;
        critical_open: number;
        median_dispatch_min: number | string | null;
        median_resolve_min: number | string | null;
      }>(
        `SELECT count(*) FILTER (WHERE status <> 'RESOLVED')::int AS open,
                count(*) FILTER (WHERE status <> 'RESOLVED'
                                     AND severity = 'CRITICAL')::int AS critical_open,
                (percentile_disc(0.5) WITHIN GROUP
                   (ORDER BY EXTRACT(EPOCH FROM (dispatched_at - opened_at)) / 60.0)
                 FILTER (WHERE dispatched_at IS NOT NULL))::float AS median_dispatch_min,
                (percentile_disc(0.5) WITHIN GROUP
                   (ORDER BY EXTRACT(EPOCH FROM (resolved_at - opened_at)) / 60.0)
                 FILTER (WHERE resolved_at IS NOT NULL))::float AS median_resolve_min
           FROM incidents
          WHERE ($1::int IS NULL OR lga_id = $1)`,
        [s],
      ),
      this.pool.query<{
        lga_code: string;
        lga_name: string;
        deployed: number;
        checked_in: number;
      }>(
        `SELECT l.code AS lga_code, l.name AS lga_name,
                (SELECT count(*) FROM users u
                   JOIN polling_units p ON p.pu_code = u.assigned_pu_code
                  WHERE u.role = 'PU_AGENT' AND u.is_active
                    AND p.lga_id = l.id)::int AS deployed,
                (SELECT count(DISTINCT u.id) FROM users u
                   JOIN polling_units p ON p.pu_code = u.assigned_pu_code
                   JOIN pu_status_events e ON e.user_id = u.id
                  WHERE u.role = 'PU_AGENT' AND u.is_active
                    AND p.lga_id = l.id
                    AND e.event_type = 'CHECK_IN'
                    AND e.gps_lat IS NOT NULL
                    AND e.server_timestamp >= date_trunc('day', NOW())
                    AND e.server_timestamp::time < time '08:30')::int AS checked_in
           FROM lgas l
          WHERE ($1::int IS NULL OR l.id = $1)
          ORDER BY l.code`,
        [s],
      ),
      this.pool.query<{ synced: number; total: number }>(
        `SELECT (SELECT count(DISTINCT pu_code) FROM irev_snapshots
                  WHERE ($1::int IS NULL OR lga_id = $1))::int AS synced,
                (SELECT count(*) FROM polling_units
                  WHERE ($1::int IS NULL OR lga_id = $1))::int AS total`,
        [s],
      ),
      this.pool.query<{ party: string; votes: string }>(
        `SELECT e.key AS party, sum(e.value::bigint)::text AS votes
           FROM agent_submissions sub,
                jsonb_each_text(sub.party_scores) e(key, value)
          WHERE sub.verification_status = 'VERIFIED'
            AND ($1::int IS NULL OR sub.lga_id = $1)
          GROUP BY e.key
          ORDER BY sum(e.value::bigint) DESC`,
        [s],
      ),
      s === null
        ? Promise.resolve({ rows: [] as never[] })
        : this.pool.query<{
            ward_code: string;
            ward_name: string;
            pus_total: number;
            pus_reporting: number;
            verified: number;
          }>(
            `SELECT w.code AS ward_code, w.name AS ward_name,
                    (SELECT count(*) FROM polling_units p
                      WHERE p.ward_id = w.id)::int AS pus_total,
                    (SELECT count(DISTINCT sub.pu_code)
                       FROM agent_submissions sub
                      WHERE sub.ward_id = w.id)::int AS pus_reporting,
                    (SELECT count(*) FROM agent_submissions sub
                      WHERE sub.ward_id = w.id
                        AND sub.verification_status = 'VERIFIED')::int AS verified
               FROM wards w
              WHERE w.lga_id = $1
              ORDER BY w.code`,
            [s],
          ),
    ]);

    const subs = subRows.rows[0] ?? {
      total: 0,
      pwa: 0,
      sms: 0,
      ussd: 0,
      geofence_warnings: 0,
      reporting_pus: 0,
      verified_pus: 0,
    };
    const incidents = incidentRows.rows[0] ?? {
      open: 0,
      critical_open: 0,
      median_dispatch_min: null,
      median_resolve_min: null,
    };
    const irev = irevRows.rows[0] ?? { synced: 0, total: 0 };

    // Hourly buckets → dense series across the hours that have traffic.
    const byHour = new Map<string, { pwa: number; sms: number; ussd: number; total: number }>();
    for (const row of hourRows.rows) {
      const slot =
        byHour.get(row.hour) ?? { pwa: 0, sms: 0, ussd: 0, total: 0 };
      if (row.channel === 'PWA') slot.pwa += row.n;
      else if (row.channel === 'SMS') slot.sms += row.n;
      else if (row.channel === 'USSD') slot.ussd += row.n;
      slot.total += row.n;
      byHour.set(row.hour, slot);
    }
    const hours = [...byHour.keys()].sort();
    const by_hour = hours.map((hour) => ({ hour, ...byHour.get(hour)! }));

    return {
      generated_at: new Date().toISOString(),
      submissions: {
        total: subs.total,
        by_channel: [
          { channel: 'PWA', count: subs.pwa },
          { channel: 'SMS', count: subs.sms },
          { channel: 'USSD', count: subs.ussd },
        ],
        by_hour,
        verification: verificationRows.rows,
        // CALC-01 (red-team): PU basis — same denominator as the KPI strip's
        // "EC8A Verified / PUs" (was: submission-row basis, which drifted
        // tens of points from the strip whenever rejected/superseded rows
        // accumulated).
        verified_pct: pct(subs.verified_pus, irev.total),
        geofence_warnings: subs.geofence_warnings,
        reporting_pct: pct(subs.reporting_pus, irev.total),
      },
      anomalies: anomalyRows.rows,
      incidents: {
        by_category: categoryRows.rows,
        by_status: statusRows.rows,
        open: incidents.open,
        critical_open: incidents.critical_open,
        median_dispatch_min:
          incidents.median_dispatch_min === null
            ? null
            : Number(incidents.median_dispatch_min),
        median_resolve_min:
          incidents.median_resolve_min === null
            ? null
            : Number(incidents.median_resolve_min),
      },
      readiness_by_lga: readinessRows.rows.map((r) => ({
        lga_code: r.lga_code,
        lga_name: r.lga_name,
        deployed: r.deployed,
        checked_in: r.checked_in,
        pct: pct(r.checked_in, r.deployed),
      })),
      irev_coverage: {
        synced: irev.synced,
        total: irev.total,
        pct: pct(irev.synced, irev.total),
      },
      party_tally: partyRows.rows.map((r) => ({
        party: r.party,
        votes: Number(r.votes),
      })),
      wards: wardRows.rows.map((r) => ({
        ward_code: r.ward_code,
        ward_name: r.ward_name,
        pus_total: r.pus_total,
        pus_reporting: r.pus_reporting,
        verified: r.verified,
      })),
    };
  }

  /**
   * GET /dashboard/system — liveness + key counts for the /system page.
   * Postgres/Redis/storage round-trips are measured; IReV worker freshness is
   * inferred from the newest snapshot (ok within 30 min of the poll cadence).
   */
  async system(): Promise<DashboardSystem> {
    const timed = async <T>(fn: () => Promise<T>): Promise<{ ok: boolean; value: T | null; ms: number | null }> => {
      const t0 = Date.now();
      try {
        const value = await fn();
        return { ok: true, value, ms: Date.now() - t0 };
      } catch {
        return { ok: false, value: null, ms: Date.now() - t0 };
      }
    };

    const latestKey = (
      await this.pool.query<{ key: string | null }>(
        `SELECT ec8a_file_key AS key FROM agent_submissions
          WHERE ec8a_file_key IS NOT NULL
          ORDER BY server_timestamp DESC LIMIT 1`,
      )
    ).rows[0]?.key ?? null;

    const [pg, rd, st, worker, heartbeat, counts] = await Promise.all([
      timed(async () => {
        const { rows } = await this.pool.query<{ one: number }>('SELECT 1 AS one');
        return rows[0]?.one === 1;
      }),
      timed(async () => {
        const pong = await this.redis.ping();
        return pong === 'PONG';
      }),
      latestKey === null
        ? Promise.resolve({ ok: true, value: true, ms: null })
        : timed(() => this.r2.exists(latestKey)),
      this.pool.query<{ age: number | null }>(
        `SELECT EXTRACT(EPOCH FROM (NOW() - MAX(discovered_at)))::int AS age
           FROM irev_snapshots`,
      ),
      this.redis.get('irev:heartbeat'),
      this.pool.query<{
        users: number;
        agents: number;
        polling_units: number;
        submissions_today: number;
        incidents_open: number;
        open_discrepancies: number;
        snapshots: number;
        audit_rows: number;
      }>(
        `SELECT (SELECT count(*) FROM users)::int AS users,
                (SELECT count(*) FROM users WHERE role = 'PU_AGENT')::int AS agents,
                (SELECT count(*) FROM polling_units)::int AS polling_units,
                (SELECT count(*) FROM agent_submissions
                  WHERE server_timestamp >= date_trunc('day', NOW()))::int AS submissions_today,
                (SELECT count(*) FROM incidents
                  WHERE status <> 'RESOLVED')::int AS incidents_open,
                (SELECT count(*) FROM (
                    SELECT DISTINCT ON (pu_code) state, resolved_at
                      FROM reconciliations
                     ORDER BY pu_code, computed_at DESC
                  ) latest
                  WHERE latest.resolved_at IS NULL
                    AND latest.state <> 'MATCHED')::int AS open_discrepancies,
                (SELECT count(*) FROM irev_snapshots)::int AS snapshots,
                (SELECT count(*) FROM audit_logs)::int AS audit_rows`,
      ),
    ]);

    const snapshotAge = worker.rows[0]?.age ?? null;
    const hbAge = heartbeat
      ? Math.max(0, Math.round((Date.now() - Date.parse(heartbeat)) / 1000))
      : null;
    const c = counts.rows[0] ?? {
      users: 0,
      agents: 0,
      polling_units: 0,
      submissions_today: 0,
      incidents_open: 0,
      open_discrepancies: 0,
      snapshots: 0,
      audit_rows: 0,
    };

    return {
      generated_at: new Date().toISOString(),
      uptime_s: Math.round(process.uptime()),
      checks: {
        postgres: { ok: pg.ok && pg.value === true, latency_ms: pg.ms },
        redis: { ok: rd.ok && rd.value === true, latency_ms: rd.ms },
        storage: { ok: st.ok && st.value === true, latency_ms: st.ms },
      },
      irev_worker: {
        ok: hbAge !== null && hbAge <= 180,
        last_poll_age_s: hbAge,
        last_snapshot_age_s: snapshotAge,
      },
      counts: c,
    };
  }
}
