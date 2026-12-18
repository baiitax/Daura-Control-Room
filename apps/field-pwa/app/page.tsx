'use client';

/**
 * Field Agent Home (App Flow §3 screen 1): PU header + sync badge + EN/HA,
 * vertical milestone checklist with green checkmarks, fixed red SOS bar.
 * Every tap persists to Dexie first (FR-1.4) — works fully offline.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { readSession, clearSession, type Session } from '@/lib/session';
import { newClientEventId, latestReceipt, type Receipt } from '@/lib/db';
import {
  enqueueAndFlush,
  subscribeSync,
  getSyncSnapshot,
} from '@/lib/sync';
import { refreshReceiptFromServer } from '@/lib/receipts';
import { api } from '@/lib/api';
import { useT, useI18n, type StringKey } from '@/lib/i18n';
import { LangToggle } from '@/components/LangToggle';
import { SyncBadge } from '@/components/SyncBadge';
import { SosDrawer } from '@/components/SosDrawer';
import type { MilestoneEventType, PuStatusEventsResponse } from '@daura/shared-types';

const MILESTONES: { event: MilestoneEventType; labelKey: StringKey }[] = [
  { event: 'CHECK_IN', labelKey: 'checkIn' },
  { event: 'INEC_ARRIVED', labelKey: 'inecArrived' },
  { event: 'VOTING_STARTED', labelKey: 'votingStarted' },
  { event: 'TURNOUT_MIDDAY', labelKey: 'middayTurnout' },
  { event: 'COUNTING_STARTED', labelKey: 'countingStarted' },
];

const MILESTONE_STATE_KEY = 'daura.milestones';

type MilestoneMap = Partial<Record<MilestoneEventType, string>>; // event → ISO time

function readMilestones(): MilestoneMap {
  try {
    return JSON.parse(window.localStorage.getItem(MILESTONE_STATE_KEY) ?? '{}') as MilestoneMap;
  } catch {
    return {};
  }
}

function getGps(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          lat: Number(position.coords.latitude.toFixed(6)),
          lng: Number(position.coords.longitude.toFixed(6)),
        }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8_000, maximumAge: 60_000 },
    );
  });
}

export default function HomePage() {
  const router = useRouter();
  const t = useT();
  const { lang } = useI18n();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [milestones, setMilestones] = useState<MilestoneMap>({});
  const [resultDone, setResultDone] = useState(false);
  const [sosOpen, setSosOpen] = useState(false);
  const [middayOpen, setMiddayOpen] = useState(false);
  const [middayEstimate, setMiddayEstimate] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [busyEvent, setBusyEvent] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  useEffect(() => {
    const stored = readSession();
    if (!stored) {
      router.replace('/login');
      return;
    }
    setSession(stored);
    setMilestones(readMilestones());
    setResultDone(window.localStorage.getItem('daura.result.done') === '1');
    setReady(true);
  }, [router]);

  // P1-4 receipt: local first paint, then authoritative server state
  // (clerk verification + SHA) on mount, on every sync confirmation, and on
  // a 45 s refresh while the home screen stays open online.
  useEffect(() => {
    let alive = true;
    const load = () => {
      void latestReceipt().then((row) => {
        if (alive) setReceipt(row);
      });
    };
    const refresh = () => {
      if (!navigator.onLine) return;
      void refreshReceiptFromServer()
        .then(load)
        .catch(() => undefined);
    };
    load();
    refresh();
    let prevConfirmed = false;
    const unsubscribe = subscribeSync(() => {
      const snapshot = getSyncSnapshot();
      if (snapshot.confirmed && !prevConfirmed) {
        load();
        refresh();
      }
      prevConfirmed = snapshot.confirmed;
    });
    const interval = window.setInterval(refresh, 45_000);
    return () => {
      alive = false;
      unsubscribe();
      window.clearInterval(interval);
    };
  }, []);

  // P2-10: keep the screen awake while the agent is on the home screen
  // (outdoor election-day use); re-acquire on return, release on hide and
  // unmount. Unsupported/denied environments are recorded on <html> for
  // diagnostics (headless CI lands on "denied", real devices hold).
  useEffect(() => {
    if (!session) return;
    const doc = document.documentElement;
    let sentinel: WakeLockSentinel | null = null;
    let alive = true;

    async function acquire() {
      if (!('wakeLock' in navigator)) {
        doc.dataset.wakeLock = 'unsupported';
        return;
      }
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (!alive) {
          void lock.release().catch(() => undefined);
          return;
        }
        sentinel = lock;
        doc.dataset.wakeLock = 'held';
        lock.addEventListener('release', () => {
          if (doc.dataset.wakeLock === 'held') doc.dataset.wakeLock = 'released';
        });
      } catch {
        doc.dataset.wakeLock = 'denied';
      }
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') {
        void acquire();
      } else if (sentinel) {
        void sentinel.release().catch(() => undefined);
        sentinel = null;
      }
    }

    void acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisibility);
      void sentinel?.release().catch(() => undefined);
      delete doc.dataset.wakeLock;
    };
  }, [session]);

  // P2-13: on connect, union the server's pu_status_events into the
  // checklist. Local storage remains the source while offline; the server
  // fills any gap (a device rebind wipes localStorage — the ticks come
  // back from the server, and supervisors read the same rows).
  useEffect(() => {
    if (!ready || !session) return;
    let alive = true;
    const merge = () => {
      if (!navigator.onLine) return;
      void api<PuStatusEventsResponse>('/api/v1/field/status', {
        method: 'GET',
      })
        .then((data) => {
          if (!alive) return;
          const current = readMilestones();
          const merged = { ...current };
          for (const item of data.items) {
            if (!merged[item.event_type]) {
              merged[item.event_type] = item.server_timestamp;
            }
          }
          if (Object.keys(merged).length !== Object.keys(current).length) {
            window.localStorage.setItem(
              MILESTONE_STATE_KEY,
              JSON.stringify(merged),
            );
            setMilestones(merged);
          }
        })
        .catch(() => undefined);
    };
    merge();
    let prevConfirmed = false;
    const unsubscribe = subscribeSync(() => {
      const snapshot = getSyncSnapshot();
      if (snapshot.confirmed && !prevConfirmed) merge();
      prevConfirmed = snapshot.confirmed;
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [ready, session]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 2600);
  }, []);

  const recordMilestone = useCallback(
    (event: MilestoneEventType) => {
      const next = { ...readMilestones(), [event]: new Date().toISOString() };
      window.localStorage.setItem(MILESTONE_STATE_KEY, JSON.stringify(next));
      setMilestones(next);
    },
    [],
  );

  async function tapMilestone(entry: (typeof MILESTONES)[number], estimate?: number) {
    if (!session || busyEvent) return;
    if (entry.event === 'TURNOUT_MIDDAY' && estimate === undefined) {
      setMiddayOpen(true);
      return;
    }
    setBusyEvent(entry.event);
    try {
      const gps = await getGps();
      const id = newClientEventId();
      await enqueueAndFlush({
        id,
        kind: 'status',
        state: 'pending',
        payload: {
          client_event_id: id,
          pu_code: session.agent.assigned_pu.pu_code,
          event_type: entry.event,
          ...(estimate !== undefined ? { turnout_estimate: estimate } : {}),
          ...(gps ? { gps_lat: gps.lat, gps_lng: gps.lng } : {}),
          client_timestamp: new Date().toISOString(),
        },
        attempts: 0,
        nextAt: Date.now(),
        ts: Date.now(),
      });
      recordMilestone(entry.event);
      setMiddayOpen(false);
      setMiddayEstimate('');
      showToast(t('queuedOk'));
    } catch (error) {
      showToast((error as Error).message);
    } finally {
      setBusyEvent(null);
    }
  }

  function logout() {
    clearSession();
    router.replace('/login');
  }

  function statusLabel(status: string): string {
    switch (status) {
      case 'SUBMITTED':
        return t('statusSUBMITTED');
      case 'VERIFIED':
        return t('statusVERIFIED');
      case 'REJECTED_UNCLEAR':
        return t('statusREJECTED');
      case 'FLAGGED_DISPUTE':
        return t('statusFLAGGED');
      case 'SUPERSEDED':
        return t('statusSUPERSEDED');
      default:
        return status;
    }
  }

  function statusChipClass(status: string): string {
    switch (status) {
      case 'VERIFIED':
        return 'bg-[#0f4c3a] text-white';
      case 'REJECTED_UNCLEAR':
      case 'FLAGGED_DISPUTE':
        return 'bg-[#dc2626] text-white';
      case 'SUBMITTED':
        return 'bg-[#d97706] text-white';
      default:
        return 'bg-slate-500 text-white';
    }
  }

  function copyHash(value: string) {
    void navigator.clipboard
      .writeText(value)
      .then(() => showToast(t('copied')))
      .catch(() => showToast(t('copyHash')));
  }

  if (!ready || !session) {
    return (
      <main className="flex min-h-dvh items-center justify-center text-slate-600">
        …
      </main>
    );
  }

  const pu = session.agent.assigned_pu;

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col pb-32">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 px-4 pt-3 pb-3 backdrop-blur">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-lg font-extrabold text-[#0f172a]">
              {pu.pu_code}
            </p>
            <p className="truncate text-xs font-semibold text-slate-600">
              {pu.pu_name} · {pu.ward_name} · {pu.lga_name}
            </p>
          </div>
          <LangToggle />
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <SyncBadge />
          <button
            type="button"
            onClick={logout}
            className="text-xs font-semibold text-slate-600 underline"
          >
            {t('logout')}
          </button>
        </div>
      </header>

      {/* Checklist */}
      <section className="flex-1 px-4 py-4">
        <h2 className="mb-3 text-sm font-bold tracking-wide text-slate-700 uppercase">
          {t('checklistTitle')}
        </h2>
        <ul className="space-y-3">
          {MILESTONES.map((entry) => {
            const doneAt = milestones[entry.event];
            return (
              <li key={entry.event}>
                <button
                  type="button"
                  disabled={busyEvent !== null}
                  onClick={() => void tapMilestone(entry)}
                  className={`flex min-h-[64px] w-full items-center justify-between rounded-2xl border-2 px-4 text-left shadow-sm transition disabled:opacity-60 ${
                    doneAt
                      ? 'border-[#0f4c3a] bg-emerald-50'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <span
                    className={`text-base font-bold ${doneAt ? 'text-[#0f4c3a]' : 'text-[#0f172a]'}`}
                  >
                    {t(entry.labelKey)}
                  </span>
                  {doneAt ? (
                    <span className="flex items-center gap-2 text-xs font-semibold text-[#0f4c3a]">
                      ✓ {new Date(doneAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  ) : (
                    <span className="text-xs font-semibold text-slate-500">
                      {busyEvent === entry.event ? '…' : '○'}
                    </span>
                  )}
                </button>
              </li>
            );
          })}

          {/* Result step */}
          <li>
            <button
              type="button"
              onClick={() => router.push('/result')}
              className={`flex min-h-[64px] w-full items-center justify-between rounded-2xl border-2 px-4 text-left shadow-sm transition ${
                resultDone
                  ? 'border-[#0f4c3a] bg-emerald-50'
                  : 'border-[#d97706] bg-amber-50'
              }`}
            >
              <span
                className={`text-base font-bold ${resultDone ? 'text-[#0f4c3a]' : 'text-[#92400e]'}`}
              >
                {t('submitResult')}
              </span>
              <span
                className={`text-xs font-semibold ${resultDone ? 'text-[#0f4c3a]' : 'text-[#d97706]'}`}
              >
                {resultDone ? `✓ ${t('resultDone')}` : t('resultPending')}
              </span>
            </button>
          </li>
        </ul>

        {/* Submission receipt (P1-4): delivery proof + clerk state + flags */}
        {receipt && (
          <div
            data-testid="receipt"
            className="mt-4 rounded-2xl border-2 border-[#0f4c3a] bg-emerald-50 p-4 shadow-sm"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-extrabold text-[#0f4c3a]">
                ✓ {t('receiptTitle')}
              </p>
              <span
                className={`rounded-full px-2.5 py-1 text-[11px] font-extrabold ${statusChipClass(receipt.verification_status)}`}
              >
                {statusLabel(receipt.verification_status)}
              </span>
            </div>
            <p className="mt-1 text-xs font-semibold text-slate-600">
              {receipt.pu_code} ·{' '}
              {new Date(receipt.submitted_at).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </p>
            <p className="mt-1 text-sm font-bold text-[#0f172a]">
              {receipt.figures.accredited} {t('accredited')} ·{' '}
              {receipt.figures.valid} {t('validVotes')} ·{' '}
              {receipt.figures.rejected} {t('rejected')}
            </p>
            {receipt.sha256 && (
              <button
                type="button"
                onClick={() => copyHash(receipt.sha256!)}
                className="mt-2 w-full rounded-lg border border-emerald-200 bg-white/80 px-3 py-2 text-left text-xs font-bold text-slate-700"
              >
                SHA-256 {receipt.sha256.slice(0, 16)}…{receipt.sha256.slice(-6)}{' '}
                <span className="text-[#0f4c3a] underline">
                  {t('copyHash')}
                </span>
              </button>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {receipt.anomaly_flags.length === 0 ? (
                <span className="text-xs font-bold text-[#0f4c3a]">
                  {t('receiptNoFlags')}
                </span>
              ) : (
                receipt.anomaly_flags.map((flag) => (
                  <span
                    key={flag}
                    className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-extrabold text-[#92400e]"
                  >
                    {flag}
                  </span>
                ))
              )}
            </div>
          </div>
        )}

        {toast && (
          <p
            aria-live="polite"
            className="mt-4 rounded-xl bg-[#0f2942] px-4 py-3 text-center text-sm font-semibold text-white"
          >
            {toast}
          </p>
        )}
      </section>

      {/* Fixed SOS bar */}
      <div className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-md px-4 pb-4">
        <button
          type="button"
          onClick={() => setSosOpen(true)}
          className="min-h-[60px] w-full rounded-2xl bg-[#dc2626] text-lg font-extrabold tracking-wide text-white shadow-lg active:scale-[0.99]"
        >
          {t('sosBar')}
        </button>
      </div>

      {/* Midday estimate prompt */}
      {middayOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          role="dialog"
          aria-modal="true"
          onClick={() => setMiddayOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 className="text-base font-bold text-[#0f172a]">{t('middayPrompt')}</h3>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              value={middayEstimate}
              onChange={(event) => setMiddayEstimate(event.target.value)}
              autoFocus
              className="mt-3 min-h-[56px] w-full rounded-xl border border-slate-300 px-3 text-xl text-[#0f172a]"
            />
            <div className="mt-4 flex gap-3">
              <button
                type="button"
                onClick={() => setMiddayOpen(false)}
                className="min-h-[52px] flex-1 rounded-xl border border-slate-300 font-bold text-slate-700"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={middayEstimate === ''}
                onClick={() => {
                  const estimate = Number(middayEstimate);
                  if (Number.isFinite(estimate) && estimate >= 0) {
                    void tapMilestone(MILESTONES[3]!, estimate);
                  }
                }}
                className="min-h-[52px] flex-1 rounded-xl bg-[#0f4c3a] font-bold text-white disabled:opacity-40"
              >
                {t('save')}
              </button>
            </div>
          </div>
        </div>
      )}

      <SosDrawer open={sosOpen} onClose={() => setSosOpen(false)} />
      <span className="sr-only">{lang}</span>
    </main>
  );
}
