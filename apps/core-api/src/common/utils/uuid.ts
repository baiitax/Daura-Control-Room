/**
 * Deterministic UUIDv5 helpers — idempotent identity for inbound SMS/USSD
 * messages (a retried webhook with the same provider message id must map to
 * the same client_event_id, giving DB-level idempotency for free).
 */

import { createHash } from 'node:crypto';

const NAMESPACE = Buffer.from(
  'daura-command-inec-2026-0001-0000-000000000000',
  'utf8',
);

function sha1(data: Buffer): Buffer {
  return createHash('sha1').update(data).digest();
}

/** RFC 4122 UUIDv5 (name-based, SHA-1). */
export function uuidV5(name: string, namespace: Buffer = NAMESPACE): string {
  const hash = sha1(Buffer.concat([namespace, Buffer.from(name, 'utf8')]));
  hash[6] = (hash[6]! & 0x0f) | 0x50; // version 5
  hash[8] = (hash[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = hash.toString('hex', 0, 16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Deterministic client_event_id for one inbound SMS/USSD submission. */
export function webhookEventId(providerMessageId: string): string {
  return uuidV5(`sms:${providerMessageId}`);
}

export function ussdEventId(sessionId: string, action: string): string {
  return uuidV5(`ussd:${sessionId}:${action}`);
}
