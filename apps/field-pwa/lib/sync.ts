/**
 * Outbox sync engine (PRD FR-1.4): drains the Dexie queue with exponential
 * backoff, drives the zero-ambiguity badge (App Flow §2.2), and exposes a
 * subscribeable snapshot for React via useSyncExternalStore.
 *
 * Badge states (App Flow §2.2 + FR-1.4):
 *   Online — Synced (Green) · N Saved Locally (Amber) · Syncing… ·
 *   Weak Signal — Tap to Send via SMS (Navy) · Confirmed by HQ (flash)
 */
import { db, saveReceipt, type OutboxItem, type OutboxKind } from './db';
import { api, putPresigned, ApiError } from './api';
import { readSession } from './session';

export type BadgeMode = 'synced' | 'pending' | 'syncing' | 'weak' | 'failed';

/** Compact view of a parked (failed) row for the outbox drawer (P1-3). */
export interface FailedItemInfo {
  id: string;
  kind: OutboxKind;
  ts: number;
  attempts: number;
  lastError?: string;
}

export interface SyncSnapshot {
  online: boolean;
  pending: number;
  failed: number;
  failedItems: FailedItemInfo[];
  syncing: boolean;
  weak: boolean;
  /** Transient "Confirmed by HQ" flash after a successful drain. */
  confirmed: boolean;
  mode: BadgeMode;
}

let snapshot: SyncSnapshot = {
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  pending: 0,
  failed: 0,
  failedItems: [],
  syncing: false,
  weak: false,
  confirmed: false,
  mode: 'synced',
};

const listeners = new Set<() => void>();
let started = false;
let running = false;
let networkFailures = 0;
let confirmedTimer: ReturnType<typeof setTimeout> | null = null;

function computeMode(): BadgeMode {
  if (snapshot.weak) return 'weak';
  if (snapshot.syncing) return 'syncing';
  if (snapshot.failed > 0) return 'failed';
  if (snapshot.pending > 0) return 'pending';
  return 'synced';
}

function emit(patch: Partial<SyncSnapshot>): void {
  snapshot = { ...snapshot, ...patch, mode: computeMode() };
  for (const listener of listeners) listener();
}

export function subscribeSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSyncSnapshot(): SyncSnapshot {
  return snapshot;
}

function flashConfirmed(): void {
  emit({ confirmed: true });
  if (confirmedTimer) clearTimeout(confirmedTimer);
  confirmedTimer = setTimeout(() => emit({ confirmed: false }), 2500);
}

/** FR-1.4 exponential backoff: 2s · 2^n capped at 5 min, ±1 s jitter. */
function backoffDelay(attempts: number): number {
  const base = Math.min(300_000, 2_000 * 2 ** Math.min(attempts, 8));
  return base + Math.floor(Math.random() * 1_000);
}

async function refreshCounts(): Promise<void> {
  const [pending, failedRows] = await Promise.all([
    db.outbox.where('state').anyOf('pending', 'syncing').count(),
    db.outbox.where('state').equals('failed').toArray(),
  ]);
  emit({
    pending,
    failed: failedRows.length,
    failedItems: failedRows.map((row) => ({
      id: row.id,
      kind: row.kind,
      ts: row.ts,
      attempts: row.attempts,
      ...(row.lastError !== undefined ? { lastError: row.lastError } : {}),
    })),
  });
}

async function uploadPendingMedia(item: OutboxItem): Promise<void> {
  const session = readSession();
  if (!session) throw new ApiError('No session', 401, 'NO_SESSION');
  const puCode = session.agent.assigned_pu.pu_code;

  if (item.kind === 'result' && !item.fileKey && item.blob) {
    const presign = await api<{ upload_url: string; file_key: string }>(
      '/api/v1/field/results/presign',
      { body: { pu_code: puCode, mime_type: item.blob.type || 'image/webp', purpose: 'ec8a' } },
    );
    await putPresigned(presign.upload_url, item.blob);
    item.fileKey = presign.file_key;
    await db.outbox.put(item); // persist so retries skip the upload
  }

  if (item.kind === 'sos') {
    if (!item.photoFileKey && item.photoBlob) {
      const presign = await api<{ upload_url: string; file_key: string }>(
        '/api/v1/field/results/presign',
        {
          body: {
            pu_code: puCode,
            mime_type: item.photoBlob.type || 'image/webp',
            purpose: 'sos_media',
          },
        },
      );
      await putPresigned(presign.upload_url, item.photoBlob);
      item.photoFileKey = presign.file_key;
      await db.outbox.put(item);
    }
    if (!item.audioFileKey && item.audioBlob) {
      const presign = await api<{ upload_url: string; file_key: string }>(
        '/api/v1/field/results/presign',
        {
          body: {
            pu_code: puCode,
            mime_type: item.audioBlob.type || 'audio/webm',
            purpose: 'sos_media',
          },
        },
      );
      await putPresigned(presign.upload_url, item.audioBlob);
      item.audioFileKey = presign.file_key;
      await db.outbox.put(item);
    }
  }
}

async function execute(item: OutboxItem): Promise<unknown> {
  await uploadPendingMedia(item);

  if (item.kind === 'status') {
    return api('/api/v1/field/status', {
      body: item.payload,
      idempotencyKey: item.id,
    });
  }

  if (item.kind === 'sos') {
    return api('/api/v1/field/sos', {
      body: {
        ...item.payload,
        photo_file_key: item.photoFileKey,
        audio_file_key: item.audioFileKey,
      },
      idempotencyKey: item.id,
    });
  }

  // result: figures + R2 key commit (server hashes + runs anomaly checks).
  // The response carries submission_id / SHA-256 / anomaly flags — saved as
  // the agent's receipt before the outbox row is dropped (P1-4).
  return api('/api/v1/field/results', {
    body: { ...item.payload, ec8a_file_key: item.fileKey },
    idempotencyKey: item.id,
  });
}

