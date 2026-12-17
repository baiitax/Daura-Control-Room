'use client';

/**
 * Video Wall — big-screen TV board for the situation room (P4 review add-on).
 * Full-viewport grid: hero stats with progress bars, 12-LGA map, dual-tally,
 * hourly submission velocity, per-LGA readiness bars, verification donut +
 * channel mix, anomaly breakdown, incident stats and a camera-feed wall
 * (config-driven via NEXT_PUBLIC_FEED_URLS — honest NO SIGNAL when unset).
 * Auto-refreshes every 10 s and instantly on socket push.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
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
import { LgaMap } from '@/components/LgaMap';
import { ProgressBar } from '@/components/ProgressBar';

const VERIFY_COLORS: Record<string, string> = {
  VERIFIED: '#10b981',
  SUBMITTED: '#f59e0b',
  REJECTED_UNCLEAR: '#ef4444',
  FLAGGED_DISPUTE: '#a855f7',
  SUPERSEDED: '#64748b',
};

const CHANNEL_COLORS: Record<string, string> = {
  PWA: '#0f4c3a',
  SMS: '#d97706',
  USSD: '#38bdf8',
};

const FEED_URLS = (process.env.NEXT_PUBLIC_FEED_URLS ?? '')
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean);

function panel(title: string, extra?: string) {
  return (
    <div className={`mb-2 flex items-center justify-between ${extra ?? ''}`}>
      <h2 className="text-[11px] font-bold tracking-[0.18em] text-white/55 uppercase">
        {title}
      </h2>
    </div>
  );
}

export default function VideoWallPage() {
  const router = useRouter();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [kpis, setKpis] = useState<DashboardKpis | null>(null);
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [ticker, setTicker] = useState<
    { id: string; time: string; text: string; severity: string }[]
  >([]);
  const [clock, setClock] = useState(() => new Date());
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    Promise.all([
      api<DashboardSummary>('/api/v1/dashboard/summary'),
      api<DashboardKpis>('/api/v1/dashboard/kpis'),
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
    const interval = window.setInterval(refresh, 10_000);
    const clockTimer = window.setInterval(() => setClock(new Date()), 1_000);
    const socket = getSocket();
    const onPush = () => refresh();
    const onIncident = (payload: {
      id?: string;
      category?: string;
      severity?: string;
      lga_code?: string;
      status?: string;
    }) => {
      if (!payload.id) return;
      setTicker((cur) =>
        [
          {
            id: payload.id!,
            time: new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
            text: `${(payload.category ?? 'INCIDENT').replaceAll('_', ' ')} · ${
              payload.lga_code ?? '—'
            } · ${payload.status ?? 'OPEN'}`,
            severity: payload.severity ?? 'MEDIUM',
          },
          ...cur,
        ].slice(0, 12),
      );
      refresh();
    };
    socket.on('pvt:updated', onPush);
    socket.on('irev:discrepancy', onPush);
    socket.on('incident:created', onIncident);
    socket.on('incident:updated', onIncident);
    return () => {
      window.clearInterval(interval);
      window.clearInterval(clockTimer);
      socket.off('pvt:updated', onPush);
      socket.off('irev:discrepancy', onPush);
      socket.off('incident:created', onIncident);
      socket.off('incident:updated', onIncident);
    };
  }, [refresh]);

  const zone = summary?.zone;
  const reportingPct = zone
    ? Math.round((zone.pUs_reporting / Math.max(1, zone.pUs_total)) * 100)
    : 0;

  const hero = [
    {
      label: 'PU reporting',
      value: zone ? `${zone.pUs_reporting}/${zone.pUs_total}` : '—',
      pct: reportingPct,
      target: 100,
    },
    {
      label: 'Readiness ≤08:30',
      value: kpis ? `${kpis.morning_readiness.before_0830_pct}%` : '—',
      pct: kpis?.morning_readiness.before_0830_pct ?? 0,
      target: 90,
    },
    {
      label: 'EC8A ≤20 min',
      value: kpis ? `${kpis.ec8a_transmission.pct}%` : '—',
      pct: kpis?.ec8a_transmission.pct ?? 0,
      target: 95,
    },
    {
      label: 'Clerk verified',
      value: analytics ? `${analytics.submissions.verified_pct}%` : '—',
      pct: analytics?.submissions.verified_pct ?? 0,
      target: 100,
    },
    {
      label: 'IReV coverage',
      value: analytics ? `${analytics.irev_coverage.pct}%` : '—',
      pct: analytics?.irev_coverage.pct ?? 0,
      target: 100,
    },
    {
      label: 'Active incidents',
      value: zone ? String(zone.active_incidents) : '—',
      pct: Math.min(100, (zone?.active_incidents ?? 0) * 10),
      tone: (zone?.active_incidents ?? 0) > 0 ? ('bad' as const) : ('good' as const),
    },
  ];

  const tallyData = summary
    ? [
        { name: 'Field PVT', votes: summary.pvt_vs_irev.pvt_total, fill: '#10b981' },
        { name: 'IReV', votes: summary.pvt_vs_irev.irev_total, fill: '#d97706' },
      ]
    : [];

  const partyData = (summary?.party_tally ?? []).slice(0, 5).map((p) => ({
    name: p.party,
    votes: p.votes,
  }));

  const hourData = analytics?.submissions.by_hour ?? [];
  const anomalyData = analytics?.anomalies ?? [];
  const verifyData = (analytics?.submissions.verification ?? [])
    .filter((v) => v.status !== 'SUPERSEDED')
    .map((v) => ({ name: v.status, value: v.count }));
  const channelData = (analytics?.submissions.by_channel ?? []).filter(
    (c) => c.count > 0,
  );
  const categoryData = analytics?.incidents.by_category ?? [];
  const readiness = analytics?.readiness_by_lga ?? [];
  const incident = analytics?.incidents;

  const maxAnomaly = useMemo(
    () => Math.max(1, ...anomalyData.map((a) => a.count)),
    [anomalyData],
  );

  return (
    <div className="flex flex-col gap-3 p-3 xl:grid xl:h-full xl:grid-rows-[auto_minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)] xl:overflow-hidden">
      {error && (
        <p className="rounded-lg bg-[#dc2626]/20 px-4 py-1.5 text-sm font-semibold text-[#fca5a5]">
          {error} — retrying…
        </p>
      )}

      {/* ── Title bar ─────────────────────────────────────────────── */}
      <header className="flex shrink-0 items-center justify-between rounded-xl border border-white/10 bg-white/5 px-5 py-2.5">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-2 text-xs font-black tracking-[0.25em] text-[#d97706] uppercase">
            <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-[#10b981]" />
            Live
          </span>
          <h1 className="text-xl font-extrabold tracking-tight">
            Daura Zone · Video Wall
          </h1>
          <span className="hidden text-xs text-white/40 lg:inline">
            Katsina North · 12 LGAs · 128 wards · 1,984 PUs
          </span>
        </div>
        <div className="flex items-center gap-5 text-right">
          <div className="hidden text-xs text-white/40 sm:block">
            <p>Open incidents</p>
            <p className="text-lg font-extrabold tabular-nums text-white/80">
              {incident?.open ?? '—'}
              {(incident?.critical_open ?? 0) > 0 && (
                <span className="ml-1.5 text-sm font-black text-[#ef4444]">
                  {incident?.critical_open ?? 0} CRIT
                </span>
              )}
            </p>
          </div>
          <div className="hidden text-xs text-white/40 md:block">
            <p>Median dispatch</p>
            <p className="text-lg font-extrabold tabular-nums text-white/80">
              {incident?.median_dispatch_min != null
                ? `${incident.median_dispatch_min.toFixed(0)} min`
                : '—'}
            </p>
          </div>
          <div>
            <p className="text-3xl font-black tabular-nums tracking-tight">
              {clock.toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })}
            </p>
            <p className="text-[11px] text-white/40">
              {clock.toLocaleDateString(undefined, {
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}
            </p>
          </div>
        </div>
      </header>

      {/* ── Row 1: hero stats | map | tally ───────────────────────── */}
      <div className="grid min-h-0 gap-3 xl:grid-cols-12">
        {/* Hero stats with progress bars */}
        <section className="overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-3">
          {panel('Zone vital signs')}
          <div className="grid max-h-full gap-2.5 overflow-y-auto pr-1">
            {hero.map((h) => (
              <div key={h.label}>
                <div className="flex items-baseline justify-between">
                  <span className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
                    {h.label}
                  </span>
                  <span className="text-xl font-black tabular-nums">
                    {h.value}
                  </span>
                </div>
                <div className="mt-1.5">
                  <ProgressBar
                    pct={h.pct}
                    target={'target' in h ? h.target : undefined}
                    tone={h.tone}
                    height="h-1.5"
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 text-center text-[11px]">
            <div className="rounded-lg bg-white/5 py-2">
              <p className="font-black tabular-nums text-lg text-white/85">
                {analytics?.submissions.total ?? '—'}
              </p>
              <p className="text-white/45">EC8A submitted</p>
            </div>
            <div className="rounded-lg bg-white/5 py-2">
              <p className="font-black tabular-nums text-lg text-white/85">
                {zone?.agents_active ?? '—'}
              </p>
              <p className="text-white/45">Agents checked in</p>
            </div>
            <div className="rounded-lg bg-white/5 py-2">
              <p className="font-black tabular-nums text-lg text-white/85">
                {analytics?.submissions.geofence_warnings ?? '—'}
              </p>
              <p className="text-white/45">Geofence warnings</p>
            </div>
            <div className="rounded-lg bg-white/5 py-2">
              <p className="font-black tabular-nums text-lg text-white/85">
                {incident?.median_resolve_min != null
                  ? `${incident.median_resolve_min.toFixed(0)}m`
                  : '—'}
              </p>
              <p className="text-white/45">Median resolve</p>
            </div>
          </div>
        </section>

        {/* Map */}
        <section className="flex min-h-[320px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-5">
          <div className="flex items-center justify-between">
            {panel('Daura Zone · 12 LGA status')}
            <div className="flex gap-3 text-[10px] font-bold">
              <span className="text-[#10b981]">● Complete</span>
              <span className="text-[#f59e0b]">● Pending</span>
              <span className="text-[#ef4444]">● Discrepancy</span>
            </div>
          </div>
          <div className="min-h-0 flex-1">
            <LgaMap
              lgas={summary?.lgas ?? []}
              onSelect={(code) => router.push(`/lga?code=${encodeURIComponent(code)}`)}
            />
          </div>
          <div className="mt-2 grid grid-cols-6 gap-1 text-[10px]">
            {(summary?.lgas ?? []).map((lga) => (
              <div
                key={lga.lga_code}
                className="rounded border border-white/10 bg-[#0a1f33] px-1.5 py-1"
              >
                <span
                  className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle"
                  style={{
                    backgroundColor:
                      lga.status === 'GREEN'
                        ? '#10b981'
                        : lga.status === 'AMBER'
                          ? '#f59e0b'
                          : '#ef4444',
                  }}
                />
                <strong>{lga.lga_code.replace('20/', '')}</strong>{' '}
                <span className="text-white/50">
                  {lga.pUs_reporting}/{lga.pUs_total}
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* Dual tally + parties */}
        <section className="flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-4">
          {panel('Dual-Tally · PVT vs IReV')}
          <p className="text-xs text-white/40">
            variance{' '}
            <strong className="text-white/75">
              {(summary?.pvt_vs_irev.variance ?? 0).toLocaleString()}
            </strong>{' '}
            votes
          </p>
          <div className="mt-2 h-36 min-h-0 flex-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={tallyData} barCategoryGap="30%">
                <CartesianGrid strokeDasharray="3 3" stroke="#ffffff14" />
                <XAxis
                  dataKey="name"
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  axisLine={{ stroke: '#ffffff22' }}
                />
                <YAxis
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  axisLine={{ stroke: '#ffffff22' }}
                  width={62}
                />
                <Tooltip
                  contentStyle={{
                    background: '#0f2942',
                    border: '1px solid #ffffff33',
                    borderRadius: 8,
                    color: '#f8fafc',
                  }}
                  formatter={(v) => [Number(v).toLocaleString(), 'votes']}
                />
                <Bar dataKey="votes" radius={[6, 6, 0, 0]}>
                  {tallyData.map((e) => (
                    <Cell key={e.name} fill={e.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 grid grid-cols-5 gap-1 text-center text-[10px]">
            {partyData.map((p) => (
              <div key={p.name} className="rounded bg-white/5 py-1.5">
                <p className="font-bold text-white/85">{p.name}</p>
                <p className="tabular-nums text-white/55">
                  {p.votes.toLocaleString()}
                </p>
              </div>
            ))}
            {partyData.length === 0 && (
              <p className="col-span-5 py-3 text-center text-white/30">
                Awaiting verified tallies
              </p>
            )}
          </div>
        </section>
      </div>

      {/* ── Row 2: velocity | readiness | donut+channel ───────────── */}
      <div className="grid min-h-0 gap-3 xl:grid-cols-12">
        {/* Hourly velocity */}
        <section className="flex min-h-[220px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-4">
          <div className="flex items-center justify-between">
            {panel('Submission velocity · today')}
            <div className="flex gap-2 text-[10px] font-bold">
              <span className="text-[#10b981]">■ PWA</span>
              <span className="text-[#d97706]">■ SMS</span>
              <span className="text-[#38bdf8]">■ USSD</span>
            </div>
          </div>
          <div className="min-h-0 flex-1">
            {hourData.length === 0 ? (
              <p className="flex h-full items-center justify-center text-sm text-white/30">
                No submissions yet today
              </p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={hourData}>
                  <defs>
                    <linearGradient id="gPwa" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.9} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.2} />
                    </linearGradient>
                    <linearGradient id="gSms" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#d97706" stopOpacity={0.9} />
                      <stop offset="95%" stopColor="#d97706" stopOpacity={0.2} />
                    </linearGradient>
                    <linearGradient id="gUssd" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.9} />
                      <stop offset="95%" stopColor="#38bdf8" stopOpacity={0.2} />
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
                    fill="url(#gPwa)"
                  />
                  <Area
                    type="monotone"
                    dataKey="sms"
                    stackId="1"
                    stroke="#d97706"
                    fill="url(#gSms)"
                  />
                  <Area
                    type="monotone"
                    dataKey="ussd"
                    stackId="1"
                    stroke="#38bdf8"
                    fill="url(#gUssd)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        {/* Readiness per LGA */}
        <section className="flex min-h-[220px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-4">
          {panel('Morning readiness by LGA · GPS ≤08:30')}
          <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-x-4 gap-y-2 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-1">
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
        </section>

        {/* Verification donut + channel mix */}
        <section className="flex min-h-[220px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-4">
          {panel('Verification stack · channel mix')}
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-2">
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
                    <Tooltip
                      contentStyle={{
                        background: '#0f2942',
                        border: '1px solid #ffffff33',
                        borderRadius: 8,
                        color: '#f8fafc',
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </div>
            <div className="flex min-h-0 flex-col justify-center gap-2 text-[11px]">
              {verifyData.map((v) => (
                <div key={v.name} className="flex items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{
                      backgroundColor: VERIFY_COLORS[v.name] ?? '#64748b',
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate text-white/60">
                    {v.name.replace('_', ' ')}
                  </span>
                  <strong className="tabular-nums text-white/85">{v.value}</strong>
                </div>
              ))}
              <div className="mt-1 border-t border-white/10 pt-2">
                <p className="text-[10px] tracking-wider text-white/40 uppercase">
                  Channel mix
                </p>
                <div className="mt-1 flex gap-1.5">
                  {channelData.map((c) => (
                    <span
                      key={c.channel}
                      className="rounded px-1.5 py-0.5 text-[10px] font-bold"
                      style={{
                        backgroundColor: `${CHANNEL_COLORS[c.channel] ?? '#64748b'}44`,
                        color: CHANNEL_COLORS[c.channel] ?? '#94a3b8',
                      }}
                    >
                      {c.channel} {c.count}
                    </span>
                  ))}
                  {channelData.length === 0 && (
                    <span className="text-white/30">none yet</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* ── Row 3: anomalies | incident stats | feeds ─────────────── */}
      <div className="grid min-h-0 gap-3 xl:grid-cols-12">
        {/* Anomalies */}
        <section className="flex min-h-[200px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-4">
          <div className="flex items-center justify-between">
            {panel('Anomaly flags · auto checks')}
            <span className="text-[11px] font-bold text-white/45">
              {anomalyData.reduce((n, a) => n + a.count, 0)} total
            </span>
          </div>
          <div className="min-h-0 flex-1">
            {anomalyData.length === 0 ? (
              <p className="flex h-full items-center justify-center text-sm text-[#10b981]">
                ✓ No anomalies flagged
              </p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={anomalyData}
                  layout="vertical"
                  margin={{ left: 8, right: 16 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#ffffff14" />
                  <XAxis
                    type="number"
                    allowDecimals={false}
                    tick={{ fill: '#94a3b8', fontSize: 10 }}
                    axisLine={{ stroke: '#ffffff22' }}
                    domain={[0, maxAnomaly + 1]}
                  />
                  <YAxis
                    type="category"
                    dataKey="flag"
                    tick={{ fill: '#cbd5e1', fontSize: 9 }}
                    axisLine={{ stroke: '#ffffff22' }}
                    width={132}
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
        </section>

        {/* Incident stats */}
        <section className="flex min-h-[200px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-4">
          {panel('Incident response')}
          <div className="grid grid-cols-4 gap-2 text-center">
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
              <div key={s.l} className="rounded-lg bg-white/5 py-2">
                <p
                  className="text-lg font-black tabular-nums"
                  style={{ color: s.c }}
                >
                  {s.v}
                </p>
                <p className="text-[10px] text-white/45">{s.l}</p>
              </div>
            ))}
          </div>
          <div className="mt-3 grid min-h-0 flex-1 grid-cols-2 content-start gap-2">
            {categoryData.length === 0 && (
              <p className="col-span-2 py-4 text-center text-sm text-white/30">
                No incidents raised
              </p>
            )}
            {categoryData.map((c) => (
              <div
                key={c.category}
                className="flex items-center justify-between rounded bg-white/5 px-2.5 py-1.5 text-[11px]"
              >
                <span className="truncate text-white/60">
                  {c.category.replaceAll('_', ' ')}
                </span>
                <strong className="tabular-nums text-white/85">{c.count}</strong>
              </div>
            ))}
          </div>
          {/* Live ticker — fills from socket push where the role receives it */}
          <ul className="mt-2 max-h-20 space-y-1 overflow-y-auto text-[11px]">
            {ticker.length === 0 && (
              <li className="text-white/30">
                Ticker arms on the next socket-pushed incident…
              </li>
            )}
            {ticker.map((t) => (
              <li key={t.id} className="flex items-center gap-2">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      t.severity === 'CRITICAL'
                        ? '#ef4444'
                        : t.severity === 'HIGH'
                          ? '#f87171'
                          : '#f59e0b',
                  }}
                />
                <span className="truncate text-white/70">{t.text}</span>
                <span className="ml-auto shrink-0 tabular-nums text-white/35">
                  {t.time}
                </span>
              </li>
            ))}
          </ul>
        </section>

        {/* Camera feeds */}
        <section className="flex min-h-[200px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 xl:col-span-4">
          {panel('Camera feeds')}
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-2">
            {(FEED_URLS.length > 0 ? FEED_URLS : [null, null, null, null])
              .slice(0, 4)
              .map((url, i) => (
                <div
                  key={i}
                  className="relative flex items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-black/60"
                >
                  {url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={url}
                      alt={`Camera feed ${i + 1}`}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <>
                      <div className="absolute inset-0 bg-[repeating-linear-gradient(0deg,transparent,transparent_3px,#ffffff08_3px,#ffffff08_4px)]" />
                      <div className="text-center">
                        <p className="text-[11px] font-black tracking-widest text-white/35">
                          NO SIGNAL
                        </p>
                        <p className="mt-0.5 text-[9px] text-white/25">
                          feed {i + 1}
                        </p>
                      </div>
                    </>
                  )}
                  <span className="absolute top-1 left-1.5 text-[9px] font-bold tracking-wider text-white/40 uppercase">
                    CAM {i + 1}
                  </span>
                </div>
              ))}
          </div>
          <p className="mt-2 text-[10px] text-white/30">
            {FEED_URLS.length > 0
              ? `${FEED_URLS.length} stream(s) configured`
              : 'Set NEXT_PUBLIC_FEED_URLS (comma-separated image/HLS URLs) to wire real streams'}
          </p>
        </section>
      </div>
    </div>
  );
}
