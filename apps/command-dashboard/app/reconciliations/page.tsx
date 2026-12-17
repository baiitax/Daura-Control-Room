'use client';

/**
 * Reconciliation hub — dedicated discrepancy queue for LEGAL/ADMIN (P4
 * review). Filters, severity stats, dual-document inspector with SHA-256s and
 * the three-way adjudication (Accept Agent / Accept IReV / Escalate Legal).
 * Adjudication writes are guarded server-side: MATCHED rows → 409, repeat →
 * 409, missing capability → 403.
 */
import { useCallback, useEffect, useState } from 'react';
import type { ReconciliationDto } from '@daura/shared-types';
import { api } from '@/lib/api';
import { readSession } from '@/lib/auth';
import { getSocket } from '@/lib/socket';

/** reconciliation_state enum — shared-types reconciliationStateSchema. */
const STATE_ORDER = [
  'DISCREPANCY_CRITICAL',
  'AGENT_AHEAD',
  'IREV_AHEAD',
  'IREV_UNREADABLE',
  'PENDING_OCR_REVIEW',
  'MATCHED',
];

const STATE_COLOR: Record<string, string> = {
  DISCREPANCY_CRITICAL: '#ef4444',
  AGENT_AHEAD: '#f59e0b',
  IREV_AHEAD: '#f59e0b',
  IREV_UNREADABLE: '#a855f7',
  PENDING_OCR_REVIEW: '#38bdf8',
  MATCHED: '#10b981',
};

