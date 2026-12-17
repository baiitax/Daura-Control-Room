'use client';

/**
 * INEC Situation Report & Audit (FR-5.2 + FR-5.4 / App Flow screen 5):
 * LGA upload velocity bars (Agent % vs IReV %), flagged-PU dual-document
 * inspector with red-highlighted variance rows + SHA-256 hashes, and the
 * 1-click Legal Dossier exporter with live export status.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  DashboardKpis,
  DashboardSummary,
  LegalExportDto,
  ReconciliationDto,
} from '@daura/shared-types';
import { api } from '@/lib/api';
import { ProgressBar } from '@/components/ProgressBar';
import { getSocket } from '@/lib/socket';
import { readSession } from '@/lib/auth';

const STATE_BADGE: Record<string, string> = {
  DISCREPANCY_CRITICAL: 'bg-[#dc2626] text-white',
  AGENT_AHEAD: 'bg-[#f59e0b] text-[#78350f]',
  IREV_AHEAD: 'bg-[#f59e0b] text-[#78350f]',
  IREV_UNREADABLE: 'bg-[#94a3b8] text-[#1e293b]',
  PENDING_OCR_REVIEW: 'bg-[#60a5fa] text-[#1e3a8a]',
  MATCHED: 'bg-[#10b981] text-white',
};

export default function ReportPage() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [kpis, setKpis] = useState<DashboardKpis | null>(null);
  const [recons, setRecons] = useState<ReconciliationDto[]>([]);
  const [reconTotal, setReconTotal] = useState(0);
  const [stateFilter, setStateFilter] = useState('DISCREPANCY_CRITICAL');
  const [inspector, setInspector] = useState<ReconciliationDto | null>(null);
  const [exports, setExports] = useState<LegalExportDto[]>([]);
  const [exporting, setExporting] = useState(false);
  const [resolveNotes, setResolveNotes] = useState('');
  const [resolveBusy, setResolveBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const session = readSession();
  const canExport = ['LEGAL', 'ADMIN'].includes(session?.user.role ?? '');
  const canResolve = canExport; // legal:resolve_reconciliation → LEGAL + ADMIN

  const loadRecons = useCallback(() => {
    const params = new URLSearchParams({ limit: '100' });
    if (stateFilter) params.set('status', stateFilter);
    api<{ items: ReconciliationDto[]; total: number }>(
      `/api/v1/irev/reconciliations?${params.toString()}`,
    )
      .then((data) => {
        setRecons(data.items);
        setReconTotal(data.total);
        setError(null);
      })
      .catch((loadError) => setError((loadError as Error).message));
  }, [stateFilter]);

  const loadSummary = useCallback(() => {
    api<DashboardSummary>('/api/v1/dashboard/summary')
      .then(setSummary)
      .catch(() => undefined);
    api<DashboardKpis>('/api/v1/dashboard/kpis')
      .then(setKpis)
      .catch(() => undefined);
  }, []);

  const loadExports = useCallback(() => {
    if (!canExport) return;
    api<{ items: LegalExportDto[] }>('/api/v1/legal/exports?limit=10')
      .then((data) => setExports(data.items))
      .catch(() => undefined);
  }, [canExport]);

  useEffect(() => {
    loadRecons();
    loadSummary();
    loadExports();
    const socket = getSocket();
    const onIrev = () => {
      loadRecons();
      loadSummary();
    };
    const onExport = () => loadExports();
    socket.on('irev:discrepancy', onIrev);
    socket.on('irev:resolved', onIrev);
    socket.on('pvt:updated', onIrev);
    socket.on('export:ready', onExport);
    return () => {
      socket.off('irev:discrepancy', onIrev);
      socket.off('irev:resolved', onIrev);
      socket.off('pvt:updated', onIrev);
      socket.off('export:ready', onExport);
    };
  }, [loadRecons, loadSummary, loadExports]);

  const velocity = useMemo(
    () =>
      [...(summary?.lgas ?? [])].sort((a, b) =>
        a.lga_code.localeCompare(b.lga_code),
      ),
    [summary],
  );

  async function resolveRecon(
    decision: 'ACCEPT_AGENT' | 'ACCEPT_IREV' | 'ESCALATE_LEGAL',
  ) {
    if (!inspector || resolveBusy) return;
    setResolveBusy(true);
    try {
      await api(`/api/v1/irev/reconciliations/${inspector.id}/resolve`, {
        method: 'PATCH',
        body: JSON.stringify({
          decision,
          ...(resolveNotes.trim() ? { notes: resolveNotes.trim() } : {}),
        }),
      });
      setNotice(`${decision} recorded for ${inspector.pu_code}`);
      setTimeout(() => setNotice(null), 4000);
      setInspector(null);
      setResolveNotes('');
      loadRecons();
    } catch (resolveError) {
      setError((resolveError as Error).message);
    } finally {
      setResolveBusy(false);
    }
  }

  async function requestExport() {
    setExporting(true);
    try {
      await api('/api/v1/legal/export-dossier', {
        method: 'POST',
        body: JSON.stringify({ scope_type: 'LGA', scope_code: '20/10' }),
      });
      setNotice('Dossier queued — you will be notified when the ZIP is ready');
      setTimeout(() => setNotice(null), 4000);
      loadExports();
    } catch (exportError) {
      setError((exportError as Error).message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1800px] p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold">
            INEC Situation Report &amp; Audit
          </h1>
          <p className="text-sm text-white/50">
            Field upload vs IReV upload by LGA · reconciliation evidence
          </p>
        </div>
        {canExport && (
          <button
            type="button"
            disabled={exporting}
            onClick={() => void requestExport()}
            className="min-h-[48px] rounded-xl bg-[#0f4c3a] px-5 text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-40"
          >
            {exporting ? 'Queuing…' : '📦 1-Click Legal Dossier (Daura LGA)'}
          </button>
        )}
      </div>

      {error && (
        <p className="mt-3 rounded-lg bg-[#dc2626]/20 px-4 py-2 text-sm font-bold text-[#fca5a5]">
          {error}
        </p>
      )}
      {notice && (
        <p
          aria-live="polite"
          className="mt-3 rounded-lg bg-[#0f4c3a]/40 px-4 py-2 text-sm font-bold text-[#6ee7b7]"
        >
          {notice}
        </p>
      )}

      {/* Instrumented KPIs (PRD §1.3) */}
      <section className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <p className="text-xs font-bold tracking-wider text-white/50 uppercase">
            Morning readiness (GPS check-in)
          </p>
          <p className="mt-1 text-3xl font-extrabold tabular-nums">
            {kpis ? `${kpis.morning_readiness.pct}%` : '—'}
          </p>
          <p className="text-xs text-white/40">
            {kpis
              ? `${kpis.morning_readiness.checked_in} / ${kpis.morning_readiness.deployed} deployed · ${kpis.morning_readiness.before_0830_pct}% before 08:30`
              : 'loading…'}
          </p>
          <div className="mt-2">
            <ProgressBar
              pct={kpis?.morning_readiness.before_0830_pct ?? 0}
              target={90}
              height="h-1.5"
              label="Check-in ≤08:30 vs target"
            />
          </div>
        </div>
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <p className="text-xs font-bold tracking-wider text-white/50 uppercase">
            EC8A ≤ 20 min of counting
          </p>
          <p className="mt-1 text-3xl font-extrabold tabular-nums">
            {kpis ? `${kpis.ec8a_transmission.pct}%` : '—'}
          </p>
          <p className="text-xs text-white/40">
            {kpis
              ? `${kpis.ec8a_transmission.within_20min} / ${kpis.ec8a_transmission.total_counting_pus} counting PUs`
              : 'loading…'}
          </p>
          <div className="mt-2">
            <ProgressBar
              pct={kpis?.ec8a_transmission.pct ?? 0}
              target={95}
              height="h-1.5"
              label="≤20 min vs target"
            />
          </div>
        </div>
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <p className="text-xs font-bold tracking-wider text-white/50 uppercase">
            Clerk verification median
          </p>
          <p className="mt-1 text-3xl font-extrabold tabular-nums">
            {kpis
              ? kpis.clerk_verification.median_minutes === null
                ? '—'
                : `${kpis.clerk_verification.median_minutes.toFixed(1)} min`
              : '—'}
          </p>
          <p className="text-xs text-white/40">
            {kpis ? `${kpis.clerk_verification.verified} verified` : 'loading…'}
          </p>
          <div className="mt-2">
            <ProgressBar
              pct={
                kpis?.clerk_verification.median_minutes != null && kpis.clerk_verification.median_minutes > 0
                  ? Math.min(100, (3 / kpis.clerk_verification.median_minutes) * 100)
                  : kpis
                    ? 100
                    : 0
              }
              target={100}
              height="h-1.5"
              label="Latency vs ≤3 min target"
            />
          </div>
        </div>
      </section>

      {/* Velocity bars: Agent % vs IReV % */}
      <section className="mt-4 rounded-2xl border border-white/10 bg-white/5 p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Upload velocity · Agent vs INEC IReV
          </h2>
          <div className="flex gap-3 text-[11px] font-bold">
            <span className="text-[#10b981]">■ Agent %</span>
            <span className="text-[#d97706]">■ IReV %</span>
          </div>
        </div>
        <ul className="mt-3 space-y-2">
          {velocity.map((lga) => (
            <li key={lga.lga_code} className="grid grid-cols-[130px_1fr] items-center gap-3">
              <span className="truncate text-xs font-bold text-white/70">
                {lga.lga_name}{' '}
                <span className="text-white/35">{lga.lga_code}</span>
              </span>
              <div className="space-y-1">
                <div className="h-4 overflow-hidden rounded bg-white/5">
                  <div
                    className="h-full rounded bg-[#10b981] transition-all"
                    style={{ width: `${lga.coverage_pct}%` }}
                    title={`Agent ${lga.coverage_pct}%`}
                  />
                </div>
                <div className="h-4 overflow-hidden rounded bg-white/5">
                  <div
                    className="h-full rounded bg-[#d97706] transition-all"
                    style={{ width: `${lga.irev_coverage_pct}%` }}
                    title={`IReV ${lga.irev_coverage_pct}%`}
                  />
                </div>
              </div>
            </li>
          ))}
          {velocity.length === 0 && (
            <li className="py-6 text-center text-sm text-white/30">
              Loading…
            </li>
          )}
        </ul>
      </section>

      {/* Flagged PUs → dual-document inspector */}
      <section className="mt-4 rounded-2xl border border-white/10 bg-white/5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Reconciliation queue · {reconTotal} rows
          </h2>
          <select
            value={stateFilter}
            onChange={(event) => setStateFilter(event.target.value)}
            className="min-h-[40px] rounded-lg border border-white/15 bg-[#0f2942] px-3 text-sm font-bold text-white"
          >
            <option value="DISCREPANCY_CRITICAL">Critical discrepancies</option>
            <option value="">All states</option>
            <option value="AGENT_AHEAD">Agent ahead</option>
            <option value="IREV_AHEAD">IReV ahead</option>
            <option value="IREV_UNREADABLE">IReV unreadable</option>
            <option value="PENDING_OCR_REVIEW">Pending OCR review</option>
            <option value="MATCHED">Matched</option>
          </select>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 text-xs text-white/40 uppercase">
                <th className="py-2 pr-3">PU</th>
                <th className="py-2 pr-3">Ward · LGA</th>
                <th className="py-2 pr-3">State</th>
                <th className="py-2 pr-3 text-right">Variance</th>
                <th className="py-2 pr-3">Overwrite</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {recons.map((recon) => (
                <tr
                  key={recon.id}
                  className="border-b border-white/5 hover:bg-white/5"
                >
                  <td className="py-2 pr-3 font-bold">{recon.pu_code}</td>
                  <td className="py-2 pr-3 text-white/60">
                    {recon.ward_code} · {recon.lga_code}
                  </td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${STATE_BADGE[recon.state] ?? ''}`}
                    >
                      {recon.state}
                    </span>
                    {recon.resolved_at && (
                      <span
                        className="ml-1 rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-extrabold text-white/70"
                        title={recon.resolution?.decision ?? 'resolved'}
                      >
                        ✓ {recon.resolution?.decision ?? 'RESOLVED'}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-3 text-right font-bold tabular-nums">
                    {recon.vote_variance ?? '—'}
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {recon.is_overwrite ? (
                      <span className="font-bold text-[#f87171]">
                        IREV_FILE_REPLACED
                      </span>
                    ) : (
                      <span className="text-white/30">—</span>
                    )}
                  </td>
                  <td className="py-2 text-right">
                    <button
                      type="button"
                      onClick={() => setInspector(recon)}
                      className="rounded-md bg-white/10 px-2 py-1 text-[11px] font-bold hover:bg-white/20"
                    >
                      Inspect →
                    </button>
                  </td>
                </tr>
              ))}
              {recons.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-white/30">
                    No reconciliations in this state
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Legal exports (FR-5.4) */}
      {canExport && (
        <section className="mt-4 rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Legal dossiers
          </h2>
          <ul className="mt-3 space-y-2">
            {exports.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#0a1f33] px-3 py-2 text-sm"
              >
                <span>
                  <strong>
                    {item.scope_type} {item.scope_code}
                  </strong>{' '}
                  <span className="text-white/40">
                    · {new Date(item.created_at).toLocaleString()}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-extrabold ${
                      item.state === 'READY'
                        ? 'bg-[#10b981] text-white'
                        : item.state === 'FAILED'
                          ? 'bg-[#dc2626] text-white'
                          : 'bg-[#d97706] text-white'
                    }`}
                  >
                    {item.state}
                  </span>
                  {item.manifest && (
                    <span className="text-xs text-white/40">
                      {item.manifest.files.length} files
                    </span>
                  )}
                  {item.download_url && (
                    <a
                      href={item.download_url}
                      className="rounded-md bg-[#0f4c3a] px-3 py-1 text-[11px] font-extrabold text-white hover:brightness-110"
                      download
                    >
                      Download ZIP
                    </a>
                  )}
                </span>
              </li>
            ))}
            {exports.length === 0 && (
              <li className="py-4 text-center text-sm text-white/30">
                No exports yet
              </li>
            )}
          </ul>
        </section>
      )}

      {/* Dual-document inspector */}
      {inspector && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/85 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-lg font-extrabold">
                {inspector.pu_code} · {inspector.state}
              </h3>
              <p className="text-xs text-white/50">
                vote variance {inspector.vote_variance ?? 'n/a'} · agent{' '}
                {inspector.agent_sha256?.slice(0, 16) ?? '—'}… vs IReV{' '}
                {inspector.irev_sha256.slice(0, 16)}…
                {inspector.is_overwrite && (
                  <strong className="ml-2 text-[#f87171]">
                    ⚠ IREV_FILE_REPLACED
                  </strong>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setInspector(null)}
              className="rounded-lg border border-white/25 px-4 py-2 text-sm font-bold hover:bg-white/10"
            >
              Close ✕
            </button>
          </div>

          <div className="mt-3 grid min-h-0 flex-1 gap-3 lg:grid-cols-2">
            <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-white/15 bg-[#0a1f33]">
              <p className="border-b border-white/10 px-3 py-2 text-xs font-bold tracking-wider text-[#10b981] uppercase">
                Left · Agent Form EC8A
              </p>
              <div className="min-h-0 flex-1 overflow-auto p-2">
                {inspector.agent_ec8a_url ? (
                  // eslint-disable-next-line @next/next/no-img-element -- presigned evidence
                  <img
                    src={inspector.agent_ec8a_url}
                    alt="Agent Form EC8A"
                    className="mx-auto max-h-full rounded"
                  />
                ) : (
                  <p className="p-6 text-center text-sm text-white/40">
                    No agent submission linked
                  </p>
                )}
              </div>
            </div>
            <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-white/15 bg-[#0a1f33]">
              <p className="border-b border-white/10 px-3 py-2 text-xs font-bold tracking-wider text-[#d97706] uppercase">
                Right · INEC IReV sheet
              </p>
              <div className="min-h-0 flex-1 overflow-auto p-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- presigned evidence */}
                <img
                  src={inspector.irev_sheet_url}
                  alt="IReV sheet"
                  className="mx-auto max-h-full rounded"
                />
              </div>
            </div>
          </div>

          {/* Variance rows highlighted in red */}
          <div className="mt-3 max-h-40 overflow-y-auto rounded-xl border border-white/15 bg-[#0a1f33] p-3">
            <p className="text-xs font-bold tracking-wider text-white/50 uppercase">
              Party-by-party variance
            </p>
            <table className="mt-2 w-full text-sm">
              <tbody>
                {Object.entries(inspector.party_variance ?? {}).map(
                  ([party, delta]) => (
                    <tr key={party} className="border-b border-white/5">
                      <td className="py-1 font-bold">{party}</td>
                      <td
                        className={`py-1 text-right font-extrabold tabular-nums ${
                          delta !== 0 ? 'text-[#f87171]' : 'text-[#10b981]'
                        }`}
                      >
                        {delta !== 0 ? `${delta > 0 ? '+' : ''}${delta}` : '0 ✓'}
                      </td>
                    </tr>
                  ),
                )}
                {Object.keys(inspector.party_variance ?? {}).length === 0 && (
                  <tr>
                    <td className="py-2 text-white/40">
                      No party variance recorded
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Adjudication (PRD G4 — discrepancy resolution) */}
          {canResolve && (
            <div className="mt-3 rounded-xl border border-white/15 bg-[#0a1f33] p-3">
              {inspector.resolved_at ? (
                <p className="text-sm font-bold text-[#6ee7b7]">
                  ✓ Resolved {new Date(inspector.resolved_at).toLocaleString()}{' '}
                  — {inspector.resolution?.decision ?? 'RECORDED'}
                  {inspector.resolution?.notes
                    ? ` · ${inspector.resolution.notes}`
                    : ''}
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={resolveNotes}
                    onChange={(event) => setResolveNotes(event.target.value)}
                    maxLength={500}
                    placeholder="Adjudication notes (optional)"
                    className="min-h-[40px] flex-1 rounded-lg border border-white/15 bg-[#0f2942] px-3 text-sm text-white outline-none"
                  />
                  <button
                    type="button"
                    disabled={resolveBusy}
                    onClick={() => void resolveRecon('ACCEPT_AGENT')}
                    className="min-h-[40px] rounded-lg bg-[#0f4c3a] px-3 text-xs font-extrabold text-white hover:brightness-110 disabled:opacity-40"
                  >
                    Accept Agent
                  </button>
                  <button
                    type="button"
                    disabled={resolveBusy}
                    onClick={() => void resolveRecon('ACCEPT_IREV')}
                    className="min-h-[40px] rounded-lg bg-[#d97706] px-3 text-xs font-extrabold text-white hover:brightness-110 disabled:opacity-40"
                  >
                    Accept IReV
                  </button>
                  <button
                    type="button"
                    disabled={resolveBusy}
                    onClick={() => void resolveRecon('ESCALATE_LEGAL')}
                    className="min-h-[40px] rounded-lg bg-[#dc2626] px-3 text-xs font-extrabold text-white hover:brightness-110 disabled:opacity-40"
                  >
                    Escalate Legal
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
