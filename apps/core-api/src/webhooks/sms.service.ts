import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import {
  evaluateAnomalies,
  parseSms,
  SMS_CORRECTION_PROMPT,
  type IncidentCategory,
  type ParsedSms,
  type SmsWebhook,
} from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import { AuditService } from '../common/audit/audit.module';
import { webhookEventId } from '../common/utils/uuid';
import { WsRelayService } from '../common/relay/ws-relay.service';
import { GatewayService } from './gateway.service';

const SOS_SEVERITY: Partial<Record<IncidentCategory, string>> = {
  THUGGERY_DISRUPTION: 'HIGH',
  RESULT_TAMPERING: 'HIGH',
  VOTE_BUYING: 'HIGH',
  BVAS_FAILURE: 'MEDIUM',
};

interface WhitelistedUser {
  id: string;
  role: string;
  assigned_pu_code: string | null;
  /** SEC-05: per-agent HMAC key (32 hex) — null ⇒ results are rejected. */
  sms_secret: string | null;
}

/**
 * Inbound SMS failover processor (PRD FR-2.1/2.2/2.4 / TRD §3.2).
 * Whitelist first, parse second, persist idempotently, confirm third.
 * Unknown senders are logged as SECURITY_ALERT incidents and dropped.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly gateway: GatewayService,
    private readonly audit: AuditService,
    private readonly relay: WsRelayService,
  ) {}

  async process(payload: SmsWebhook): Promise<{ handled: string }> {
    const sender = normalizeNigerianE164(payload.from);
    const user = await this.whitelisted(sender);

    if (!user || !user.assigned_pu_code) {
      await this.raiseUnknownSender(sender, payload);
      return { handled: 'dropped_unknown_sender' };
    }

    const parsed = parseSms(payload.text);
    if (!parsed) {
      await this.gateway.send(sender, SMS_CORRECTION_PROMPT);
      return { handled: 'correction_prompt_sent' };
    }

    switch (parsed.kind) {
      case 'CHECK_IN':
        return this.handleCheckIn(payload, user, parsed.puCode, sender);
      case 'SOS':
        return this.handleSos(payload, user, parsed, sender);
      case 'RESULT': {
        // SEC-05 (red-team): SIM-swap defense — a result is only accepted
        // with the agent's per-agent msgAuth (HMAC-SHA256 over the signed
        // body, first 6 hex). Fail-closed: no secret / bad auth ⇒ drop +
        // audit + correction SMS. USSD is a structured menu (no free-text
        // RES) and is covered by the WF-05 photoless call-back gate.
        if (!this.resultAuthOk(user, parsed)) {
          await this.audit.record({
            actorUserId: user.id,
            actorRole: user.role,
            action: 'SMS_AUTH_FAILED',
            entityType: 'agent_submissions',
            entityId: webhookEventId(payload.id),
            actorLabel: 'SMS_GATEWAY',
            metadata: {
              channel: 'SMS',
              pu_code: user.assigned_pu_code,
              has_secret: user.sms_secret !== null,
            },
          });
          await this.gateway.send(
            sender,
            'ERR: bad message auth — open the Daura app and resend via SMS',
          );
          return { handled: 'auth_failed' };
        }
        return this.handleResult(payload, user, parsed, sender);
      }
      default: {
        const exhaustive: never = parsed;
        return exhaustive;
      }
    }
  }

  private async handleCheckIn(
    payload: SmsWebhook,
    user: WhitelistedUser,
    puCode: string,
    sender: string,
  ): Promise<{ handled: string }> {
    if (puCode !== user.assigned_pu_code) {
      await this.raiseForeignPu(user, puCode, payload);
      await this.gateway.send(sender, 'ERR: your registered PU does not match');
      return { handled: 'pu_mismatch_blocked' };
    }
    const eventId = webhookEventId(payload.id);
    const { rowCount } = await this.pool.query(
      `INSERT INTO pu_status_events
         (client_event_id, pu_code, user_id, event_type, channel)
       VALUES ($1, $2, $3, 'CHECK_IN', 'SMS')
       ON CONFLICT (client_event_id) DO NOTHING`,
      [eventId, puCode, user.id],
    );
    if (rowCount && rowCount > 0) {
      await this.audit.record({
        actorUserId: user.id,
        actorRole: user.role,
        action: 'FIELD_STATUS_CREATED',
        entityType: 'pu_status_events',
        entityId: eventId,
        actorLabel: 'SMS_GATEWAY',
        metadata: { channel: 'SMS', pu_code: puCode },
      });
      await this.gateway.send(sender, `OK CHECK-IN ${puCode}`);
    } else {
      await this.gateway.send(sender, `DUP CHECK-IN ${puCode}`);
    }
    return { handled: 'check_in_recorded' };
  }

  private async handleSos(
    payload: SmsWebhook,
    user: WhitelistedUser,
    parsed: Extract<ParsedSms, { kind: 'SOS' }>,
    sender: string,
  ): Promise<{ handled: string }> {
    const eventId = webhookEventId(`${payload.id}:sos`);
    const puRow = await this.pool.query<{ ward_id: number; lga_id: number }>(
      'SELECT ward_id, lga_id FROM polling_units WHERE pu_code = $1',
      [user.assigned_pu_code],
    );
    const { rowCount } = await this.pool.query(
      `INSERT INTO incidents
         (client_event_id, category, severity, status, channel, reporter_user_id,
          pu_code, ward_id, lga_id, description)
       VALUES ($1, $2, COALESCE($3::incident_severity, 'MEDIUM'), 'OPEN', 'SMS',
               $4, $5, $6, $7, $8)
       ON CONFLICT (client_event_id) DO NOTHING`,
      [
        eventId,
        parsed.category,
        SOS_SEVERITY[parsed.category] ?? null,
        user.id,
        user.assigned_pu_code,
        puRow.rows[0]?.ward_id ?? null,
        puRow.rows[0]?.lga_id ?? null,
        parsed.note ?? parsed.category,
      ],
    );
    if (rowCount && rowCount > 0) {
      await this.audit.record({
        actorUserId: user.id,
        actorRole: user.role,
        action: 'INCIDENT_CREATED',
        entityType: 'incidents',
        entityId: eventId,
        actorLabel: 'SMS_GATEWAY',
        metadata: { category: parsed.category, channel: 'SMS' },
      });
      await this.relay.incidentCreated(eventId);
      await this.gateway.send(sender, `OK SOS ${parsed.typeCode} LOGGED`);
    } else {
      await this.gateway.send(sender, `DUP SOS ${parsed.typeCode}`);
    }
    return { handled: 'sos_recorded' };
  }

  private async handleResult(
    payload: SmsWebhook,
    user: WhitelistedUser,
    parsed: Extract<ParsedSms, { kind: 'RESULT' }>,
    sender: string,
  ): Promise<{ handled: string }> {
    const puCode = user.assigned_pu_code!;
    const pu = await this.pool.query<{
      ward_id: number;
      lga_id: number;
      registered_voters: number;
    }>(
      `SELECT ward_id, lga_id, registered_voters
         FROM polling_units WHERE pu_code = $1`,
      [puCode],
    );
    const puRow = pu.rows[0];
    if (!puRow) return { handled: 'pu_missing' };

    // SMS tallies arrive without a photo (runbook: clerk voice call-back
    // until the EC8A syncs). Schema allows NULL evidence for SMS/USSD (0007).
    const anomalies = evaluateAnomalies({
      accreditedVoters: parsed.accredited,
      validVotes: parsed.valid,
      rejectedVotes: parsed.rejected,
      registeredVoters: puRow.registered_voters,
      partyScores: parsed.partyScores,
    });

    const eventId = webhookEventId(payload.id);
    const { rowCount } = await this.pool.query(
      `INSERT INTO agent_submissions
         (client_event_id, pu_code, ward_id, lga_id, agent_user_id, channel,
          accredited_voters, valid_votes, rejected_votes, party_scores,
          anomaly_flags)
       VALUES ($1, $2, $3, $4, $5, 'SMS', $6, $7, $8, $9::jsonb, $10)
       ON CONFLICT (client_event_id) DO NOTHING`,
      [
        eventId,
        puCode,
        puRow.ward_id,
        puRow.lga_id,
        user.id,
        parsed.accredited,
        parsed.valid,
        parsed.rejected,
        JSON.stringify(parsed.partyScores),
        anomalies.flags,
      ],
    );

    if (rowCount && rowCount > 0) {
      await this.audit.record({
        actorUserId: user.id,
        actorRole: user.role,
        action: 'SUBMISSION_CREATED',
        entityType: 'agent_submissions',
        entityId: eventId,
        actorLabel: 'SMS_GATEWAY',
        metadata: {
          channel: 'SMS',
          pu_code: puCode,
          anomaly_flags: anomalies.flags,
        },
      });
      const echo = `OK RES acc=${parsed.accredited} valid=${parsed.valid} rej=${parsed.rejected} APC=${parsed.partyScores.APC} PDP=${parsed.partyScores.PDP} NNPP=${parsed.partyScores.NNPP} OTHERS=${parsed.partyScores.OTHERS}`;
      await this.gateway.send(sender, anomalies.flags.length > 0
        ? `${echo} FLAG:${anomalies.flags.join(',')}`
        : echo);
    } else {
      await this.gateway.send(sender, `DUP RES ${puCode}`);
    }
    return { handled: 'result_recorded' };
  }

  /** SEC-05: verify the trailing 6-hex msgAuth against the agent's secret. */
  private resultAuthOk(
    user: WhitelistedUser,
    parsed: Extract<ParsedSms, { kind: 'RESULT' }>,
  ): boolean {
    if (!parsed.auth || !user.sms_secret) return false;
    const expected = createHmac('sha256', user.sms_secret)
      .update(parsed.signed, 'utf8')
      .digest('hex')
      .slice(0, 6);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(parsed.auth, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async whitelisted(phone: string): Promise<WhitelistedUser | null> {
    const { rows } = await this.pool.query<WhitelistedUser>(
      `SELECT id, role, assigned_pu_code, sms_secret
         FROM users
        WHERE phone_e164 = $1 AND is_active AND role = 'PU_AGENT'`,
      [phone],
    );
    return rows[0] ?? null;
  }

  /** FR-2.1: unknown senders are logged as security alerts and dropped. */
  private async raiseUnknownSender(
    sender: string,
    payload: SmsWebhook,
  ): Promise<void> {
    const eventId = webhookEventId(`${payload.id}:unknown`);
    await this.pool.query(
      `INSERT INTO incidents
         (client_event_id, category, severity, status, channel, description)
       VALUES ($1, 'SECURITY_ALERT', 'HIGH', 'OPEN', 'SMS', $2)
       ON CONFLICT (client_event_id) DO NOTHING`,
      [eventId, `Unrecognised SMS sender ${sender}: ${payload.text.slice(0, 200)}`],
    );
    await this.audit.record({
      action: 'SMS_UNKNOWN_SENDER',
      entityType: 'incidents',
      entityId: eventId,
      actorLabel: 'SMS_GATEWAY',
      metadata: { sender, message_id: payload.id },
    });
    await this.relay.incidentCreated(eventId);
    this.logger.warn(`dropped SMS from unrecognised sender ${sender}`);
  }

  /** Agent quoting a PU that is not theirs — potential proxy submission. */
  private async raiseForeignPu(
    user: WhitelistedUser,
    puCode: string,
    payload: SmsWebhook,
  ): Promise<void> {
    const eventId = webhookEventId(`${payload.id}:foreign-pu`);
    await this.pool.query(
      `INSERT INTO incidents
         (client_event_id, category, severity, status, channel,
          reporter_user_id, description)
       VALUES ($1, 'SECURITY_ALERT', 'CRITICAL', 'OPEN', 'SMS', $2, $3)
       ON CONFLICT (client_event_id) DO NOTHING`,
      [
        eventId,
        user.id,
        `Agent quoted foreign PU ${puCode} (own: ${user.assigned_pu_code}) via SMS ${payload.id}`,
      ],
    );
    await this.audit.record({
      actorUserId: user.id,
      actorRole: user.role,
      action: 'SMS_FOREIGN_PU_BLOCKED',
      entityType: 'incidents',
      entityId: eventId,
      actorLabel: 'SMS_GATEWAY',
      metadata: { quoted_pu: puCode },
    });
    await this.relay.incidentCreated(eventId);
  }
}

/** Accepts +234…, 234…, 0… forms from gateways and normalises to +234… */
export function normalizeNigerianE164(raw: string): string {
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.startsWith('234')) return `+${digits}`;
  if (digits.startsWith('0')) return `+234${digits.slice(1)}`;
  if (digits.length === 10) return `+234${digits}`;
  return `+${digits}`;
}
