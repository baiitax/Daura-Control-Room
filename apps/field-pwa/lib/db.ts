/**
 * Dexie IndexedDB outbox (PRD FR-1.4) — every field write persists locally
 * the instant the agent taps it, then a background engine syncs with
 * exponential backoff. Blobs (compressed EC8A, SOS photo/voice) live in the
 * same row so a dead-zone device can hold a full day of evidence.
 */
import Dexie, { type Table } from 'dexie';

export type OutboxKind = 'status' | 'sos' | 'result';
export type OutboxState = 'pending' | 'syncing' | 'done' | 'failed';

export interface OutboxItem {
  /** client_event_id (UUID) — the server-side idempotency key (invariant I-5). */
  id: string;
  kind: OutboxKind;
  state: OutboxState;
  /** Request body exactly as it will be POSTed (minus server-added fields). */
  payload: Record<string, unknown>;
  /** Bytes waiting to be uploaded (EC8A photo / SOS media). */
  blob?: Blob;
  /** SOS media may carry a photo and a voice note. */
  photoBlob?: Blob;
  audioBlob?: Blob;
  /** Set once presign+PUT succeeded — retries then skip straight to commit. */
  fileKey?: string;
  photoFileKey?: string;
  audioFileKey?: string;
  attempts: number;
  /** Epoch ms before which this row must not be retried (backoff). */
  nextAt: number;
  lastError?: string;
  ts: number;
}

/**
 * Delivery receipt for a committed Form EC8A (PWA P1-4): written from the
 * commit response (SHA-256 + anomaly flags + verification state) just before
 * the outbox row is deleted, then kept fresh from GET /field/submissions/mine.
 */
export interface Receipt {
  /** submission_id from the server — primary key. */
  id: string;
  kind: 'result';
  pu_code: string;
  channel?: 'PWA' | 'SMS' | 'USSD';
  sha256: string | null;
  anomaly_flags: string[];
  verification_status: string;
  clerk_notes?: string | null;
  geofence_warning?: boolean;
  figures: { accredited: number; valid: number; rejected: number };
  /** Epoch ms of the submission (local commit time or server_timestamp). */
  submitted_at: number;
}

class DauraPwaDb extends Dexie {
  outbox!: Table<OutboxItem, string>;
  receipts!: Table<Receipt, string>;

  constructor() {
    super('daura-command-pwa');
    this.version(1).stores({
      outbox: 'id, state, kind, nextAt, ts',
    });
    this.version(2).stores({
      outbox: 'id, state, kind, nextAt, ts',
      receipts: 'id, submitted_at',
    });
  }
}

export const db = new DauraPwaDb();

export function newClientEventId(): string {
  return crypto.randomUUID();
}

export async function enqueue(item: OutboxItem): Promise<void> {
  await db.outbox.put(item);
}

export async function pendingCount(): Promise<number> {
  return db.outbox.where('state').anyOf('pending', 'syncing').count();
}

/** Persist a commit receipt; keeps the newest 10 rows only (P1-4). */
export async function saveReceipt(receipt: Receipt): Promise<void> {
  await db.receipts.put(receipt);
  const all = await db.receipts.orderBy('submitted_at').reverse().toArray();
  const stale = all.slice(10).map((row) => row.id);
  if (stale.length > 0) await db.receipts.bulkDelete(stale);
}

export async function latestReceipt(): Promise<Receipt | null> {
  const receipt = await db.receipts.orderBy('submitted_at').last();
  return receipt ?? null;
}

/**
 * Newest result row still waiting on the wire (P2-11): the weak-signal
 * badge prefills `RES …` from these figures instead of a bare `IN <pu>`
 * when the agent's unsent payload is a result, not a check-in.
 */
export async function latestUnsentResult(): Promise<OutboxItem | null> {
  const rows = await db.outbox
    .where('kind')
    .equals('result')
    .and(
      (item) =>
        item.state === 'pending' ||
        item.state === 'syncing' ||
        item.state === 'failed',
    )
    .sortBy('ts');
  return rows.at(-1) ?? null;
}
