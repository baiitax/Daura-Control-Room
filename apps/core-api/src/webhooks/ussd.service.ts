import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import {
  evaluateAnomalies,
  type IncidentCategory,
  type UssdWebhook,
} from '@daura/shared-types';
import { PG_POOL } from '../db/pg.module';
import { REDIS_CLIENT } from '../db/redis.module';
import { AuditService } from '../common/audit/audit.module';
import { ussdEventId } from '../common/utils/uuid';
import { WsRelayService } from '../common/relay/ws-relay.service';
import { normalizeNigerianE164 } from './sms.service';

type Lang = 'en' | 'ha';

const SOS_MENU: ReadonlyArray<{ key: string; category: IncidentCategory }> = [
  { key: '1', category: 'BVAS_FAILURE' },
  { key: '2', category: 'LATE_INEC_ARRIVAL' },
  { key: '3', category: 'THUGGERY_DISRUPTION' },
  { key: '4', category: 'VOTE_BUYING' },
  { key: '5', category: 'RESULT_TAMPERING' },
  { key: '6', category: 'AGENT_INTIMIDATION' },
];

const SESSION_TTL_SEC = 300; // TRD §5: ussd:sess:<sessionId> Hash / 5 m

interface Prompts {
  menu: string;
  checkinDone: (pu: string) => string;
  askAcc: string;
  askValid: string;
  askRej: string;
  askApc: string;
  askPdp: string;
  askNnpp: string;
  askOth: string;
  sosMenu: string;
  notRegistered: string;
  badNumber: string;
  badChoice: string;
}

const PROMPTS: Record<Lang, Prompts> = {
  en: {
    menu: 'DAURA COMMAND\n1. Check-In\n2. Submit Result\n3. Emergency SOS\n4. Hausa',
    checkinDone: (pu) => `END CHECK-IN OK ${pu}`,
    askAcc: 'Accredited voters:',
    askValid: 'Valid votes:',
    askRej: 'Rejected votes:',
    askApc: 'APC votes:',
    askPdp: 'PDP votes:',
    askNnpp: 'NNPP votes:',
    askOth: 'Other parties votes:',
    sosMenu:
      'SOS category:\n1 BVAS failure\n2 Late INEC\n3 Thuggery\n4 Vote buying\n5 Tampering\n6 Intimidation',
    notRegistered: 'END This number is not registered with Daura Command.',
    badNumber: 'CON Enter a whole number (digits only):',
    badChoice: 'CON Invalid choice. Try again:',
  },
  ha: {
    menu: 'DAURA COMMAND\n1. Shiga Aiki\n2. Tura Sakamako\n3. Gaggawa (SOS)\n4. English',
    checkinDone: (pu) => `END AN SHIGA AIKI OK ${pu}`,
    askAcc: 'Adadin wanda aka yarda (Accredited):',
    askValid: 'Kwamfita masu kyau (Valid):',
    askRej: 'Kwamfita masu ƙarya (Rejected):',
    askApc: 'Kwamfita APC:',
    askPdp: 'Kwamfita PDP:',
    askNnpp: 'Kwamfita NNPP:',
    askOth: 'Kwamfita ƙasashe ɗin (Others):',
    sosMenu:
      "Nau'in SOS:\n1 BVAS ya kasa\n2 INEC ya yi da jinkiri\n3 Taurin dan Adam\n4 Sayen kuri'a\n5 Canza sakamako\n6 Tsoron barawo",
    notRegistered: 'END Lambon waya bai yi rajista ba da Daura Command.',
    badNumber: 'CON Shiga lamba cikin lamba kawai:',
    badChoice: 'CON Ba daidai ba. Sake gwadawa:',
  },
};

interface Session {
  lang: Lang;
  phone: string;
  step: string;
  acc?: string;
  valid?: string;
  rej?: string;
  apc?: string;
  pdp?: string;
  nnpp?: string;
  oth?: string;
}

interface WhitelistedUser {
  id: string;
  role: string;
  assigned_pu_code: string | null;
}

const RESULT_STEPS = [
  'ask_acc',
  'ask_valid',
  'ask_rej',
  'ask_apc',
  'ask_pdp',
  'ask_nnpp',
  'ask_oth',
] as const;
const RESULT_FIELDS = ['acc', 'valid', 'rej', 'apc', 'pdp', 'nnpp', 'oth'] as const;
const RESULT_PROMPT_KEYS = [
  'askAcc',
  'askValid',
  'askRej',
  'askApc',
  'askPdp',
  'askNnpp',
  'askOth',
] as const;

/**
 * Interactive USSD menu router (PRD FR-2.3 / TRD §3.2): stateful
 * `CON … / END …` responses, bilingual EN/HA, whitelist-backed (no PU code
 * to memorise — the sender's registered unit is used). Session state lives
 * in the Redis hash mandated by TRD §5 with a 5-minute TTL.
 */
