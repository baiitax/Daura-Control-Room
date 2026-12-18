'use client';

import { useState } from 'react';
/**
 * Zero-ambiguity sync indicator (App Flow §2.2): pinned banner cycling
 * Green synced / Amber saved / Syncing / Navy weak-signal, plus the
 * transient "Confirmed by HQ" flash (FR-1.4).
 */
import { useSyncExternalStore } from 'react';
import { getSyncSnapshot, subscribeSync, processOutbox } from '@/lib/sync';
import { useT } from '@/lib/i18n';
import { openSmsComposer, buildCheckInSms, buildResSmsFromPayload } from '@/lib/sms';
import { readSession } from '@/lib/session';
import { latestUnsentResult } from '@/lib/db';
import { OutboxDrawer } from '@/components/OutboxDrawer';

const MODE_STYLES: Record<string, string> = {
  synced: 'bg-[#0f4c3a] text-white',
  pending: 'bg-[#d97706] text-white',
  syncing: 'bg-[#0f2942] text-white',
  weak: 'bg-[#0f2942] text-white',
  failed: 'bg-[#dc2626] text-white',
};

export function SyncBadge() {
  const sync = useSyncExternalStore(subscribeSync, getSyncSnapshot, getSyncSnapshot);
  const t = useT();
  const [outboxOpen, setOutboxOpen] = useState(false);

  const label = sync.confirmed
    ? t('confirmed')
    : sync.mode === 'syncing'
      ? t('syncSyncing')
      : sync.mode === 'weak'
        ? t('syncWeak')
        : sync.mode === 'failed'
          ? t('syncFailed', sync.failed)
          : sync.mode === 'pending'
            ? t('syncPending', sync.pending)
            : t('syncSynced');

  const isWeak = !sync.confirmed && sync.mode === 'weak';

  return (
    <>
    <button
      type="button"
      onClick={() => {
        if (sync.mode === 'failed' || sync.failed > 0) {
          // P1-3: a red badge opens the outbox drawer — never a silent no-op.
          setOutboxOpen(true);
          return;
        }
        if (isWeak) {
          const session = readSession();
          if (session) {
            // P2-11: prefill from what is actually stuck — a pending
            // result becomes RES …, otherwise the plain IN check-in.
            void latestUnsentResult().then(async (row) => {
              const body = row
                ? await buildResSmsFromPayload(
                    row.payload,
                    session.agent.sms_secret,
                  )
                : buildCheckInSms(session.agent.assigned_pu.pu_code);
              document.documentElement.dataset.weakSms = body;
              openSmsComposer(body);
            });
          }
        } else {
          void processOutbox();
        }
      }}
      className={`min-h-[40px] rounded-full px-3 py-1.5 text-xs font-semibold shadow-sm transition ${MODE_STYLES[sync.mode] ?? MODE_STYLES.synced}`}
      aria-live="polite"
    >
      {label}
    </button>
    <OutboxDrawer open={outboxOpen} onClose={() => setOutboxOpen(false)} />
    </>
  );
}