/** Turn a result-commit response into a durable local receipt (P1-4). */
async function persistResultReceipt(
  item: OutboxItem,
  response: unknown,
): Promise<void> {
  if (!response || typeof response !== 'object') return;
  const res = response as {
    submission_id?: unknown;
    ec8a_sha256?: unknown;
    anomaly_flags?: unknown;
    verification_status?: unknown;
  };
  if (typeof res.submission_id !== 'string') return;
  const payload = item.payload as {
    pu_code?: unknown;
    accredited_voters?: unknown;
    valid_votes?: unknown;
    rejected_votes?: unknown;
  };
  await saveReceipt({
    id: res.submission_id,
    kind: 'result',
    pu_code: typeof payload.pu_code === 'string' ? payload.pu_code : '',
    sha256: typeof res.ec8a_sha256 === 'string' ? res.ec8a_sha256 : null,
    anomaly_flags: Array.isArray(res.anomaly_flags)
      ? (res.anomaly_flags as string[])
      : [],
    verification_status:
      typeof res.verification_status === 'string'
        ? res.verification_status
        : 'SUBMITTED',
    figures: {
      accredited: Number(payload.accredited_voters ?? 0),
      valid: Number(payload.valid_votes ?? 0),
      rejected: Number(payload.rejected_votes ?? 0),
    },
    submitted_at: Date.now(),
  });
}

/** Drain due items oldest-first; one item at a time keeps order deterministic. */
export async function processOutbox(): Promise<void> {
  if (running) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    emit({ online: false });
    await refreshCounts();
    return;
  }
  running = true;
  emit({ online: true, syncing: true });
  let drained = 0;
  try {
    for (;;) {
      const now = Date.now();
      const due = await db.outbox
        .where('state')
        .equals('pending')
        .and((item) => item.nextAt <= now)
        .sortBy('ts');
      const item = due[0];
      if (!item) break;

      item.state = 'syncing';
      await db.outbox.put(item);
      try {
        const response = await execute(item);
        if (item.kind === 'result') {
          await persistResultReceipt(item, response).catch(() => undefined);
        }
        await db.outbox.delete(item.id);
        drained += 1;
        networkFailures = 0;
        emit({ weak: false });
      } catch (error) {
        const apiError =
          error instanceof ApiError
            ? error
            : new ApiError(String(error), 0, 'UNKNOWN', false);
        item.attempts += 1;
        if (apiError.network) {
          // Transient transport failure → backoff retry, maybe weak signal.
          item.state = 'pending';
          item.nextAt = Date.now() + backoffDelay(item.attempts);
          item.lastError = apiError.message;
          networkFailures += 1;
          if (networkFailures >= 2) emit({ weak: true });
        } else {
          // Server rejected the payload — retrying identical bytes cannot
          // succeed; park it for the agent to see (validation, expired
          // session after refresh failure, …).
          item.state = 'failed';
          item.lastError = `${apiError.code}: ${apiError.message}`;
        }
        await db.outbox.put(item);
        break;
      }
    }
  } finally {
    running = false;
    emit({ syncing: false });
    await refreshCounts();
    if (drained > 0) flashConfirmed();
  }
}

let kickTimer: ReturnType<typeof setTimeout> | null = null;
function kick(delayMs = 0): void {
  if (kickTimer) clearTimeout(kickTimer);
  kickTimer = setTimeout(() => void processOutbox(), delayMs);
}

/** Idempotent engine start — call from a client layout effect. */
export function startSyncEngine(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => {
    emit({ online: true, weak: false });
    kick(0);
  });
  window.addEventListener('offline', () => emit({ online: false }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') kick(0);
  });
  // Safety net: retry due items even without connectivity events.
  window.setInterval(() => kick(0), 15_000);
  void refreshCounts().then(() => kick(0));
}

/** Enqueue a write and immediately try to flush it (FR-1.4). */
export async function enqueueAndFlush(item: OutboxItem): Promise<void> {
  const { enqueue } = await import('./db');
  await enqueue(item);
  await refreshCounts();
  kick(250);
}

/** P1-3: put one parked row back into the drain (fresh backoff budget). */
export async function retryItem(id: string): Promise<void> {
  const item = await db.outbox.get(id);
  if (!item || item.state !== 'failed') return;
  item.state = 'pending';
  item.attempts = 0;
  item.nextAt = Date.now();
  await db.outbox.put(item);
  await refreshCounts();
  kick(0);
}

/** P1-3: retry every parked row at once (drawer "Retry all" button). */
export async function retryAllFailed(): Promise<number> {
  const rows = await db.outbox.where('state').equals('failed').toArray();
  for (const item of rows) {
    item.state = 'pending';
    item.attempts = 0;
    item.nextAt = Date.now();
    await db.outbox.put(item);
  }
  await refreshCounts();
  kick(0);
  return rows.length;
}

/**
 * P1-3: called after a fresh login/refresh — a new session removes the auth
 * cause (expired refresh token) that parked rows, so give them one more run.
 * Rows that fail for non-auth reasons simply park again with their error.
 */
export async function noteReauthenticated(): Promise<void> {
  await retryAllFailed();
}
