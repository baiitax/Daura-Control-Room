/**
 * Daura Command — offline SMS failover grammar (PRD FR-2.2 / FR-2.4).
 *
 * Structured GSM messages accepted from whitelisted PU agents when the PWA
 * has no data coverage:
 *
 *   Check-in : IN <PU_CODE>
 *   Incident : SOS <TYPE_CODE> <SHORT_NOTE>
 *   Result   : RES <ACCREDITED> <P1> <P2> <P3> <OTHERS> <REJECTED> [<MSGAUTH>]
 *
 * SEC-05 (red-team): results carry an optional trailing 6-hex msgAuth —
 * HMAC-SHA256(sms_secret, <body-without-auth>)[0:6]. The webhook REJECTS
 * result messages without it (fail-closed); `signed` is the exact string
 * the HMAC is computed over.
 *
 * RES slot mapping: P1→APC, P2→PDP, P3→NNPP (declared below so the mapping is
 * a single audited constant). LP votes are folded into <OTHERS> by the agent
 * on feature phones; the structured PWA path captures LP separately.
 *
 * These parsers are shared so the webhook handler, the USSD router, and the
 * audit re-player all interpret the same bytes identically.
 */

import type { IncidentCategory } from './enums';

/** Result slot → party mapping for the RES grammar (audited constant). */
export const SMS_RESULT_PARTY_ORDER = ['APC', 'PDP', 'NNPP'] as const;
export type SmsResultParty = (typeof SMS_RESULT_PARTY_ORDER)[number];

/** FR-1.5 incident categories reachable by <TYPE_CODE> over SMS/USSD. */
export const SOS_TYPE_CODES = {
  BVAS: 'BVAS_FAILURE',
  LATE: 'LATE_INEC_ARRIVAL',
  THUG: 'THUGGERY_DISRUPTION',
  BUY: 'VOTE_BUYING',
  TAMPER: 'RESULT_TAMPERING',
  INTIM: 'AGENT_INTIMIDATION',
} as const;

export type SosTypeCode = keyof typeof SOS_TYPE_CODES;

export const CHECK_IN_SMS_REGEX = /^IN\s+(20\/\d{2}\/\d{2}\/\d{3})$/;
export const SOS_SMS_REGEX = /^SOS\s+([A-Z]{2,10})(?:\s+([\s\S]{1,160}))?$/;
/** RES <ACCREDITED> <P1> <P2> <P3> <OTHERS> <REJECTED> [<[0-9a-f]{6}>]. */
export const RESULT_SMS_REGEX =
  /^RES\s+(\d{1,5})\s+(\d{1,5})\s+(\d{1,5})\s+(\d{1,5})\s+(\d{1,5})\s+(\d{1,5})(?:\s+([0-9a-fA-F]{6}))?$/;

export type ParsedSms =
  | { readonly kind: 'CHECK_IN'; readonly puCode: string }
  | {
      readonly kind: 'SOS';
      readonly category: IncidentCategory;
      readonly typeCode: SosTypeCode;
      readonly note: string | null;
    }
  | {
      readonly kind: 'RESULT';
      readonly accredited: number;
      readonly rejected: number;
      readonly valid: number;
      readonly partyScores: Record<SmsResultParty | 'LP' | 'OTHERS', number>;
      /** SEC-05: trailing 6-hex msgAuth (null = legacy unsigned message). */
      readonly auth: string | null;
      /** SEC-05: exact body the msgAuth HMAC is computed over. */
      readonly signed: string;
    };

/** Parse one inbound SMS body. Returns `null` for unrecognized grammar. */
export function parseSms(raw: string): ParsedSms | null {
  const text = raw.trim();

  const checkIn = CHECK_IN_SMS_REGEX.exec(text);
  if (checkIn !== null) {
    const puCode = checkIn[1];
    if (puCode === undefined) return null;
    return { kind: 'CHECK_IN', puCode };
  }

  const sos = SOS_SMS_REGEX.exec(text);
  if (sos !== null) {
    const typeCode = sos[1] as SosTypeCode | undefined;
    if (typeCode === undefined || !(typeCode in SOS_TYPE_CODES)) return null;
    const category = SOS_TYPE_CODES[typeCode];
    const note = (sos[2] ?? '').trim();
    return {
      kind: 'SOS',
      category,
      typeCode,
      note: note.length > 0 ? note : null,
    };
  }

  const result = RESULT_SMS_REGEX.exec(text);
  if (result !== null) {
    const nums = result.slice(1, 7).map((n) => Number.parseInt(n, 10));
    if (nums.length !== 6 || nums.some((n) => !Number.isInteger(n) || n < 0)) {
      return null;
    }
    const [accredited, p1, p2, p3, others, rejected] = nums;
    if (
      accredited === undefined ||
      p1 === undefined ||
      p2 === undefined ||
      p3 === undefined ||
      others === undefined ||
      rejected === undefined
    ) {
      return null;
    }
    const valid = p1 + p2 + p3 + others;
    const authRaw = result[7];
    const auth = typeof authRaw === 'string' ? authRaw.toLowerCase() : null;
    const signed = auth !== null ? text.replace(/\s+[0-9a-fA-F]{6}$/, '') : text;
    return {
      kind: 'RESULT',
      accredited,
      rejected,
      valid,
      auth,
      signed,
      partyScores: {
        APC: p1,
        PDP: p2,
        NNPP: p3,
        LP: 0,
        OTHERS: others,
      },
    };
  }

  return null;
}

/** FR-2.4 — concise correction prompt for malformed strings. */
export const SMS_CORRECTION_PROMPT =
  'ERR: Send IN 20/XX/XX/XXX | SOS <TYPE> <note> | RES <acc> <p1> <p2> <p3> <others> <rej>';
