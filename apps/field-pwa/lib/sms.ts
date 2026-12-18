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

export function buildResSms(figures: ResultFigures): string {
  const others = figures.lp + figures.others;
  return [
    'RES',
    figures.accredited,
    figures.apc,
    figures.pdp,
    figures.nnpp,
    others,
    figures.rejected,
  ].join(' ');
}

export function buildCheckInSms(puCode: string): string {
  return `IN ${puCode}`;
}

/**
 * P2-11: compose `RES …` straight from an unsent outbox payload (the
 * weak-signal tap must prefill whatever is actually stuck, not always IN).
 */
export function buildResSmsFromPayload(payload: Record<string, unknown>): string {
  const scores = (payload.party_scores ?? {}) as Record<string, unknown>;
  const n = (value: unknown): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0;
  };
  return buildResSms({
    accredited: n(payload.accredited_voters),
    valid: n(payload.valid_votes),
    rejected: n(payload.rejected_votes),
    apc: n(scores.APC),
    pdp: n(scores.PDP),
    nnpp: n(scores.NNPP),
    lp: n(scores.LP),
    others: n(scores.OTHERS),
  });
}

/** Opens the device SMS composer with the coded message pre-filled. */
export function openSmsComposer(body: string): void {
  const uri = `sms:?&body=${encodeURIComponent(body)}`;
  window.location.href = uri;
}
