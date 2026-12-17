/**
 * Server-side receipt refresh (PWA P1-4): pulls the agent's own-PU
 * submissions from GET /api/v1/field/submissions/mine and upserts them into
 * the local `receipts` table so the home card can show the clerk's live
 * verification state (SUBMITTED → VERIFIED / REJECTED_UNCLEAR …) and the
 * authoritative SHA-256. Silent no-op while offline — the locally saved
 * receipt stays visible until the next successful refresh.
 */
import { api } from './api';
import { db, type Receipt } from './db';
import type { MySubmissionsResponse } from '@daura/shared-types';

export async function refreshReceiptFromServer(): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  const res = await api<MySubmissionsResponse>(
    '/api/v1/field/submissions/mine',
    { method: 'GET' },
  );
  const items = res.items ?? [];
  if (items.length === 0) return;
  const rows: Receipt[] = items.slice(0, 10).map((sub) => ({
    id: sub.submission_id,
    kind: 'result' as const,
    pu_code: sub.pu_code,
    channel: sub.channel,
    sha256: sub.ec8a_sha256,
    anomaly_flags: sub.anomaly_flags,
    verification_status: sub.verification_status,
    clerk_notes: sub.clerk_notes,
    geofence_warning: sub.geofence_warning,
    figures: {
      accredited: sub.accredited_voters,
      valid: sub.valid_votes,
      rejected: sub.rejected_votes,
    },
    submitted_at: Date.parse(sub.server_timestamp),
  }));
  await db.receipts.bulkPut(rows);
  // Keep only the newest 10 (same policy as saveReceipt).
  const all = await db.receipts.orderBy('submitted_at').reverse().toArray();
  const stale = all.slice(10).map((row) => row.id);
  if (stale.length > 0) await db.receipts.bulkDelete(stale);
}
