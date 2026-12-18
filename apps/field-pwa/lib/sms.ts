/**
 * SMS failover prefill (App Flow §1.1 — "Tap Send via SMS to pre-fill
 * coded GSM message"). Composes the exact PRD FR-2.2 grammar the gateway
 * parses: RES <acc> <p1> <p2> <p3> <others> <rej> (LP folds into others).
 */

export interface ResultFigures {
  accredited: number;
  valid: number;
  rejected: number;
  apc: number;
  pdp: number;
  nnpp: number;
  lp: number;
  others: number;
}

/**
 * SEC-05 (red-team): msgAuth = HMAC-SHA256(sms_secret, <body-without-auth>)[0:6].
 * crypto.subtle is async, so the RES builders return a Promise. Without a
 * secret the message goes out unsigned — the gateway rejects it fail-closed
 * (the secret always arrives with the login response).
 */
async function msgAuth(signed: string, secret: string | null | undefined): Promise<string> {
  if (!secret) return '';
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(signed)));
  return Array.from(mac.slice(0, 3))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildResSms(
  figures: ResultFigures,
  smsSecret?: string | null,
): Promise<string> {
  const others = figures.lp + figures.others;
  const signed = [
    'RES',
    figures.accredited,
    figures.apc,
    figures.pdp,
    figures.nnpp,
    others,
    figures.rejected,
  ].join(' ');
  const auth = await msgAuth(signed, smsSecret);
  return auth ? `${signed} ${auth}` : signed;
}

export function buildCheckInSms(puCode: string): string {
  return `IN ${puCode}`;
}

/**
 * P2-11: compose `RES …` straight from an unsent outbox payload (the
 * weak-signal tap must prefill whatever is actually stuck, not always IN).
 */
export async function buildResSmsFromPayload(
  payload: Record<string, unknown>,
  smsSecret?: string | null,
): Promise<string> {
  const scores = (payload.party_scores ?? {}) as Record<string, unknown>;
  const n = (value: unknown): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0;
  };
  return buildResSms(
    {
      accredited: n(payload.accredited_voters),
      valid: n(payload.valid_votes),
      rejected: n(payload.rejected_votes),
      apc: n(scores.APC),
      pdp: n(scores.PDP),
      nnpp: n(scores.NNPP),
      lp: n(scores.LP),
      others: n(scores.OTHERS),
    },
    smsSecret,
  );
}

/** Opens the device SMS composer with the coded message pre-filled. */
export function openSmsComposer(body: string): void {
  const uri = `sms:?&body=${encodeURIComponent(body)}`;
  window.location.href = uri;
}
