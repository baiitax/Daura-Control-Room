'use client';

/**
 * Outbox drawer (PWA P1-3): the red badge opens this sheet instead of a
 * no-op drain — every parked row with its kind, enqueue time and server
 * error, per-row Retry plus Retry-all. Rows re-enter the normal exponential
 * backoff drain; auth-caused rows also auto-reset on the next login.
 */
import { useSyncExternalStore } from 'react';
import {
  subscribeSync,
  getSyncSnapshot,
  retryItem,
  retryAllFailed,
} from '@/lib/sync';
import { useT, useI18n } from '@/lib/i18n';

export function OutboxDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const { lang } = useI18n();
  const sync = useSyncExternalStore(subscribeSync, getSyncSnapshot, getSyncSnapshot);

  if (!open) return null;

  const failed = sync.failedItems;

  function kindLabel(kind: string): string {
    if (kind === 'result') return t('kindResult');
    if (kind === 'sos') return t('kindSos');
    return t('kindStatus');
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-label={t('outboxTitle')}
      onClick={onClose}
    >
      <div
        className="max-h-[78vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 pb-8 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-slate-300" />
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-extrabold text-[#0f172a]">
            {t('outboxTitle')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-3 text-sm font-bold text-slate-500 underline"
          >
            {t('close')}
          </button>
        </div>
        {sync.pending > 0 && (
          <p className="mt-1 text-xs font-semibold text-[#d97706]">
            {t('outboxPendingNote', sync.pending)}
          </p>
        )}

        <ul className="mt-3 space-y-3">
          {failed.map((item) => (
            <li
              key={item.id}
              className="rounded-2xl border-2 border-red-200 bg-red-50 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-extrabold text-[#dc2626]">
                  {kindLabel(item.kind)}
                </span>
                <span className="text-xs font-semibold text-slate-500">
                  {new Date(item.ts).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              {item.lastError && (
                <p className="mt-1 break-words text-xs font-bold text-[#b91c1c]">
                  {t('errLabel')}: {item.lastError}
                </p>
              )}
              <button
                type="button"
                onClick={() => void retryItem(item.id)}
                className="mt-2 min-h-[48px] w-full rounded-xl bg-[#0f2942] text-sm font-extrabold text-white active:scale-[0.99]"
              >
                {t('retryOne')}
              </button>
            </li>
          ))}
          {failed.length === 0 && (
            <li className="rounded-2xl bg-emerald-50 p-4 text-center text-sm font-bold text-[#0f4c3a]">
              {t('outboxEmpty')}
            </li>
          )}
        </ul>

        {failed.length > 1 && (
          <button
            type="button"
            onClick={() => void retryAllFailed()}
            className="mt-4 min-h-[56px] w-full rounded-xl bg-[#d97706] text-base font-extrabold text-white active:scale-[0.99]"
          >
            {t('retryAll')}
          </button>
        )}
        <span className="sr-only">{lang}</span>
      </div>
    </div>
  );
}
