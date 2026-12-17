'use client';

/**
 * LGA Drill-down — deep view for one LGA (map click target, P4 review).
 * Reached from the wall/video-wall map or the LGA chips; keeps a 12-LGA
 * switcher. Server-scoped via ?lga_code= (LGA_CMD can only ever receive
 * its own slice — the API enforces that).
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  DashboardAnalytics,
  DashboardKpis,
  DashboardSummary,
} from '@daura/shared-types';
import { api } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import { Icon } from '@/components/icons';
import { ProgressBar } from '@/components/ProgressBar';

const STATUS_COLOR: Record<string, string> = {
  GREEN: '#10b981',
  AMBER: '#f59e0b',
  RED: '#ef4444',
};

const PARTY_COLOR: Record<string, string> = {
  APC: '#10b981',
  PDP: '#38bdf8',
  NNPP: '#f59e0b',
  LP: '#a855f7',
  OTHERS: '#94a3b8',
};

export default function LgaPage() {
  const router = useRouter();
  const [code, setCode] = useState<string | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [kpis, setKpis] = useState<DashboardKpis | null>(null);
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Read ?code= without useSearchParams (no Suspense dependency).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('code');
    setCode(q);
  }, []);

  // Default to the first LGA once the zone summary arrives.
  useEffect(() => {
    if (!code && summary && summary.lgas.length > 0) {
      setCode(summary.lgas[0]?.lga_code ?? null);
    }
  }, [code, summary]);

  const refresh = useCallback(() => {
    const zone = api<DashboardSummary>('/api/v1/dashboard/summary');
    if (!code) {
      zone
        .then((s) => {
          setSummary(s);
          setError(null);
        })
        .catch((e) => setError((e as Error).message));
      return;
    }
    const qs = `?lga_code=${encodeURIComponent(code)}`;
    Promise.all([
      zone,
      api<DashboardKpis>(`/api/v1/dashboard/kpis${qs}`),
      api<DashboardAnalytics>(`/api/v1/dashboard/analytics${qs}`),
    ])
      .then(([s, k, a]) => {
        setSummary(s);
        setKpis(k);
        setAnalytics(a);
        setError(null);
      })
      .catch((e) => setError((e as Error).message));
  }, [code]);

  useEffect(() => {
    refresh();
    const interval = window.setInterval(refresh, 15_000);
    const socket = getSocket();
    const onPush = () => refresh();
    socket.on('pvt:updated', onPush);
    socket.on('irev:discrepancy', onPush);
    socket.on('irev:resolved', onPush);
    return () => {
      window.clearInterval(interval);
      socket.off('pvt:updated', onPush);
      socket.off('irev:discrepancy', onPush);
      socket.off('irev:resolved', onPush);
    };
  }, [refresh]);

  const select = (next: string) => {
    setCode(next);
    router.replace(`/lga?code=${encodeURIComponent(next)}`);
  };

  const lga = summary?.lgas.find((row) => row.lga_code === code) ?? null;
  const wards = analytics?.wards ?? [];
  const party = analytics?.party_tally ?? [];
  const partyMax = Math.max(1, ...party.map((p) => p.votes));
  const readiness = analytics?.readiness_by_lga[0] ?? null;
  const hourData = analytics?.submissions.by_hour ?? [];
  const anomalies = analytics?.anomalies ?? [];
  const verification = (analytics?.submissions.verification ?? []).filter(
    (v) => v.status !== 'SUPERSEDED',
  );
  const verifyTotal = verification.reduce((n, v) => n + v.count, 0);

  return (
    <div className="mx-auto max-w-[1600px] p-5">
      {/* Header + switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="rounded-lg border border-white/15 p-2 text-white/60 transition hover:bg-white/10 hover:text-white"
            title="Back to wall"
          >
            <Icon name="back" className="h-4 w-4" />
          </Link>
          <div>
            <p className="text-[11px] font-bold tracking-[0.2em] text-[#d97706] uppercase">
              LGA Drill-down
            </p>
            <h1 className="text-2xl font-extrabold tracking-tight">
              {lga ? lga.lga_name : 'Select an LGA'}
              {lga && (
                <span className="ml-2 text-base font-bold text-white/40">
                  {lga.lga_code}
                </span>
              )}
            </h1>
          </div>
          {lga && (
            <span
              className="rounded-full px-3 py-1 text-xs font-black tracking-wider uppercase"
              style={{
                backgroundColor: `${STATUS_COLOR[lga.status] ?? '#64748b'}33`,
                color: STATUS_COLOR[lga.status] ?? '#94a3b8',
              }}
            >
              {lga.status}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(summary?.lgas ?? []).map((row) => (
            <button
              key={row.lga_code}
              type="button"
              onClick={() => select(row.lga_code)}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-bold transition ${
                row.lga_code === code
                  ? 'border-[#d97706] bg-[#d97706]/20 text-white'
                  : 'border-white/10 bg-white/5 text-white/55 hover:border-white/40 hover:text-white'
              }`}
            >
              <span
                className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle"
                style={{
                  backgroundColor: STATUS_COLOR[row.status] ?? '#64748b',
                }}
              />
              {row.lga_name}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="mt-4 rounded-lg bg-[#dc2626]/20 px-4 py-2 text-sm font-semibold text-[#fca5a5]">
          {error}
        </p>
      )}

      {!lga && !error && (
        <p className="mt-16 text-center text-white/40">Loading zone…</p>
      )}

      {lga && (
        <>
          {/* KPI cards with progress */}
          <section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                PU reporting
              </p>
              <p className="mt-1 text-3xl font-extrabold tabular-nums">
                {lga.pUs_reporting}
                <span className="text-lg text-white/40">/{lga.pUs_total}</span>
              </p>
              <div className="mt-2">
                <ProgressBar
                  pct={lga.coverage_pct}
                  target={100}
                  height="h-1.5"
                  label="Coverage"
                />
              </div>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                IReV coverage
              </p>
              <p className="mt-1 text-3xl font-extrabold tabular-nums">
                {lga.irev_pus}
                <span className="text-lg text-white/40">/{lga.pUs_total}</span>
              </p>
              <div className="mt-2">
                <ProgressBar
                  pct={lga.irev_coverage_pct}
                  target={100}
                  height="h-1.5"
                  label="Synced"
                />
              </div>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                Verified PVT vs IReV
              </p>
              <p className="mt-1 text-3xl font-extrabold tabular-nums text-[#10b981]">
                {lga.pvt_verified_votes.toLocaleString()}
              </p>
              <p className="text-xs text-white/45">
                IReV {lga.irev_votes.toLocaleString()} · variance{' '}
                <strong
                  className={
                    lga.variance === 0 ? 'text-white/70' : 'text-[#f59e0b]'
                  }
                >
                  {lga.variance.toLocaleString()}
                </strong>
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                Readiness ≤08:30 · today
              </p>
              <p className="mt-1 text-3xl font-extrabold tabular-nums">
                {kpis ? `${kpis.morning_readiness.before_0830_pct}%` : '—'}
              </p>
              <div className="mt-2">
                <ProgressBar
                  pct={kpis?.morning_readiness.before_0830_pct ?? 0}
                  target={90}
                  height="h-1.5"
                  label={`${
                    kpis?.morning_readiness.checked_in ?? 0
                  }/${
                    kpis?.morning_readiness.deployed ?? 0
                  } agents`}
                />
              </div>
            </div>
          </section>

          {/* Main grid */}
          <section className="mt-4 grid gap-4 xl:grid-cols-3">
            {/* Wards */}
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-2">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
                  Wards · {wards.length}
                </h2>
                <span className="text-[11px] text-white/40">
                  reporting · verified
                </span>
              </div>
              <div className="mt-3 max-h-[360px] overflow-y-auto pr-1">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-[#0f2942] text-[11px] tracking-wider text-white/45 uppercase">
                    <tr>
                      <th className="pb-2 text-left">Ward</th>
                      <th className="pb-2 text-left">Code</th>
                      <th className="pb-2 w-48 text-left">Reporting</th>
                      <th className="pb-2 text-right">Verified</th>
                    </tr>
                  </thead>
                  <tbody>
                    {wards.length === 0 && (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-white/30">
                          No wards in scope
                        </td>
                      </tr>
                    )}
                    {wards.map((w) => (
                      <tr
                        key={w.ward_code}
                        className="border-t border-white/5"
                      >
                        <td className="py-2 font-bold text-white/85">
                          {w.ward_name}
                        </td>
                        <td className="py-2 text-white/45">{w.ward_code}</td>
                        <td className="py-2 pr-4">
                          <ProgressBar
                            pct={
                              w.pus_total === 0
                                ? 0
                                : (w.pus_reporting / w.pus_total) * 100
                            }
                            height="h-1.5"
                            label={`${w.pus_reporting}/${w.pus_total} PUs`}
                          />
                        </td>
                        <td className="py-2 text-right font-bold tabular-nums text-[#10b981]">
                          {w.verified}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Party tally */}
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
                Verified party split
              </h2>
              <div className="mt-3 space-y-3">
                {party.length === 0 && (
                  <p className="py-8 text-center text-sm text-white/30">
                    No verified tallies yet
                  </p>
                )}
                {party.map((p) => (
                  <div key={p.party}>
                    <div className="mb-1 flex items-baseline justify-between text-xs">
                      <span className="font-bold text-white/75">{p.party}</span>
                      <span className="font-black tabular-nums text-white/90">
                        {p.votes.toLocaleString()}
                      </span>
                    </div>
                    <div className="h-2.5 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full transition-[width] duration-700"
                        style={{
                          width: `${(p.votes / partyMax) * 100}%`,
                          backgroundColor: PARTY_COLOR[p.party] ?? '#64748b',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
              {verifyTotal > 0 && (
                <p className="mt-4 border-t border-white/10 pt-3 text-[11px] text-white/45">
                  {verification
                    .map((v) => `${v.status.replaceAll('_', ' ')} ${v.count}`)
                    .join(' · ')}
                </p>
              )}
            </div>
          </section>

          <section className="mt-4 grid gap-4 xl:grid-cols-3">
            {/* Hourly velocity */}
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-2">
              <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
                Submission velocity · today
              </h2>
              <div className="mt-3 h-52">
                {hourData.length === 0 ? (
                  <p className="flex h-full items-center justify-center text-sm text-white/30">
                    No submissions yet today
                  </p>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={hourData}>
                      <defs>
                        <linearGradient id="lgaPwa" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.9} />
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0.15} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#ffffff14" />
                      <XAxis
                        dataKey="hour"
                        tick={{ fill: '#94a3b8', fontSize: 10 }}
                        axisLine={{ stroke: '#ffffff22' }}
                      />
                      <YAxis
                        tick={{ fill: '#94a3b8', fontSize: 10 }}
                        axisLine={{ stroke: '#ffffff22' }}
                        width={34}
                      />
                      <Tooltip
                        contentStyle={{
                          background: '#0f2942',
                          border: '1px solid #ffffff33',
                          borderRadius: 8,
                          color: '#f8fafc',
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="pwa"
                        stackId="1"
                        stroke="#10b981"
                        fill="url(#lgaPwa)"
                      />
                      <Area
                        type="monotone"
                        dataKey="sms"
                        stackId="1"
                        stroke="#d97706"
                        fill="#d9770655"
                      />
                      <Area
                        type="monotone"
                        dataKey="ussd"
                        stackId="1"
                        stroke="#38bdf8"
                        fill="#38bdf855"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            {/* Anomalies */}
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
                Anomaly flags
              </h2>
              <div className="mt-3 h-52">
                {anomalies.length === 0 ? (
                  <p className="flex h-full items-center justify-center text-sm text-[#10b981]">
                    ✓ No anomalies flagged
                  </p>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={anomalies} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#ffffff14" />
                      <XAxis
                        type="number"
                        allowDecimals={false}
                        tick={{ fill: '#94a3b8', fontSize: 10 }}
                        axisLine={{ stroke: '#ffffff22' }}
                      />
                      <YAxis
                        type="category"
                        dataKey="flag"
                        tick={{ fill: '#cbd5e1', fontSize: 9 }}
                        axisLine={{ stroke: '#ffffff22' }}
                        width={110}
                      />
                      <Tooltip
                        contentStyle={{
                          background: '#0f2942',
                          border: '1px solid #ffffff33',
                          borderRadius: 8,
                          color: '#f8fafc',
                        }}
                      />
                      <Bar dataKey="count" fill="#f59e0b" radius={[0, 6, 6, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </section>

          {/* Readiness + EC8A KPI strip */}
          <section className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                Agents checked in
              </p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums">
                {kpis?.morning_readiness.checked_in ?? '—'}
                <span className="text-base text-white/40">
                  /{kpis?.morning_readiness.deployed ?? '—'}
                </span>
              </p>
              {readiness && (
                <p className="text-[11px] text-white/40">
                  GPS-gated · target90% before 08:30
                </p>
              )}
            </div>
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                EC8A ≤20 min
              </p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums">
                {kpis ? `${kpis.ec8a_transmission.pct}%` : '—'}
              </p>
              <p className="text-[11px] text-white/40">
                {kpis?.ec8a_transmission.within_20min ?? 0}/
                {kpis?.ec8a_transmission.total_counting_pus ?? 0} counting PUs
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                Submissions
              </p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums">
                {analytics?.submissions.total ?? '—'}
              </p>
              <p className="text-[11px] text-white/40">
                {analytics
                  ? analytics.submissions.by_channel
                      .filter((c) => c.count > 0)
                      .map((c) => `${c.channel} ${c.count}`)
                      .join(' · ') || 'no channels yet'
                  : '…'}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                Geofence warnings
              </p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums">
                {analytics?.submissions.geofence_warnings ?? '—'}
              </p>
              <p className="text-[11px] text-white/40">
                EC8A captured &gt;500 m from PU
              </p>
            </div>
          </section>
        </>
      )}

      <p className="mt-5 text-center text-[11px] text-white/30">
        Auto-refresh 15 s · server-scoped {code ? `?lga_code=${code}` : ''} ·
        LGA_CMD only ever receives its own slice
      </p>
    </div>
  );
}
