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

/** Opens the device SMS composer with the coded message pre-filled. */
export function openSmsComposer(body: string): void {
  const uri = `sms:?&body=${encodeURIComponent(body)}`;
  window.location.href = uri;
}
