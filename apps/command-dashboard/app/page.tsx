'use client';

/**
 * Executive Command View — Wall Display (FR-5.1 / App Flow screen 3):
 * Top KPI strip, interactive 12-LGA map, Dual-Tally PVT vs IReV bar and a
 * live scrolling incident feed. Auto-refreshes every 10 s and instantly on
 * Socket.io `pvt:updated` / `incident:*` / `irev:discrepancy` events.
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
import type { DashboardAnalytics, DashboardSummary } from '@daura/shared-types';
import { api } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import { LgaMap } from '@/components/LgaMap';
import { ProgressBar } from '@/components/ProgressBar';

interface FeedItem {
  id: string;
  time: string;
  category: string;
  severity: string;
  lga: string;
  status: string;
}

const SEVERITY_COLOR: Record<string, string> = {
  CRITICAL: '#ef4444',
  HIGH: '#f87171',
  MEDIUM: '#f59e0b',
  LOW: '#94a3b8',
};

export default function WallPage() {
  const router = useRouter();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    Promise.all([
      api<DashboardSummary>('/api/v1/dashboard/summary'),
      api<DashboardAnalytics>('/api/v1/dashboard/analytics').catch(
        () => null, // analytics is additive — wall keeps rendering without it
      ),
    ])
      .then(([data, analyticsData]) => {
        setSummary(data);
        setAnalytics(analyticsData);
        setError(null);
      })
      .catch((refreshError) => setError((refreshError as Error).message));
  }, []);

  useEffect(() => {
    refresh();
    const interval = window.setInterval(refresh, 10_000);

    const socket = getSocket();
    const onPvt = () => refresh();
    const onIncident = (payload: {
      id?: string;
      category?: string;
      severity?: string;
      lga_code?: string;
      status?: string;
    }) => {
      const id = payload.id;
      if (!id) return;
      const item: FeedItem = {
        id,
        time: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        category: payload.category ?? 'INCIDENT',
        severity: payload.severity ?? 'MEDIUM',
        lga: payload.lga_code ?? '—',
        status: payload.status ?? 'OPEN',
      };
      setFeed((current) => [item, ...current.slice(0, 19)]);
      refresh();
    };
    socket.on('pvt:updated', onPvt);
    socket.on('irev:discrepancy', onPvt);
    socket.on('incident:created', onIncident);
    socket.on('incident:updated', onIncident);

    return () => {
      window.clearInterval(interval);
      socket.off('pvt:updated', onPvt);
      socket.off('irev:discrepancy', onPvt);
      socket.off('incident:created', onIncident);
      socket.off('incident:updated', onIncident);
    };
  }, [refresh]);

  const zone = summary?.zone;
  const kpis: {
    label: string;
    value: string;
    hint?: string;
    alert?: boolean;
    progress?: { pct: number; target?: number };
  }[] = [
    {
      label: 'PUs Reporting',
      value: zone
        ? `${zone.pUs_reporting}/${zone.pUs_total}`
        : '—',
      hint: zone
        ? `${Math.round((zone.pUs_reporting / Math.max(1, zone.pUs_total)) * 100)}% coverage`
        : undefined,
      progress: zone
        ? {
            pct: (zone.pUs_reporting / Math.max(1, zone.pUs_total)) * 100,
            target: 100,
          }
        : undefined,
    },
    {
      label: 'Agents Active',
      value: zone ? String(zone.agents_active) : '—',
      progress: zone
        ? {
            pct:
              (zone.agents_active /
                Math.max(1, analytics?.readiness_by_lga.reduce((n, r) => n + r.deployed, 0) || 1)) *
              100,
            target: 90,
          }
        : undefined,
    },
    {
      label: 'EC8A Verified',
      value: zone ? String(zone.ec8a_verified) : '—',
      progress: zone
        ? {
            pct: (zone.ec8a_verified / Math.max(1, zone.pUs_total)) * 100,
            target: 100,
          }
        : undefined,
    },
    {
      label: 'IReV Synced',
      value: zone ? String(zone.irev_synced) : '—',
      progress: zone
        ? {
            pct: (zone.irev_synced / Math.max(1, zone.pUs_total)) * 100,
            target: 100,
          }
        : undefined,
    },
    {
      label: 'Active Incidents',
      value: zone ? String(zone.active_incidents) : '—',
      alert: (zone?.active_incidents ?? 0) > 0,
    },
    {
      label: 'Lead Margin',
      value: zone ? zone.lead_margin.toLocaleString() : '—',
      hint: 'votes (top two)',
    },
  ];

  const tallyData = summary
    ? [
        { name: 'Field PVT (verified)', votes: summary.pvt_vs_irev.pvt_total, fill: '#10b981' },
        { name: 'INEC IReV (live)', votes: summary.pvt_vs_irev.irev_total, fill: '#d97706' },
      ]
    : [];

  const partyData = (summary?.party_tally ?? []).slice(0, 5).map((p) => ({
    name: p.party,
    votes: p.votes,
  }));

  return (
    <div className="mx-auto max-w-[1800px] p-5">
      {error && (
        <p className="mb-4 rounded-lg bg-[#dc2626]/20 px-4 py-2 text-sm font-semibold text-[#fca5a5]">
          {error} — retrying…
        </p>
      )}

      {/* Top KPI strip (6 metrics) */}
      <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className={`rounded-xl border p-4 ${
              kpi.alert
                ? 'border-[#dc2626]/60 bg-[#dc2626]/10'
                : 'border-white/10 bg-white/5'
            }`}
          >
            <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
              {kpi.label}
            </p>
            <p className="mt-1 text-3xl font-extrabold tabular-nums">
              {kpi.value}
            </p>
            {kpi.hint && (
              <p className="mt-0.5 text-xs text-white/40">{kpi.hint}</p>
            )}
            {kpi.progress && (
              <div className="mt-2">
                <ProgressBar
                  pct={kpi.progress.pct}
                  target={kpi.progress.target}
                  height="h-1.5"
                />
              </div>
            )}
          </div>
        ))}
      </section>

      <div className="mt-4 grid gap-4 xl:grid-cols-[3fr_2fr]">
        {/* Center: 12-LGA map (60%) */}
        <section className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
              Daura Zone · 12 LGA status
            </h2>
            <div className="flex gap-3 text-[11px] font-bold">
              <span className="text-[#10b981]">● Complete</span>
              <span className="text-[#f59e0b]">● Pending</span>
              <span className="text-[#ef4444]">● Discrepancy</span>
            </div>
          </div>
          <div className="h-[440px]">
            <LgaMap
              lgas={summary?.lgas ?? []}
              onSelect={(code) => router.push(`/lga?code=${encodeURIComponent(code)}`)}
            />
          </div>
          {/* LGA coverage chips */}
          <div className="mt-3 grid grid-cols-3 gap-1.5 text-[11px] md:grid-cols-6">
            {(summary?.lgas ?? []).map((lga) => (
              <Link
                key={lga.lga_code}
                href={`/lga?code=${encodeURIComponent(lga.lga_code)}`}
                className="rounded-md border border-white/10 bg-[#0a1f33] px-2 py-1.5 transition hover:border-white/40 hover:bg-white/10"
                title={`${lga.lga_name}: ${lga.pUs_reporting}/${lga.pUs_total} PUs — open drill-down`}
              >
                <span
                  className="mr-1 inline-block h-2 w-2 rounded-full align-middle"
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
              </Link>
            ))}
          </div>
        </section>

        {/* Right (40%): dual-tally + incident feed */}
        <section className="flex flex-col gap-4">
          <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
            <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
              Dual-Tally · PVT vs IReV
            </h2>
            <p className="mt-1 text-xs text-white/40">
              Verified field tally vs live INEC IReV · variance{' '}
              <strong className="text-white/70">
                {(summary?.pvt_vs_irev.variance ?? 0).toLocaleString()}
              </strong>
            </p>
            <div className="mt-3 h-44">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={tallyData} barCategoryGap="28%">
                  <CartesianGrid strokeDasharray="3 3" stroke="#ffffff14" />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: '#94a3b8', fontSize: 11 }}
                    axisLine={{ stroke: '#ffffff22' }}
                  />
                  <YAxis
                    tick={{ fill: '#94a3b8', fontSize: 11 }}
                    axisLine={{ stroke: '#ffffff22' }}
                    width={54}
                  />
                  <Tooltip
                    contentStyle={{
                      background: '#0f2942',
                      border: '1px solid #ffffff33',
                      borderRadius: 8,
                      color: '#f8fafc',
                    }}
                    formatter={(value) => [
                      Number(value).toLocaleString(),
                      'votes',
                    ]}
                  />
                  <Bar dataKey="votes" radius={[6, 6, 0, 0]}>
                    {tallyData.map((entry) => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            {partyData.length > 0 && (
              <div className="mt-2 grid grid-cols-5 gap-1 text-center text-[11px]">
                {partyData.map((party) => (
                  <div key={party.name} className="rounded bg-white/5 py-1">
                    <p className="font-bold text-white/80">{party.name}</p>
                    <p className="tabular-nums text-white/50">
                      {party.votes.toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex-1 rounded-2xl border border-white/10 bg-white/5 p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
                Live Incident Feed
              </h2>
              <span className="flex items-center gap-1.5 text-[11px] font-bold text-[#10b981]">
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#10b981]" />
                LIVE
              </span>
            </div>
            <ul className="mt-3 max-h-[300px] space-y-2 overflow-y-auto pr-1">
              {feed.length === 0 && (
                <li className="py-6 text-center text-sm text-white/30">
                  No incidents pushed yet — events appear in real time
                </li>
              )}
              {feed.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center gap-3 rounded-lg border border-white/10 bg-[#0a1f33] px-3 py-2 text-sm"
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        SEVERITY_COLOR[item.severity] ?? '#94a3b8',
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate font-bold">
                    {item.category.replaceAll('_', ' ')}
                  </span>
                  <span className="text-white/40">{item.lga}</span>
                  <span className="text-xs text-white/50">{item.time}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>

      {/* ── Zone analytics: stats chips + 3 charts ─────────────────── */}
      <section className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {[
          {
            label: 'EC8A submitted',
            value: analytics ? analytics.submissions.total.toLocaleString() : '—',
            hint: analytics
              ? `${analytics.submissions.reporting_pct}% PU reporting`
              : undefined,
          },
          {
            label: 'Verified %',
            value: analytics ? `${analytics.submissions.verified_pct}%` : '—',
            hint: 'clerk-verified of submitted',
          },
          {
            label: 'Channel mix',
            value: analytics
              ? analytics.submissions.by_channel
                  .filter((c) => c.count > 0)
                  .map((c) => `${c.channel} ${c.count.toLocaleString()}`)
                  .join(' · ') || '—'
              : '—',
            hint: 'PWA · SMS · USSD',
          },
          {
            label: 'Geofence warnings',
            value: analytics ? String(analytics.submissions.geofence_warnings) : '—',
            hint: 'EC8A > 500 m from PU',
          },
          {
            label: 'Median dispatch',
            value:
              analytics?.incidents.median_dispatch_min != null
                ? `${analytics.incidents.median_dispatch_min.toFixed(0)} min`
                : '—',
            hint: 'open → dispatched',
          },
          {
            label: 'Median resolve',
            value:
              analytics?.incidents.median_resolve_min != null
                ? `${analytics.incidents.median_resolve_min.toFixed(0)} min`
                : '—',
            hint: 'open → resolved',
          },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-xl border border-white/10 bg-white/5 px-4 py-3"
          >
            <p className="text-[11px] font-bold tracking-wider text-white/50 uppercase">
              {stat.label}
            </p>
            <p className="mt-0.5 text-2xl font-extrabold tabular-nums">
              {stat.value}
            </p>
            {stat.hint && (
              <p className="text-[11px] text-white/40">{stat.hint}</p>
            )}
          </div>
        ))}
      </section>

      <section className="mt-4 grid gap-4 xl:grid-cols-3">
        {/* Hourly submission velocity */}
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
          <div className="mt-3 h-48">
            {(analytics?.submissions.by_hour.length ?? 0) === 0 ? (
              <p className="flex h-full items-center justify-center text-sm text-white/30">
                No submissions yet today
              </p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={analytics!.submissions.by_hour}>
                  <defs>
                    <linearGradient id="wPwa" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.9} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.15} />
                    </linearGradient>
                    <linearGradient id="wSms" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#d97706" stopOpacity={0.9} />
                      <stop offset="95%" stopColor="#d97706" stopOpacity={0.15} />
                    </linearGradient>
                    <linearGradient id="wUssd" x1="0" y1="0" x2="0" y2="1">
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
                    fill="url(#wPwa)"
                  />
                  <Area
                    type="monotone"
                    dataKey="sms"
                    stackId="1"
                    stroke="#d97706"
                    fill="url(#wSms)"
                  />
                  <Area
                    type="monotone"
                    dataKey="ussd"
                    stackId="1"
                    stroke="#38bdf8"
                    fill="url(#wUssd)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Anomaly breakdown */}
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
              Anomaly flags · auto checks
            </h2>
            <span className="text-[11px] font-bold text-white/45">
              {(analytics?.anomalies.reduce((n, a) => n + a.count, 0) ?? 0)} total
            </span>
          </div>
          <div className="mt-3 h-48">
            {(analytics?.anomalies.length ?? 0) === 0 ? (
              <p className="flex h-full items-center justify-center text-sm text-[#10b981]">
                ✓ No anomalies flagged
              </p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={analytics!.anomalies}
                  layout="vertical"
                  margin={{ left: 4, right: 16 }}
                >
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

        {/* Readiness by LGA */}
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Morning readiness by LGA · GPS ≤08:30
          </h2>
          <div className="mt-3 grid max-h-48 grid-cols-1 content-start gap-2 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-1">
            {(analytics?.readiness_by_lga ?? []).length === 0 && (
              <p className="py-6 text-center text-sm text-white/30">
                Loading readiness…
              </p>
            )}
            {(analytics?.readiness_by_lga ?? []).map((r) => (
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

      <p className="mt-4 text-center text-[11px] text-white/30">
        Auto-refresh 10 s · Socket.io push ·{' '}
        {summary
          ? `generated ${new Date(summary.generated_at).toLocaleTimeString()}`
          : 'loading…'}
      </p>
    </div>
  );
}
