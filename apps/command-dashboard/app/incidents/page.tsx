'use client';

/**
 * Incident Command & Dispatch Board (FR-5.3 / App Flow): real-time Kanban
 * OPEN → DISPATCHED → RESOLVED with LGA filter, severity badges, media
 * preview and one-click SMS/WhatsApp escalation to the assigned commander.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { IncidentDto } from '@daura/shared-types';
import { api } from '@/lib/api';
import { getSocket } from '@/lib/socket';

const COLUMNS: { status: IncidentDto['status']; title: string; color: string }[] =
  [
    { status: 'OPEN', title: 'NEW · Open', color: '#dc2626' },
    { status: 'DISPATCHED', title: 'ASSIGNED · Dispatched', color: '#d97706' },
    { status: 'RESOLVED', title: 'RESOLVED', color: '#10b981' },
  ];

const SEVERITY_STYLE: Record<string, string> = {
  CRITICAL: 'bg-[#dc2626] text-white',
  HIGH: 'bg-[#f87171] text-[#7f1d1d]',
  MEDIUM: 'bg-[#f59e0b] text-[#78350f]',
  LOW: 'bg-[#94a3b8] text-[#1e293b]',
};

export default function IncidentsPage() {
  const [items, setItems] = useState<IncidentDto[]>([]);
  const [total, setTotal] = useState(0);
  const [lgaFilter, setLgaFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const load = useCallback(() => {
    const params = new URLSearchParams({ limit: '100' });
    if (lgaFilter) params.set('lga_id', lgaFilter);
    if (severityFilter) params.set('severity', severityFilter);
    api<{ items: IncidentDto[]; total: number }>(
      `/api/v1/incidents?${params.toString()}`,
    )
      .then((data) => {
        setItems(data.items);
        setTotal(data.total);
        setError(null);
      })
      .catch((loadError) => setError((loadError as Error).message));
  }, [lgaFilter, severityFilter]);

  useEffect(() => {
    load();
    const socket = getSocket();
    const onEvent = () => load();
    socket.on('incident:created', onEvent);
    socket.on('incident:updated', onEvent);
    return () => {
      socket.off('incident:created', onEvent);
      socket.off('incident:updated', onEvent);
    };
  }, [load]);

  const byStatus = useMemo(() => {
    const map: Record<string, IncidentDto[]> = {
      OPEN: [],
      DISPATCHED: [],
      RESOLVED: [],
    };
    for (const item of items) map[item.status]?.push(item);
    return map;
  }, [items]);

  async function move(incident: IncidentDto, status: 'DISPATCHED' | 'RESOLVED') {
    try {
      await api(`/api/v1/incidents/${incident.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          note:
            status === 'DISPATCHED'
              ? 'Dispatched from Situation Room board'
              : 'Resolved from Situation Room board',
        }),
      });
      setNotice(
        `${incident.category} → ${status === 'DISPATCHED' ? 'assigned' : 'resolved'}`,
      );
      setTimeout(() => setNotice(null), 2500);
      load();
    } catch (moveError) {
      setError((moveError as Error).message);
    }
  }

  const lgas = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of items) {
      if (item.lga_code) seen.set(item.lga_code, item.lga_code);
    }
    return [...seen.keys()].sort();
  }, [items]);

  return (
    <div className="mx-auto max-w-[1800px] p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold">Incident Command Board</h1>
          <p className="text-sm text-white/50">
            {total} incidents · real-time via Socket.io
          </p>
        </div>
        <div className="flex gap-2">
          <select
            value={lgaFilter}
            onChange={(event) => setLgaFilter(event.target.value)}
            className="min-h-[40px] rounded-lg border border-white/15 bg-[#0f2942] px-3 text-sm font-bold text-white"
          >
            <option value="">All LGAs</option>
            {lgas.map((code) => (
              <option key={code} value={code.split('/')[1] ?? ''}>
                {code}
              </option>
            ))}
          </select>
          <select
            value={severityFilter}
            onChange={(event) => setSeverityFilter(event.target.value)}
            className="min-h-[40px] rounded-lg border border-white/15 bg-[#0f2942] px-3 text-sm font-bold text-white"
          >
            <option value="">All severities</option>
            {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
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

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {COLUMNS.map((column) => (
          <section
            key={column.status}
            className="rounded-2xl border border-white/10 bg-white/5 p-3"
          >
            <header
              className="mb-3 rounded-lg px-3 py-2 text-sm font-extrabold tracking-wide uppercase"
              style={{ backgroundColor: `${column.color}33`, color: column.color }}
            >
              {column.title} · {(byStatus[column.status] ?? []).length}
            </header>
            <ul className="space-y-3">
              {(byStatus[column.status] ?? []).map((incident) => (
                <li
                  key={incident.id}
                  className="rounded-xl border border-white/10 bg-[#0a1f33] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${SEVERITY_STYLE[incident.severity] ?? ''}`}
                    >
                      {incident.severity}
                    </span>
                    <span className="text-[11px] text-white/40">
                      {new Date(incident.opened_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="mt-2 text-sm font-extrabold">
                    {incident.category.replaceAll('_', ' ')}
                  </p>
                  <p className="mt-1 text-xs leading-snug text-white/60">
                    {incident.description}
                  </p>
                  <p className="mt-1.5 text-[11px] text-white/40">
                    {incident.pu_code ?? '—'} · {incident.lga_code ?? 'no LGA'}{' '}
                    · {incident.channel} · by {incident.reporter_name}
                  </p>

                  {incident.media_urls.length > 0 && (
                    <div className="mt-2 flex gap-2">
                      {incident.media_urls.slice(0, 3).map((url) => (
                        // eslint-disable-next-line @next/next/no-img-element -- presigned media
                        <img
                          key={url}
                          src={url}
                          alt="incident media"
                          className="h-14 w-14 cursor-pointer rounded-md border border-white/20 object-cover"
                          onClick={() => setPreview(url)}
                        />
                      ))}
                    </div>
                  )}

                  {incident.gps_lat !== null && incident.gps_lng !== null && (
                    <a
                      href={`https://www.openstreetmap.org/?mlat=${incident.gps_lat}&mlon=${incident.gps_lng}#map=16/${incident.gps_lat}/${incident.gps_lng}`}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-1.5 inline-block text-[11px] font-bold text-[#60a5fa] underline"
                    >
                      📍 {incident.gps_lat.toFixed(4)},{' '}
                      {incident.gps_lng.toFixed(4)}
                    </a>
                  )}

                  {incident.assigned_to_name && (
                    <p className="mt-1.5 text-[11px] text-white/50">
                      → {incident.assigned_to_name}
                    </p>
                  )}

                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {incident.assigned_to_phone && (
                      <>
                        <a
                          href={`sms:${incident.assigned_to_phone}?&body=${encodeURIComponent(
                            `DAURA ESCALATION: ${incident.category} at ${incident.pu_code ?? incident.lga_code ?? 'unknown'} — ${incident.description.slice(0, 100)}`,
                          )}`}
                          className="rounded-md bg-white/10 px-2 py-1 text-[11px] font-bold hover:bg-white/20"
                        >
                          📩 SMS
                        </a>
                        <a
                          href={`https://wa.me/${incident.assigned_to_phone.replace('+', '')}?text=${encodeURIComponent(
                            `DAURA ESCALATION: ${incident.category} at ${incident.pu_code ?? incident.lga_code ?? 'unknown'} — ${incident.description.slice(0, 100)}`,
                          )}`}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-md bg-[#0f4c3a] px-2 py-1 text-[11px] font-bold hover:brightness-110"
                        >
                          WhatsApp
                        </a>
                      </>
                    )}
                    {incident.status === 'OPEN' && (
                      <button
                        type="button"
                        onClick={() => void move(incident, 'DISPATCHED')}
                        className="rounded-md bg-[#d97706] px-2 py-1 text-[11px] font-extrabold text-white hover:brightness-110"
                      >
                        Dispatch →
                      </button>
                    )}
                    {incident.status === 'DISPATCHED' && (
                      <button
                        type="button"
                        onClick={() => void move(incident, 'RESOLVED')}
                        className="rounded-md bg-[#0f4c3a] px-2 py-1 text-[11px] font-extrabold text-white hover:brightness-110"
                      >
                        Resolve ✓
                      </button>
                    )}
                  </div>
                </li>
              ))}
              {(byStatus[column.status] ?? []).length === 0 && (
                <li className="rounded-xl border border-dashed border-white/10 p-5 text-center text-xs text-white/30">
                  Empty
                </li>
              )}
            </ul>
          </section>
        ))}
      </div>

      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6"
          onClick={() => setPreview(null)}
          role="dialog"
          aria-modal="true"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- presigned media */}
          <img
            src={preview}
            alt="incident media preview"
            className="max-h-full max-w-full rounded-xl"
          />
        </div>
      )}
    </div>
  );
}