export default function ReconciliationsPage() {
  const [items, setItems] = useState<ReconciliationDto[]>([]);
  const [total, setTotal] = useState(0);
  const [stateFilter, setStateFilter] = useState('DISCREPANCY_CRITICAL');
  const [resolvedFilter, setResolvedFilter] = useState('false');
  const [openCount, setOpenCount] = useState<number | null>(null);
  const [resolvedCount, setResolvedCount] = useState<number | null>(null);
  const [inspector, setInspector] = useState<ReconciliationDto | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const session = readSession();
  const role = session?.user.role ?? '';

  const load = useCallback(() => {
    const params = new URLSearchParams({ limit: '100' });
    if (stateFilter) params.set('status', stateFilter);
    if (resolvedFilter) params.set('resolved', resolvedFilter);
    api<{ items: ReconciliationDto[]; total: number }>(
      `/api/v1/irev/reconciliations?${params.toString()}`,
    )
      .then((data) => {
        setItems(data.items);
        setTotal(data.total);
        setError(null);
      })
      .catch((e) => setError((e as Error).message));

    // Stat counters (independent of the active filter).
    api<{ total: number }>(
      '/api/v1/irev/reconciliations?resolved=false&limit=1',
    )
      .then((d) => setOpenCount(d.total))
      .catch(() => undefined);
    api<{ total: number }>(
      '/api/v1/irev/reconciliations?resolved=true&limit=1',
    )
      .then((d) => setResolvedCount(d.total))
      .catch(() => undefined);
  }, [stateFilter, resolvedFilter]);

  useEffect(() => {
    load();
    const interval = window.setInterval(load, 20_000);
    const socket = getSocket();
    const onResolved = () => load();
    socket.on('irev:resolved', onResolved);
    socket.on('irev:discrepancy', onResolved);
    return () => {
      window.clearInterval(interval);
      socket.off('irev:resolved', onResolved);
      socket.off('irev:discrepancy', onResolved);
    };
  }, [load]);

  async function resolve(decision: 'ACCEPT_AGENT' | 'ACCEPT_IREV' | 'ESCALATE_LEGAL') {
    if (!inspector || busy) return;
    setBusy(true);
    try {
      await api(`/api/v1/irev/reconciliations/${inspector.id}/resolve`, {
        method: 'PATCH',
        body: JSON.stringify({
          decision,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        }),
      });
      setNotice(`${decision} recorded for ${inspector.pu_code}`);
      window.setTimeout(() => setNotice(null), 4000);
      setInspector(null);
      setNotes('');
      load();
    } catch (e) {
      setError((e as Error).message);
      window.setTimeout(() => setError(null), 5000);
    } finally {
      setBusy(false);
    }
  }

  const canResolve = ['LEGAL', 'ADMIN'].includes(role);

  return (
    <div className="mx-auto max-w-[1600px] p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold tracking-[0.2em] text-[#d97706] uppercase">
            IReV reconciliation
          </p>
          <h1 className="text-2xl font-extrabold tracking-tight">
            Discrepancy adjudication
          </h1>
        </div>
        <div className="flex gap-3 text-center">
          <div className="rounded-xl border border-white/10 bg-white/5 px-5 py-3">
            <p className="text-2xl font-black tabular-nums text-[#f59e0b]">
              {openCount ?? '—'}
            </p>
            <p className="text-[10px] font-bold tracking-wider text-white/45 uppercase">
              Open
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-white/5 px-5 py-3">
            <p className="text-2xl font-black tabular-nums text-[#10b981]">
              {resolvedCount ?? '—'}
            </p>
            <p className="text-[10px] font-bold tracking-wider text-white/45 uppercase">
              Adjudicated
            </p>
          </div>
        </div>
      </div>

      {error && (
        <p className="mt-4 rounded-lg bg-[#dc2626]/20 px-4 py-2 text-sm font-semibold text-[#fca5a5]">
          {error}
        </p>
      )}
      {notice && (
        <p className="mt-4 rounded-lg bg-[#10b981]/20 px-4 py-2 text-sm font-semibold text-[#6ee7b7]">
          {notice}
        </p>
      )}

      {/* Filters */}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <select
          value={stateFilter}
          onChange={(e) => setStateFilter(e.target.value)}
          className="rounded-lg border border-white/15 bg-[#0a1f33] px-3 py-2 text-sm font-bold text-white/85"
        >
          <option value="">All states</option>
          {STATE_ORDER.map((state) => (
            <option key={state} value={state}>
              {state}
            </option>
          ))}
        </select>
        <select
          value={resolvedFilter}
          onChange={(e) => setResolvedFilter(e.target.value)}
          className="rounded-lg border border-white/15 bg-[#0a1f33] px-3 py-2 text-sm font-bold text-white/85"
        >
          <option value="false">Open only</option>
          <option value="true">Adjudicated only</option>
          <option value="">All</option>
        </select>
        <span className="text-xs text-white/40">{total} row(s)</span>
      </div>

      {/* Queue table */}
      <section className="mt-4 overflow-hidden rounded-2xl border border-white/10 bg-white/5">
        <table className="w-full text-sm">
          <thead className="bg-white/5 text-[11px] tracking-wider text-white/45 uppercase">
            <tr>
              <th className="px-4 py-3 text-left">PU</th>
              <th className="px-4 py-3 text-left">Ward · LGA</th>
              <th className="px-4 py-3 text-left">State</th>
              <th className="px-4 py-3 text-right">Variance</th>
              <th className="px-4 py-3 text-center">Overwrite</th>
              <th className="px-4 py-3 text-right">Computed</th>
              <th className="px-4 py-3 text-right">Decision</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-white/30">
                  No rows match this filter
                </td>
              </tr>
            )}
            {items.map((row) => (
              <tr
                key={row.id}
                onClick={() => {
                  setInspector(row);
                  setNotes('');
                }}
                className="cursor-pointer border-t border-white/5 transition hover:bg-white/10"
              >
                <td className="px-4 py-3 font-bold text-white/85">
                  {row.pu_code}
                </td>
                <td className="px-4 py-3 text-white/55">
                  {row.ward_code} · {row.lga_code}
                </td>
                <td className="px-4 py-3">
                  <span
                    className="rounded px-2 py-1 text-[10px] font-black tracking-wider"
                    style={{
                      backgroundColor: `${
                        STATE_COLOR[row.state] ?? '#64748b'
                      }26`,
                      color: STATE_COLOR[row.state] ?? '#94a3b8',
                    }}
                  >
                    {row.state}
                  </span>
                </td>
                <td className="px-4 py-3 text-right font-bold tabular-nums">
                  <span
                    className={
                      row.vote_variance === null || row.vote_variance === 0
                        ? 'text-white/50'
                        : 'text-[#f59e0b]'
                    }
                  >
                    {row.vote_variance ?? '—'}
                  </span>
                </td>
                <td className="px-4 py-3 text-center">
                  {row.is_overwrite ? (
                    <span className="font-black text-[#ef4444]">YES</span>
                  ) : (
                    <span className="text-white/30">—</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right text-xs text-white/45">
                  {new Date(row.computed_at).toLocaleTimeString()}
                </td>
                <td className="px-4 py-3 text-right">
                  {row.resolved_at ? (
                    <span className="rounded bg-[#10b981]/20 px-2 py-1 text-[10px] font-black text-[#6ee7b7]">
                      ✓ {row.resolution?.decision}
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold text-[#f59e0b]">
                      OPEN
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Inspector */}
      {inspector && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60">
          <div className="h-full w-full max-w-xl overflow-y-auto border-l border-white/15 bg-[#0f2942] p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[11px] font-bold tracking-[0.2em] text-[#d97706] uppercase">
                  Dual-document inspector
                </p>
                <h2 className="text-xl font-extrabold">
                  {inspector.pu_code}{' '}
                  <span className="text-sm font-bold text-white/40">
                    {inspector.ward_code}
                  </span>
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setInspector(null)}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-sm font-bold text-white/60 hover:bg-white/10"
              >
                Close
              </button>
            </div>

            <div className="mt-4 flex flex-wrap gap-2 text-xs">
              <span
                className="rounded px-2 py-1 font-black"
                style={{
                  backgroundColor: `${
                    STATE_COLOR[inspector.state] ?? '#64748b'
                  }26`,
                  color: STATE_COLOR[inspector.state] ?? '#94a3b8',
                }}
              >
                {inspector.state}
              </span>
              {inspector.is_overwrite && (
                <span className="rounded bg-[#dc2626]/25 px-2 py-1 font-black text-[#fca5a5]">
                  IReV FILE REPLACED
                </span>
              )}
              {inspector.resolved_at && (
                <span className="rounded bg-[#10b981]/25 px-2 py-1 font-black text-[#6ee7b7]">
                  ✓ {inspector.resolution?.decision}
                </span>
              )}
            </div>

            {/* Side-by-side images */}
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <p className="mb-1 text-[11px] font-bold tracking-wider text-white/50 uppercase">
                  Agent EC8A
                </p>
                {inspector.agent_ec8a_url ? (
                  <a
                    href={inspector.agent_ec8a_url}
                    target="_blank"
                    rel="noreferrer"
                    className="block overflow-hidden rounded-lg border border-white/15"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={inspector.agent_ec8a_url}
                      alt="Agent EC8A"
                      className="max-h-64 w-full object-contain bg-black/40"
                    />
                  </a>
                ) : (
                  <p className="rounded-lg border border-white/10 bg-black/30 p-4 text-center text-xs text-white/35">
                    no agent sheet
                  </p>
                )}
              </div>
              <div>
                <p className="mb-1 text-[11px] font-bold tracking-wider text-white/50 uppercase">
                  INEC IReV sheet
                </p>
                <a
                  href={inspector.irev_sheet_url}
                  target="_blank"
                  rel="noreferrer"
                  className="block overflow-hidden rounded-lg border border-white/15"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={inspector.irev_sheet_url}
                    alt="IReV sheet"
                    className="max-h-64 w-full object-contain bg-black/40"
                  />
                </a>
              </div>
            </div>

            {/* Variance + hashes */}
            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg bg-white/5 p-3">
                <p className="font-bold tracking-wider text-white/45 uppercase">
                  Vote variance
                </p>
                <p className="mt-1 text-2xl font-black tabular-nums text-[#f59e0b]">
                  {inspector.vote_variance ?? '—'}
                </p>
                {inspector.party_variance && (
                  <p className="mt-1 text-white/55">
                    {Object.entries(inspector.party_variance)
                      .map(([party, delta]) => `${party} ${delta}`)
                      .join(' · ')}
                  </p>
                )}
              </div>
              <div className="rounded-lg bg-white/5 p-3">
                <p className="font-bold tracking-wider text-white/45 uppercase">
                  SHA-256
                </p>
                <p className="mt-1 truncate font-mono text-[10px] text-[#6ee7b7]" title={inspector.agent_sha256 ?? ''}>
                  A {inspector.agent_sha256 ?? '—'}
                </p>
                <p className="truncate font-mono text-[10px] text-[#fbbf24]" title={inspector.irev_sha256}>
                  I {inspector.irev_sha256}
                </p>
              </div>
            </div>

            {/* Adjudication */}
            {inspector.resolved_at ? (
              <div className="mt-5 rounded-xl border border-[#10b981]/40 bg-[#10b981]/10 p-4 text-sm">
                <p className="font-bold text-[#6ee7b7]">
                  Adjudicated {new Date(inspector.resolved_at).toLocaleString()}
                </p>
                <p className="mt-1 text-white/60">
                  {inspector.resolution?.decision}
                  {inspector.resolution?.notes
                    ? ` — ${inspector.resolution.notes}`
                    : ''}
                </p>
              </div>
            ) : canResolve ? (
              <div className="mt-5">
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={2}
                  maxLength={500}
                  placeholder="Adjudication notes (optional, ≤500 chars)…"
                  className="w-full rounded-lg border border-white/15 bg-[#0a1f33] px-3 py-2 text-sm text-white/85 placeholder:text-white/30"
                />
                <div className="mt-3 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void resolve('ACCEPT_AGENT')}
                    className="rounded-lg bg-[#0f4c3a] px-3 py-2.5 text-xs font-black text-white transition hover:brightness-125 disabled:opacity-50"
                  >
                    Accept Agent
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void resolve('ACCEPT_IREV')}
                    className="rounded-lg bg-[#b45309] px-3 py-2.5 text-xs font-black text-white transition hover:brightness-125 disabled:opacity-50"
                  >
                    Accept IReV
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void resolve('ESCALATE_LEGAL')}
                    className="rounded-lg bg-[#7c3aed] px-3 py-2.5 text-xs font-black text-white transition hover:brightness-125 disabled:opacity-50"
                  >
                    Escalate Legal
                  </button>
                </div>
                <p className="mt-2 text-[10px] text-white/35">
                  Append-only audit · repeat resolves return 409 · MATCHED rows
                  cannot be adjudicated
                </p>
              </div>
            ) : (
              <p className="mt-5 text-xs text-white/40">
                Your role can inspect but not adjudicate
                (legal:resolve_reconciliation → LEGAL/ADMIN).
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
