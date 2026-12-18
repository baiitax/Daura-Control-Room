'use client';

/**
 * Clerk Verification Desk (FR-3.4 / App Flow screen 4): FIFO queue on the
 * left, split-screen inspector — zoomable/rotatable Form EC8A with
 * brightness slider vs agent-typed numbers + anomaly flags — and the
 * Approve / Reject / Flag action bar.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ClerkQueueItem } from '@daura/shared-types';
import { api } from '@/lib/api';
import { getSocket } from '@/lib/socket';

type Decision = 'VERIFIED' | 'REJECTED_UNCLEAR' | 'FLAGGED_DISPUTE';

export default function ClerkPage() {
  const [items, setItems] = useState<ClerkQueueItem[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Inspector controls
  const [zoom, setZoom] = useState(1);
  const [rotate, setRotate] = useState(0);
  const [brightness, setBrightness] = useState(100);

  const load = useCallback(() => {
    api<{ items: ClerkQueueItem[]; total: number }>('/api/v1/clerk/queue?limit=50')
      .then((data) => {
        setItems(data.items);
        setTotal(data.total);
        setSelectedId((current) =>
          current && data.items.some((i) => i.submission_id === current)
            ? current
            : (data.items[0]?.submission_id ?? null),
        );
        setError(null);
      })
      .catch((loadError) => setError((loadError as Error).message));
  }, []);

  useEffect(() => {
    load();
    const socket = getSocket();
    const onPvt = () => load();
    socket.on('pvt:updated', onPvt);
    return () => {
      socket.off('pvt:updated', onPvt);
    };
  }, [load]);

  const selected = useMemo(
    () => items.find((i) => i.submission_id === selectedId) ?? null,
    [items, selectedId],
  );

  async function decide(decision: Decision) {
    if (!selected || busy) return;
    setBusy(true);
    try {
      await api(`/api/v1/clerk/submissions/${selected.submission_id}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({
          decision,
          notes:
            decision === 'VERIFIED'
              ? 'Visually verified on clerk desk'
              : decision === 'REJECTED_UNCLEAR'
                ? 'Photo unclear — agent asked to retake'
                : 'Flagged for dispute resolution',
        }),
      });
      setNotice(
        decision === 'VERIFIED'
          ? `✓ ${selected.pu_code} verified`
          : decision === 'REJECTED_UNCLEAR'
            ? `△ ${selected.pu_code} rejected — re-upload SMS sent`
            : `! ${selected.pu_code} flagged`,
      );
      setTimeout(() => setNotice(null), 3000);
      setZoom(1);
      setRotate(0);
      setBrightness(100);
      load();
    } catch (decideError) {
      setError((decideError as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const parties: [string, number][] = selected
    ? Object.entries(selected.party_scores)
    : [];
  const sumParties = parties.reduce((sum, [, v]) => sum + v, 0);
  const sumsMatch = selected ? sumParties === selected.valid_votes : true;
  const overAccredited = selected
    ? selected.valid_votes + selected.rejected_votes > selected.accredited_voters
    : false;

  return (
    <div className="mx-auto flex max-w-[1800px] gap-4 p-5">
      {/* Queue */}
      <aside className="w-72 shrink-0">
        <div className="flex items-baseline justify-between">
          <h1 className="text-sm font-bold tracking-wider text-white/70 uppercase">
            Verification Queue
          </h1>
          <span className="text-xs font-bold text-[#d97706]">{total} pending</span>
        </div>
        {error && (
          <p className="mt-2 rounded bg-[#dc2626]/20 px-2 py-1.5 text-xs text-[#fca5a5]">
            {error}
          </p>
        )}
        <ul className="mt-3 space-y-2">
          {items.length === 0 && (
            <li className="rounded-xl border border-dashed border-white/15 p-6 text-center text-sm text-white/40">
              Queue clear — no SUBMITTED results
            </li>
          )}
          {items.map((item) => (
            <li key={item.submission_id}>
              <button
                type="button"
                onClick={() => {
                  setSelectedId(item.submission_id);
                  setZoom(1);
                  setRotate(0);
                  setBrightness(100);
                }}
                className={`w-full rounded-xl border p-3 text-left transition ${
                  item.submission_id === selectedId
                    ? 'border-[#d97706] bg-[#d97706]/10'
                    : 'border-white/10 bg-white/5 hover:border-white/25'
                }`}
              >
                <p className="text-sm font-extrabold">{item.pu_code}</p>
                <p className="truncate text-xs text-white/50">
                  {item.pu_name} · {item.lga_name}
                </p>
                <p className="mt-1 text-[11px] text-white/40">
                  {item.channel} · {item.agent_name}
                </p>
                {item.anomaly_flags.length > 0 && (
                  <p className="mt-1 text-[11px] font-bold text-[#f87171]">
                    ⚠ {item.anomaly_flags.join(', ')}
                  </p>
                )}
                {item.photo_missing && (
                  <p className="mt-1 text-[11px] font-bold text-[#f87171]">
                    NO PHOTO — voice call-back required
                  </p>
                )}
              </button>
            </li>
          ))}
        </ul>
      </aside>

      {/* Split-screen inspector */}
      <section className="flex min-w-0 flex-1 flex-col">
        {!selected ? (
          <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-white/15 text-white/40">
            Select a submission to inspect
          </div>
        ) : (
          <>
            <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-2">
              {/* Left: Form EC8A image controls */}
              <div className="flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/5">
                <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-2">
                  <h2 className="text-xs font-bold tracking-wider text-white/60 uppercase">
                    Form EC8A — {selected.pu_code}
                  </h2>
                  <div className="flex items-center gap-2 text-[11px] text-white/50">
                    <label className="flex items-center gap-1">
                      zoom
                      <input
                        type="range"
                        min={0.5}
                        max={3}
                        step={0.1}
                        value={zoom}
                        onChange={(e) => setZoom(Number(e.target.value))}
                        className="w-16 accent-[#d97706]"
                      />
                    </label>
                    <label className="flex items-center gap-1">
                      rotate
                      <input
                        type="range"
                        min={-180}
                        max={180}
                        step={5}
                        value={rotate}
                        onChange={(e) => setRotate(Number(e.target.value))}
                        className="w-16 accent-[#d97706]"
                      />
                    </label>
                    <label className="flex items-center gap-1">
                      light
                      <input
                        type="range"
                        min={40}
                        max={180}
                        value={brightness}
                        onChange={(e) => setBrightness(Number(e.target.value))}
                        className="w-16 accent-[#d97706]"
                      />
                    </label>
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-auto bg-[#0a1f33] p-3">
                  {selected.ec8a_url ? (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element -- presigned evidence URL */}
                      <img
                        src={selected.ec8a_url}
                        alt={`Form EC8A for ${selected.pu_code}`}
                        className="mx-auto max-w-full rounded transition-transform"
                        style={{
                          transform: `scale(${zoom}) rotate(${rotate}deg)`,
                          filter: `brightness(${brightness}%)`,
                        }}
                      />
                    </>
                  ) : (
                    <p className="p-6 text-center text-sm font-bold text-[#f87171]">
                      NO PHOTO — voice call-back required before this row can
                      be verified
                    </p>
                  )}
                </div>
                <div className="border-t border-white/10 px-4 py-2 text-[11px] text-white/40">
                  {selected.ec8a_sha256
                    ? `SHA-256 ${selected.ec8a_sha256.slice(0, 24)}… · 15-min signed URL`
                    : 'No EC8A evidence attached (SMS/USSD row)'}
                </div>
              </div>

              {/* Right: agent-typed numbers */}
              <div className="flex flex-col rounded-2xl border border-white/10 bg-white/5 p-4">
                <h2 className="text-xs font-bold tracking-wider text-white/60 uppercase">
                  Agent entry
                </h2>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <Metric label="Accredited" value={selected.accredited_voters} />
                  <Metric
                    label="Valid"
                    value={selected.valid_votes}
                    warn={!sumsMatch}
                  />
                  <Metric
                    label="Rejected"
                    value={selected.rejected_votes}
                    warn={overAccredited}
                  />
                </div>

                <h3 className="mt-4 text-xs font-bold tracking-wider text-white/60 uppercase">
                  Party scores
                </h3>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {parties.map(([party, votes]) => (
                    <div
                      key={party}
                      className="rounded-lg bg-[#0a1f33] px-2 py-2 text-center"
                    >
                      <p className="text-[11px] text-white/50">{party}</p>
                      <p className="text-lg font-extrabold tabular-nums">
                        {votes}
                      </p>
                    </div>
                  ))}
                </div>
                <p
                  className={`mt-2 text-xs font-bold ${sumsMatch ? 'text-[#10b981]' : 'text-[#f87171]'}`}
                >
                  Σ parties {sumParties} vs valid {selected.valid_votes}{' '}
                  {sumsMatch ? '✓' : '— MISMATCH'}
                </p>

                <h3 className="mt-4 text-xs font-bold tracking-wider text-white/60 uppercase">
                  Anomaly flags (auto)
                </h3>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {selected.anomaly_flags.length === 0 && (
                    <span className="text-xs text-white/40">None ✓</span>
                  )}
                  {selected.anomaly_flags.map((flag) => (
                    <span
                      key={flag}
                      className="rounded-full bg-[#dc2626]/20 px-2 py-0.5 text-[11px] font-bold text-[#fca5a5]"
                    >
                      {flag}
                    </span>
                  ))}
                </div>

                <dl className="mt-4 space-y-1 text-xs text-white/50">
                  <div className="flex justify-between">
                    <dt>Agent</dt>
                    <dd className="font-bold text-white/80">
                      {selected.agent_name}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Ward · LGA</dt>
                    <dd className="font-bold text-white/80">
                      {selected.ward_name} · {selected.lga_name}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Submitted</dt>
                    <dd className="font-bold text-white/80">
                      {new Date(selected.server_timestamp).toLocaleString()}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            {/* Action bar */}
            <div className="mt-4 flex items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide('VERIFIED')}
                className="min-h-[56px] flex-1 rounded-xl bg-[#0f4c3a] text-base font-extrabold text-white transition hover:brightness-110 disabled:opacity-40"
              >
                ✓ Approve &amp; Verify
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide('REJECTED_UNCLEAR')}
                className="min-h-[56px] flex-1 rounded-xl bg-[#d97706] text-base font-extrabold text-white transition hover:brightness-110 disabled:opacity-40"
              >
                △ Reject — Blurry Photo
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide('FLAGGED_DISPUTE')}
                className="min-h-[56px] flex-1 rounded-xl bg-[#dc2626] text-base font-extrabold text-white transition hover:brightness-110 disabled:opacity-40"
              >
                ! Flag Dispute
              </button>
            </div>
            {notice && (
              <p
                aria-live="polite"
                className="mt-2 rounded-lg bg-[#0f4c3a]/30 px-4 py-2 text-center text-sm font-bold text-[#6ee7b7]"
              >
                {notice}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function Metric({
  label,
  value,
  warn,
}: {
  label: string;
  value: number;
  warn?: boolean;
}) {
  return (
    <div
      className={`rounded-lg px-2 py-3 ${warn ? 'bg-[#dc2626]/20 ring-1 ring-[#dc2626]/50' : 'bg-[#0a1f33]'}`}
    >
      <p className="text-[11px] text-white/50">{label}</p>
      <p className="text-2xl font-extrabold tabular-nums">{value}</p>
    </div>
  );
}
