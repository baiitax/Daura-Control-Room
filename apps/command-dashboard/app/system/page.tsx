'use client';

/**
 * System Health — service liveness + key counts for the ops desk (P4 review).
 * Backed by GET /api/v1/dashboard/system (exec:dashboard): measured
 * Postgres/Redis/storage round-trips, IReV worker freshness (newest snapshot),
 * process uptime and live row counts. Auto-refreshes every 15 s.
 */
import { useCallback, useEffect, useState } from 'react';
import type { DashboardSystem } from '@daura/shared-types';
import { api } from '@/lib/api';

function Light({ ok }: { ok: boolean }) {
  return (
    <span
      className={`inline-block h-3 w-3 rounded-full ${
        ok ? 'bg-[#10b981] shadow-[0_0_8px_#10b981]' : 'bg-[#ef4444] shadow-[0_0_8px_#ef4444]'
      }`}
    />
  );
}

function fmtAge(seconds: number | null, empty = 'no snapshots'): string {
  if (seconds === null) return empty;
  if (seconds < 90) return `${seconds}s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86_400)} d ago`;
}

export default function SystemPage() {
  const [system, setSystem] = useState<DashboardSystem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);

  const refresh = useCallback(() => {
    api<DashboardSystem>('/api/v1/dashboard/system')
      .then((data) => {
        setSystem(data);
        setFetchedAt(new Date());
        setError(null);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    refresh();
    const interval = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(interval);
  }, [refresh]);

  const checks = system
    ? [
        { name: 'PostgreSQL', ok: system.checks.postgres.ok, ms: system.checks.postgres.latency_ms, note: 'primary datastore' },
        { name: 'Redis', ok: system.checks.redis.ok, ms: system.checks.redis.latency_ms, note: 'cache · idempotency · sockets' },
        { name: 'Object storage', ok: system.checks.storage.ok, ms: system.checks.storage.latency_ms, note: 'EC8A + IReV private bucket' },
        {
          name: 'IReV worker',
          ok: system.irev_worker.ok,
          ms: null,
          note: system.irev_worker.last_poll_age_s !== null
            ? `last poll ${fmtAge(system.irev_worker.last_poll_age_s, 'never')}`
            : `no heartbeat · snapshot ${fmtAge(system.irev_worker.last_snapshot_age_s)}`,
        },
      ]
    : [];

  const uptime = system ? system.uptime_s : null;
  const uptimeLabel =
    uptime === null
      ? '—'
      : uptime < 3600
        ? `${Math.floor(uptime / 60)}m ${uptime % 60}s`
        : `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m`;

  const counts = system?.counts ?? null;
  const countCards = counts
    ? [
        { label: 'Registered users', value: counts.users.toLocaleString(), hint: `${counts.agents.toLocaleString()} PU agents` },
        { label: 'Polling units', value: counts.polling_units.toLocaleString(), hint: 'zone register' },
        { label: 'Submissions today', value: counts.submissions_today.toLocaleString(), hint: 'EC8A uploads' },
        { label: 'Open incidents', value: counts.incidents_open.toLocaleString(), hint: 'awaiting resolve' },
        { label: 'Open discrepancies', value: counts.open_discrepancies.toLocaleString(), hint: 'awaiting adjudication' },
        { label: 'IReV snapshots', value: counts.snapshots.toLocaleString(), hint: 'append-only archive' },
        { label: 'Audit rows', value: counts.audit_rows.toLocaleString(), hint: 'append-only trail' },
        { label: 'cmd-api uptime', value: uptimeLabel, hint: 'since process start' },
      ]
    : [];

  const allOk = system
    ? Object.values(system.checks).every((c) => c.ok) && system.irev_worker.ok
    : false;

  return (
    <div className="mx-auto max-w-[1400px] p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold tracking-[0.2em] text-[#d97706] uppercase">
            Operations
          </p>
          <h1 className="text-2xl font-extrabold tracking-tight">
            System health
          </h1>
        </div>
        <div className="flex items-center gap-3 text-xs text-white/45">
          {system && (
            <span
              className={`rounded-full px-3 py-1.5 font-black tracking-wider uppercase ${
                allOk
                  ? 'bg-[#10b981]/20 text-[#6ee7b7]'
                  : 'bg-[#dc2626]/20 text-[#fca5a5]'
              }`}
            >
              {allOk ? 'All systems nominal' : 'Attention required'}
            </span>
          )}
          {fetchedAt && <span>refreshed {fetchedAt.toLocaleTimeString()}</span>}
        </div>
      </div>

      {error && (
        <p className="mt-4 rounded-lg bg-[#dc2626]/20 px-4 py-2 text-sm font-semibold text-[#fca5a5]">
          {error}
        </p>
      )}

      {/* Service checks */}
      <section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {(system ? checks : Array.from({ length: 4 }, () => null)).map(
          (check, i) => (
            <div
              key={check?.name ?? i}
              className="rounded-2xl border border-white/10 bg-white/5 p-4"
            >
              {check ? (
                <>
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-bold text-white/80">
                      {check.name}
                    </p>
                    <Light ok={check.ok} />
                  </div>
                  <p className="mt-2 text-2xl font-extrabold tabular-nums">
                    {check.ok ? 'UP' : 'DOWN'}
                    {check.ms !== null && check.ok && (
                      <span className="ml-2 text-sm font-bold text-white/40">
                        {check.ms} ms
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-white/40">{check.note}</p>
                </>
              ) : (
                <div className="animate-pulse space-y-2">
                  <div className="h-4 w-24 rounded bg-white/10" />
                  <div className="h-8 w-16 rounded bg-white/10" />
                </div>
              )}
            </div>
          ),
        )}
      </section>

      {/* Counts */}
      <section className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {(system && countCards ? countCards : Array.from({ length: 8 }, () => null)).map(
          (card, i) => (
            <div
              key={card?.label ?? i}
              className="rounded-xl border border-white/10 bg-white/5 px-4 py-3.5"
            >
              {card ? (
                <>
                  <p className="text-[10px] font-bold tracking-wider text-white/50 uppercase">
                    {card.label}
                  </p>
                  <p className="mt-0.5 text-2xl font-extrabold tabular-nums">
                    {card.value}
                  </p>
                  <p className="text-[10px] text-white/40">{card.hint}</p>
                </>
              ) : (
                <div className="animate-pulse space-y-2">
                  <div className="h-3 w-20 rounded bg-white/10" />
                  <div className="h-6 w-14 rounded bg-white/10" />
                </div>
              )}
            </div>
          ),
        )}
      </section>

      <p className="mt-5 text-center text-[11px] text-white/30">
        Auto-refresh 15 s · checks are measured round-trips (not guesses) ·
        worker heartbeat = irev:heartbeat written per poll (ok ≤180 s)
      </p>
    </div>
  );
}