@Injectable()
export class UssdService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly audit: AuditService,
    private readonly relay: WsRelayService,
  ) {}

  async handle(dto: UssdWebhook): Promise<string> {
    const phone = normalizeNigerianE164(dto.phoneNumber);
    const segments = dto.text.split('*');
    const input = (segments[segments.length - 1] ?? '').trim();

    let session = await this.loadSession(dto.sessionId);

    if (!session) {
      const user = await this.whitelisted(phone);
      if (!user) return PROMPTS.en.notRegistered;
      if (input === '') {
        // First dial: welcome menu, no state yet.
        return `CON ${PROMPTS.en.menu}`;
      }
      session = { lang: 'en', phone, step: 'menu' };
    }

    const outcome = await this.route(dto.sessionId, session, input);

    if (outcome.kind === 'end') {
      await this.redis.del(this.key(dto.sessionId));
      return outcome.reply;
    }
    if (outcome.kind === 'terminal') {
      const resolved = await this.resolveTerminal(dto.sessionId, session);
      await this.redis.del(this.key(dto.sessionId));
      return resolved;
    }
    await this.saveSession(dto.sessionId, session);
    return outcome.reply;
  }

  private async route(
    sessionId: string,
    session: Session,
    input: string,
  ): Promise<
    | { kind: 'menu'; reply: string }
    | { kind: 'end'; reply: string }
    | { kind: 'terminal' }
  > {
    const t = PROMPTS[session.lang];

    switch (session.step) {
      case 'menu': {
        switch (input) {
          case '1':
            session.step = 'done_checkin';
            return { kind: 'terminal' };
          case '2':
            session.step = 'ask_acc';
            return { kind: 'menu', reply: `CON ${t.askAcc}` };
          case '3':
            session.step = 'sos_menu';
            return { kind: 'menu', reply: `CON ${t.sosMenu}` };
          case '4':
            session.lang = session.lang === 'en' ? 'ha' : 'en';
            return { kind: 'menu', reply: `CON ${PROMPTS[session.lang].menu}` };
          default:
            return { kind: 'menu', reply: `CON ${t.badChoice}\n${t.menu}` };
        }
      }

      case 'sos_menu': {
        const choice = SOS_MENU.find((entry) => entry.key === input);
        if (!choice) {
          return { kind: 'menu', reply: `CON ${t.badChoice}\n${t.sosMenu}` };
        }
        session.step = `done_sos:${choice.category}`;
        return { kind: 'terminal' };
      }

      default: {
        // Result-entry steps
        const idx = RESULT_STEPS.indexOf(session.step as (typeof RESULT_STEPS)[number]);
        if (idx < 0) {
          session.step = 'menu';
          return { kind: 'menu', reply: `CON ${t.menu}` };
        }
        if (!/^\d{1,6}$/.test(input)) {
          return { kind: 'menu', reply: `CON ${t.badNumber}` };
        }
        session[RESULT_FIELDS[idx]!] = input;
        const nextIdx = idx + 1;
        const nextStep = RESULT_STEPS[nextIdx];
        if (!nextStep) {
          session.step = 'done_result';
          return { kind: 'terminal' };
        }
        session.step = nextStep;
        return { kind: 'menu', reply: `CON ${t[RESULT_PROMPT_KEYS[nextIdx]!]}` };
      }
    }
  }

  /** Persists the terminal action (check-in / result / SOS) and replies END. */
  private async resolveTerminal(sessionId: string, session: Session): Promise<string> {
    const t = PROMPTS[session.lang];
    const user = await this.whitelisted(session.phone);
    if (!user || !user.assigned_pu_code) return PROMPTS.en.notRegistered;

    if (session.step === 'done_checkin') {
      const pu = await this.pool.query<{ name: string }>(
        'SELECT name FROM polling_units WHERE pu_code = $1',
        [user.assigned_pu_code],
      );
      const name = pu.rows[0]?.name ?? user.assigned_pu_code;
      const eventId = ussdEventId(sessionId, 'checkin');
      const { rowCount } = await this.pool.query(
        `INSERT INTO pu_status_events
           (client_event_id, pu_code, user_id, event_type, channel)
         VALUES ($1, $2, $3, 'CHECK_IN', 'USSD')
         ON CONFLICT (client_event_id) DO NOTHING`,
        [eventId, user.assigned_pu_code, user.id],
      );
      if (rowCount && rowCount > 0) {
        await this.audit.record({
          actorUserId: user.id,
          actorRole: user.role,
          action: 'FIELD_STATUS_CREATED',
          entityType: 'pu_status_events',
          entityId: eventId,
          actorLabel: 'USSD_GATEWAY',
          metadata: { channel: 'USSD', pu_code: user.assigned_pu_code },
        });
      }
      return t.checkinDone(`${name} (${user.assigned_pu_code})`);
    }

    if (session.step === 'done_result') {
      return this.saveResult(sessionId, session, user);
    }

    if (session.step.startsWith('done_sos:')) {
      const category = session.step.slice('done_sos:'.length) as IncidentCategory;
      const eventId = ussdEventId(sessionId, 'sos');
      const puRow = await this.pool.query<{ ward_id: number; lga_id: number }>(
        'SELECT ward_id, lga_id FROM polling_units WHERE pu_code = $1',
        [user.assigned_pu_code],
      );
      const { rowCount } = await this.pool.query(
        `INSERT INTO incidents
           (client_event_id, category, severity, status, channel,
            reporter_user_id, pu_code, ward_id, lga_id, description)
         VALUES ($1, $2, COALESCE($3::incident_severity, 'MEDIUM'), 'OPEN',
                 'USSD', $4, $5, $6, $7, $8)
         ON CONFLICT (client_event_id) DO NOTHING`,
        [
          eventId,
          category,
          category === 'THUGGERY_DISRUPTION' || category === 'RESULT_TAMPERING'
            ? 'HIGH'
            : null,
          user.id,
          user.assigned_pu_code,
          puRow.rows[0]?.ward_id ?? null,
          puRow.rows[0]?.lga_id ?? null,
          `USSD SOS from ${session.phone}`,
        ],
      );
      if (rowCount && rowCount > 0) {
        await this.audit.record({
          actorUserId: user.id,
          actorRole: user.role,
          action: 'INCIDENT_CREATED',
          entityType: 'incidents',
          entityId: eventId,
          actorLabel: 'USSD_GATEWAY',
          metadata: { category, channel: 'USSD' },
        });
        await this.relay.incidentCreated(eventId);
      }
      return session.lang === 'ha'
        ? `END AN RIGE SOS: ${category}`
        : `END SOS LOGGED: ${category}`;
    }

    return `CON ${t.menu}`;
  }

  private async saveResult(
    sessionId: string,
    session: Session,
    user: WhitelistedUser,
  ): Promise<string> {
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
    if (!puRow) return 'END REGISTER ERROR';

    const acc = Number(session.acc ?? '0');
    const valid = Number(session.valid ?? '0');
    const rej = Number(session.rej ?? '0');
    const apc = Number(session.apc ?? '0');
    const pdp = Number(session.pdp ?? '0');
    const nnpp = Number(session.nnpp ?? '0');
    const oth = Number(session.oth ?? '0');
    const partyScores = { APC: apc, PDP: pdp, NNPP: nnpp, LP: 0, OTHERS: oth };

    const anomalies = evaluateAnomalies({
      accreditedVoters: acc,
      validVotes: valid,
      rejectedVotes: rej,
      registeredVoters: puRow.registered_voters,
      partyScores,
    });

    const eventId = ussdEventId(sessionId, 'result');
    const { rowCount } = await this.pool.query(
      `INSERT INTO agent_submissions
         (client_event_id, pu_code, ward_id, lga_id, agent_user_id, channel,
          accredited_voters, valid_votes, rejected_votes, party_scores,
          anomaly_flags)
       VALUES ($1, $2, $3, $4, $5, 'USSD', $6, $7, $8, $9::jsonb, $10)
       ON CONFLICT (client_event_id) DO NOTHING`,
      [
        eventId,
        puCode,
        puRow.ward_id,
        puRow.lga_id,
        user.id,
        acc,
        valid,
        rej,
        JSON.stringify(partyScores),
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
        actorLabel: 'USSD_GATEWAY',
        metadata: { channel: 'USSD', pu_code: puCode, flags: anomalies.flags },
      });
    }
    const flags =
      anomalies.flags.length > 0 ? ` FLAG:${anomalies.flags.join(',')}` : '';
    const prefix = session.lang === 'ha' ? 'END AN ADANA: ' : 'END SAVED: ';
    return `${prefix}acc=${acc} valid=${valid} rej=${rej} APC=${apc} PDP=${pdp} NNPP=${nnpp} OTHERS=${oth}${flags}`;
  }

  // ---- session persistence -------------------------------------------------

  private key(sessionId: string): string {
    return `ussd:sess:${sessionId}`;
  }

  private async loadSession(sessionId: string): Promise<Session | null> {
    const raw = await this.redis.hgetall(this.key(sessionId));
    if (!raw || Object.keys(raw).length === 0) return null;
    return raw as unknown as Session;
  }

  private async saveSession(sessionId: string, session: Session): Promise<void> {
    const flat: Record<string, string> = {};
    for (const [key, value] of Object.entries(session)) {
      if (value !== undefined) flat[key] = String(value);
    }
    await this.redis
      .multi()
      .hset(this.key(sessionId), flat)
      .expire(this.key(sessionId), SESSION_TTL_SEC)
      .exec();
  }

  private async whitelisted(phone: string): Promise<WhitelistedUser | null> {
    const { rows } = await this.pool.query<WhitelistedUser>(
      `SELECT id, role, assigned_pu_code FROM users
        WHERE phone_e164 = $1 AND is_active AND role = 'PU_AGENT'`,
      [phone],
    );
    return rows[0] ?? null;
  }
}
