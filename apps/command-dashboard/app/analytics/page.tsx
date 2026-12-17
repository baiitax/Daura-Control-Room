'use client';

/**
 * Analytics — full chart gallery for the situation room (P4 review add-on).
 * Velocity × channel, verification stack, channel mix, anomaly breakdown,
 * incident response, per-LGA readiness, verified party share. LGA_CMD receives
 * its own slice from the API.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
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
import { ProgressBar } from '@/components/ProgressBar';

const VERIFY_COLORS: Record<string, string> = {
  VERIFIED: '#10b981',
  SUBMITTED: '#f59e0b',
  REJECTED_UNCLEAR: '#ef4444',
  FLAGGED_DISPUTE: '#a855f7',
  SUPERSEDED: '#64748b',
};

const CHANNEL_COLORS: Record<string, string> = {
  PWA: '#10b981',
  SMS: '#d97706',
  USSD: '#38bdf8',
};

const PARTY_COLOR: Record<string, string> = {
  APC: '#10b981',
  PDP: '#38bdf8',
  NNPP: '#f59e0b',
  LP: '#a855f7',
  OTHERS: '#94a3b8',
};

const tooltipStyle = {
  background: '#0f2942',
  border: '1px solid #ffffff33',
  borderRadius: 8,
  color: '#f8fafc',
} as const;

export default function AnalyticsPage() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [kpis, setKpis] = useState<DashboardKpis | null>(null);
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    Promise.all([
      api<DashboardSummary>('/api/v1/dashboard/summary').catch(() => null),
      api<DashboardKpis>('/api/v1/dashboard/kpis').catch(() => null),
      api<DashboardAnalytics>('/api/v1/dashboard/analytics'),
    ])
      .then(([s, k, a]) => {
        setSummary(s);
        setKpis(k);
        setAnalytics(a);
        setError(null);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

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

  const hourData = analytics?.submissions.by_hour ?? [];
  const verifyData = (analytics?.submissions.verification ?? [])
    .filter((v) => v.status !== 'SUPERSEDED')
    .map((v) => ({ name: v.status, value: v.count }));
  const channelData = (analytics?.submissions.by_channel ?? []).filter(
    (c) => c.count > 0,
  );
  const anomalies = analytics?.anomalies ?? [];
  const categories = analytics?.incidents.by_category ?? [];
  const readiness = analytics?.readiness_by_lga ?? [];
  const party = analytics?.party_tally ?? [];
  const partyMax = Math.max(1, ...party.map((p) => p.votes));
  const incident = analytics?.incidents;

  const chips = [
    {
      label: 'EC8A submitted',
      value: analytics ? analytics.submissions.total.toLocaleString() : '—',
      hint: analytics
        ? `${analytics.submissions.reporting_pct}% PU reporting`
        : undefined,
    },
    {
      label: 'Verified',
      value: analytics ? `${analytics.submissions.verified_pct}%` : '—',
      hint: 'clerk-verified of submitted',
    },
    {
      label: 'Geofence warnings',
      value: analytics ? String(analytics.submissions.geofence_warnings) : '—',
      hint: 'EC8A > 500 m from PU',
    },
    {
      label: 'Open incidents',
      value: analytics ? String(analytics.incidents.open) : '—',
      hint:
        (analytics?.incidents.critical_open ?? 0) > 0
          ? `${analytics?.incidents.critical_open} critical`
          : 'no criticals open',
    },
    {
      label: 'Median dispatch',
      value:
        incident?.median_dispatch_min != null
          ? `${incident.median_dispatch_min.toFixed(0)} min`
          : '—',
      hint: 'open → dispatched',
    },
    {
      label: 'Median resolve',
      value:
        incident?.median_resolve_min != null
          ? `${incident.median_resolve_min.toFixed(0)} min`
          : '—',
      hint: 'open → resolved',
    },
    {
      label: 'IReV coverage',
      value: analytics ? `${analytics.irev_coverage.pct}%` : '—',
      hint: analytics
        ? `${analytics.irev_coverage.synced}/${analytics.irev_coverage.total} PUs`
        : undefined,
    },
    {
      label: 'Readiness ≤08:30',
      value: kpis ? `${kpis.morning_readiness.before_0830_pct}%` : '—',
      hint: 'zone morning check-in',
    },
  ];

  return (
    <div className="mx-auto max-w-[1600px] p-5">
      <div className="flex items-baseline justify-between">
        <div>
          <p className="text-[11px] font-bold tracking-[0.2em] text-[#d97706] uppercase">
            Zone analytics
          </p>
          <h1 className="text-2xl font-extrabold tracking-tight">
            Charts & telemetry
          </h1>
        </div>
        <p className="text-[11px] text-white/40">
          {summary
            ? `zone · generated ${new Date(
                analytics?.generated_at ?? summary.generated_at,
              ).toLocaleTimeString()}`
            : 'loading…'}
        </p>
      </div>

      {error && (
        <p className="mt-4 rounded-lg bg-[#dc2626]/20 px-4 py-2 text-sm font-semibold text-[#fca5a5]">
          {error}
        </p>
      )}

      {/* Stat chips */}
      <section className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        {chips.map((chip) => (
          <div
            key={chip.label}
            className="rounded-xl border border-white/10 bg-white/5 px-4 py-3"
          >
            <p className="text-[10px] font-bold tracking-wider text-white/50 uppercase">
              {chip.label}
            </p>
            <p className="mt-0.5 text-2xl font-extrabold tabular-nums">
              {chip.value}
            </p>
            {chip.hint && (
              <p className="text-[10px] text-white/40">{chip.hint}</p>
            )}
          </div>
        ))}
      </section>

      {/* Row: velocity | verification+channel | party */}
      <section className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
              Submission velocity · today
            </h2>
            <div className="flex gap-2 text-[10px] font-bold">
              <span className="text-[#10b981]">■ PWA</span>
              <span className="text-[#d97706]">■ SMS</span>
              <span className="text-[#38bdf8]">■ USSD</span>
            </div>
          </div>
          <div className="mt-3 h-56">
            {hourData.length === 0 ? (
              <p className="flex h-full items-center justify-center text-sm text-white/30">
                No submissions yet today
              </p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={hourData}>
                  <defs>
                    <linearGradient id="aPwa" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.9} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.15} />
                    </linearGradient>
                    <linearGradient id="aSms" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#d97706" stopOpacity={0.9} />
                      <stop offset="95%" stopColor="#d97706" stopOpacity={0.15} />
                    </linearGradient>
                    <linearGradient id="aUssd" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.9} />
                      <stop offset="95%" stopColor="#38bdf8" stopOpacity={0.15} />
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
                  <Tooltip contentStyle={tooltipStyle} />
                  <Area
                    type="monotone"
                    dataKey="pwa"
                    stackId="1"
                    stroke="#10b981"
                    fill="url(#aPwa)"
                  />
                  <Area
                    type="monotone"
                    dataKey="sms"
                    stackId="1"
                    stroke="#d97706"
                    fill="url(#aSms)"
                  />
                  <Area
                    type="monotone"
                    dataKey="ussd"
                    stackId="1"
                    stroke="#38bdf8"
                    fill="url(#aUssd)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Verification stack · channel mix
          </h2>
          <div className="mt-3 grid h-56 grid-cols-2 gap-3">
            <div className="min-h-0">
              {verifyData.length === 0 ? (
                <p className="flex h-full items-center justify-center text-xs text-white/30">
                  no data
                </p>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={verifyData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius="55%"
                      outerRadius="85%"
                      paddingAngle={2}
                    >
                      {verifyData.map((v) => (
                        <Cell
                          key={v.name}
                          fill={VERIFY_COLORS[v.name] ?? '#64748b'}
                        />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </div>
            <div className="flex flex-col justify-center gap-2 text-xs">
              {verifyData.map((v) => (
                <div key={v.name} className="flex items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{
                      backgroundColor: VERIFY_COLORS[v.name] ?? '#64748b',
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate text-white/60">
                    {v.name.replaceAll('_', ' ')}
                  </span>
                  <strong className="tabular-nums text-white/85">
                    {v.value}
                  </strong>
                </div>
              ))}
              <div className="mt-1 border-t border-white/10 pt-2">
                <p className="text-[10px] tracking-wider text-white/40 uppercase">
                  Channel mix
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {channelData.map((c) => (
                    <span
                      key={c.channel}
                      className="rounded px-1.5 py-0.5 text-[10px] font-bold"
                      style={{
                        backgroundColor: `${
                          CHANNEL_COLORS[c.channel] ?? '#64748b'
                        }33`,
                        color: CHANNEL_COLORS[c.channel] ?? '#94a3b8',
                      }}
                    >
                      {c.channel} {c.count.toLocaleString()}
                    </span>
                  ))}
                  {channelData.length === 0 && (
                    <span className="text-white/30">none yet</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Verified party share
          </h2>
          <div className="mt-4 space-y-3.5">
            {party.length === 0 && (
              <p className="py-10 text-center text-sm text-white/30">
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
        </div>
      </section>

      {/* Row: anomalies | incident response | readiness */}
      <section className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
              Anomaly flags · auto checks
            </h2>
            <span className="text-[11px] font-bold text-white/45">
              {anomalies.reduce((n, a) => n + a.count, 0)} total
            </span>
          </div>
          <div className="mt-3 h-56">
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
                    width={126}
                  />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Bar dataKey="count" fill="#f59e0b" radius={[0, 6, 6, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Incident response
          </h2>
          <div className="mt-3 grid grid-cols-4 gap-2 text-center">
            {[
              { l: 'Open', v: incident?.open ?? 0, c: '#f59e0b' },
              { l: 'Critical', v: incident?.critical_open ?? 0, c: '#ef4444' },
              {
                l: 'Dispatch',
                v:
                  incident?.median_dispatch_min != null
                    ? `${incident.median_dispatch_min.toFixed(0)}m`
                    : '—',
                c: '#38bdf8',
              },
              {
                l: 'Resolve',
                v:
                  incident?.median_resolve_min != null
                    ? `${incident.median_resolve_min.toFixed(0)}m`
                    : '—',
                c: '#10b981',
              },
            ].map((s) => (
              <div key={s.l} className="rounded-lg bg-white/5 py-2.5">
                <p
                  className="text-xl font-black tabular-nums"
                  style={{ color: s.c }}
                >
                  {s.v}
                </p>
                <p className="text-[10px] text-white/45">{s.l}</p>
              </div>
            ))}
          </div>
          <div className="mt-4 space-y-2">
            {categories.length === 0 && (
              <p className="py-6 text-center text-sm text-white/30">
                No incidents raised
              </p>
            )}
            {categories.map((c) => {
              const max = Math.max(1, ...categories.map((x) => x.count));
              return (
                <div key={c.category}>
                  <div className="mb-1 flex items-baseline justify-between text-xs">
                    <span className="text-white/65">
                      {c.category.replaceAll('_', ' ')}
                    </span>
                    <strong className="tabular-nums text-white/85">
                      {c.count}
                    </strong>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-[#dc2626]"
                      style={{ width: `${(c.count / max) * 100}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Morning readiness by LGA · GPS ≤08:30
          </h2>
          <div className="mt-3 grid max-h-[300px] grid-cols-1 content-start gap-2.5 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-1">
            {readiness.length === 0 && (
              <p className="py-6 text-center text-sm text-white/30">
                Loading readiness…
              </p>
            )}
            {readiness.map((r) => (
              <ProgressBar
                key={r.lga_code}
                pct={r.pct}
                target={90}
                height="h-1.5"
                label={`${r.lga_name} (${r.checked_in}/${r.deployed})`}
              />
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
