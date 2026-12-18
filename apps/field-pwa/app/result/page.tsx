'use client';

/**
 * Result Entry & EC8A Capture (App Flow §3 screen 2): large numeric inputs
 * with a custom ≥52 px keypad for the primary figures (P2-7), live
 * auto-sum checks incl. Accredited > Registered (P2-8, server flags
 * ACCREDITATION_ANOMALY), guided camera with four-corner frame + preview
 * step before compression (P2-6), offline-first submit through the Dexie
 * outbox, and an SMS failover prefill (App Flow §1.1).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { readSession, type Session } from '@/lib/session';
import { newClientEventId, latestReceipt, type Receipt } from '@/lib/db';
import { enqueueAndFlush } from '@/lib/sync';
import { compressForUpload, formatKb } from '@/lib/compress';
import { buildResSms, openSmsComposer } from '@/lib/sms';
import { useT, useI18n } from '@/lib/i18n';
import { LangToggle } from '@/components/LangToggle';
import { NumKeypad } from '@/components/NumKeypad';
import { CameraOverlay } from '@/components/CameraOverlay';

interface Figures {
  accredited: string;
  valid: string;
  rejected: string;
  apc: string;
  pdp: string;
  nnpp: string;
  lp: string;
  others: string;
}

const EMPTY: Figures = {
  accredited: '',
  valid: '',
  rejected: '',
  apc: '',
  pdp: '',
  nnpp: '',
  lp: '',
  others: '',
};

/** Primary figures edit through the keypad (P2-7); parties stay native. */
const PRIMARY_KEYS = ['accredited', 'valid', 'rejected'] as const;
type PrimaryKey = (typeof PRIMARY_KEYS)[number];

function isPrimaryKey(key: keyof Figures): key is PrimaryKey {
  return (PRIMARY_KEYS as readonly string[]).includes(key);
}

const KEYPAD_LABELS: Record<PrimaryKey, 'accredited' | 'validVotes' | 'rejected'> = {
  accredited: 'accredited',
  valid: 'validVotes',
  rejected: 'rejected',
};

function num(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0;
}

export default function ResultPage() {
  const router = useRouter();
  const t = useT();
  const { lang } = useI18n();
  const [session, setSession] = useState<Session | null>(null);
  const [figures, setFigures] = useState<Figures>(EMPTY);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [photoKb, setPhotoKb] = useState<number | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [keypadFor, setKeypadFor] = useState<PrimaryKey | null>(null);
  const [camOpen, setCamOpen] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<Receipt | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const stored = readSession();
    if (!stored) {
      router.replace('/login');
      return;
    }
    setSession(stored);
    // P2-9: opening the form starts a NEW entry session — the checklist's
    // "done" flag clears here and re-sets on the next successful queue.
    window.localStorage.removeItem('daura.result.done');
    void latestReceipt().then((row) => setLastReceipt(row));
  }, [router]);

  const accredited = num(figures.accredited);
  const valid = num(figures.valid);
  const rejected = num(figures.rejected);
  const partySum =
    num(figures.apc) + num(figures.pdp) + num(figures.nnpp) +
    num(figures.lp) + num(figures.others);
  const registered = session
    ? session.agent.assigned_pu.registered_voters
    : 0;

  const overAccredited = valid + rejected > accredited && accredited > 0;
  // P2-8: server flags ACCREDITATION_ANOMALY at ingestion — warn here but
  // never block, the clerk adjudicates anomalies (stale register, etc.).
  const overRegistered = accredited > registered;
  const partyMismatch = valid > 0 && partySum !== valid;

  const formComplete = useMemo(
    () =>
      accredited > 0 &&
      figures.valid !== '' &&
      figures.rejected !== '' &&
      partySum === valid &&
      !overAccredited,
    [accredited, figures, partySum, valid, overAccredited],
  );

  async function applyPhoto(file: File) {
    setPhotoError(null);
    try {
      const { blob, bytes } = await compressForUpload(file);
      setPhoto(blob);
      setPhotoKb(formatKb(bytes));
    } catch (compressionError) {
      setPhotoError((compressionError as Error).message);
      setPhoto(null);
      setPhotoKb(null);
    }
  }

  async function pickPhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    await applyPhoto(file);
  }

  /** P2-6: raw viewfinder capture — preview already confirmed, now compress. */
  async function useCameraPhoto(raw: Blob) {
    setCamOpen(false);
    await applyPhoto(
      new File([raw], 'ec8a-capture.jpg', { type: 'image/jpeg' }),
    );
  }

  /** Camera denied/unavailable → tell the agent and open the gallery. */
  function cameraUnavailable() {
    setPhotoError(t('cameraBlocked'));
    fileInputRef.current?.click();
  }

  async function submit() {
    if (!session || !formComplete || !photo || busy) return;
    setBusy(true);
    try {
      const gps = await new Promise<{ lat: number; lng: number } | null>((resolve) => {
        if (!('geolocation' in navigator)) return resolve(null);
        navigator.geolocation.getCurrentPosition(
          (pos) =>
            resolve({
              lat: Number(pos.coords.latitude.toFixed(6)),
              lng: Number(pos.coords.longitude.toFixed(6)),
            }),
          () => resolve(null),
          { enableHighAccuracy: true, timeout: 8_000, maximumAge: 60_000 },
        );
      });

      const id = newClientEventId();
      await enqueueAndFlush({
        id,
        kind: 'result',
        state: 'pending',
        payload: {
          pu_code: session.agent.assigned_pu.pu_code,
          accredited_voters: accredited,
          valid_votes: valid,
          rejected_votes: rejected,
          party_scores: {
            APC: num(figures.apc),
            PDP: num(figures.pdp),
            NNPP: num(figures.nnpp),
            LP: num(figures.lp),
            OTHERS: num(figures.others),
          },
          ...(gps ? { gps_lat: gps.lat, gps_lng: gps.lng } : {}),
          client_timestamp: new Date().toISOString(),
        },
        blob: photo,
        attempts: 0,
        nextAt: Date.now(),
        ts: Date.now(),
      });

      window.localStorage.setItem('daura.result.done', '1');
      setToast(t('queuedOk'));
      window.setTimeout(() => router.replace('/'), 1400);
    } catch (error) {
      setToast((error as Error).message);
      setBusy(false);
    }
  }

  function fields(): { key: keyof Figures; label: string }[] {
    return [
      { key: 'accredited', label: t('accredited') },
      { key: 'valid', label: t('validVotes') },
      { key: 'rejected', label: t('rejected') },
      { key: 'apc', label: t('apc') },
      { key: 'pdp', label: t('pdp') },
      { key: 'nnpp', label: t('nnpp') },
      { key: 'lp', label: t('lp') },
      { key: 'others', label: t('others') },
    ];
  }

  if (!session) {
    return (
      <main className="flex min-h-dvh items-center justify-center text-slate-600">
        …
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col">
      <header className="sticky top-0 z-40 flex items-center justify-between border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur">
        <div>
          <button
            type="button"
            onClick={() => router.replace('/')}
            className="text-sm font-semibold text-slate-600 underline"
          >
            ← {t('checklistTitle')}
          </button>
          <h1 className="text-lg font-extrabold text-[#0f172a]">
            {t('resultTitle')}
          </h1>
          <p className="text-xs font-semibold text-slate-600">
            {session.agent.assigned_pu.pu_code}
          </p>
        </div>
        <LangToggle />
      </header>

      <section className="flex-1 px-4 py-4">
        {/* P2-9: what was last submitted (P1-4 receipt, local-first) */}
        {lastReceipt && (
          <div
            data-testid="last-submitted"
            className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3"
          >
            <p className="text-xs font-bold uppercase tracking-wide text-[#0f4c3a]">
              {t('lastSubmitted')}
            </p>
            <p className="mt-1 text-sm font-semibold text-[#0f172a]">
              {lastReceipt.figures.accredited} · {lastReceipt.figures.valid} ·{' '}
              {lastReceipt.figures.rejected} ·{' '}
              {new Date(lastReceipt.submitted_at).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </p>
          </div>
        )}

        {/* Registered voters — read-only from the register */}
        <div className="mb-4 rounded-xl border border-slate-200 bg-white px-4 py-3">
          <p className="text-xs font-bold tracking-wide text-slate-700 uppercase">
            {t('registered')}
          </p>
          <p className="text-xl font-extrabold text-[#0f172a]">
            {registered.toLocaleString()}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {fields().map((field) => {
            const primary = isPrimaryKey(field.key);
            const active = keypadFor === field.key;
            return (
              <label
                key={field.key}
                className={`rounded-xl border-2 bg-white px-3 py-2 shadow-sm ${
                  primary
                    ? active
                      ? 'col-span-2 border-[#0f2942] ring-2 ring-[#0f2942]/25'
                      : 'border-slate-300 col-span-2'
                    : 'border-slate-200'
                }`}
              >
                <span className="text-xs font-bold text-slate-700">
                  {field.label}
                </span>
                <input
                  type="number"
                  // P2-7: primaries edit through the in-app keypad; 'none'
                  // keeps the varying OEM soft keyboard out of the way.
                  inputMode={primary ? 'none' : 'numeric'}
                  min={0}
                  value={figures[field.key]}
                  onFocus={() =>
                    setKeypadFor(isPrimaryKey(field.key) ? field.key : null)
                  }
                  onChange={(event) =>
                    setFigures((current) => ({
                      ...current,
                      [field.key]: event.target.value.replace(/\D/g, ''),
                    }))
                  }
                  className="min-h-[52px] w-full bg-transparent text-2xl font-extrabold text-[#0f172a] outline-none"
                />
              </label>
            );
          })}
        </div>

        {/* P2-7: large keypad for the focused primary figure */}
        {keypadFor && (
          <NumKeypad
            label={t(KEYPAD_LABELS[keypadFor])}
            value={figures[keypadFor]}
            onChange={(next) =>
              setFigures((current) => ({ ...current, [keypadFor]: next }))
            }
            onDone={() => setKeypadFor(null)}
          />
        )}

        {/* Live auto-sum checks (FR-1.3 + P2-8) */}
        <div aria-live="polite" className="mt-3 space-y-2">
          {overAccredited && (
            <p className="rounded-xl bg-red-50 px-4 py-3 text-sm font-bold text-[#dc2626]">
              {t('autoSumOver')}
            </p>
          )}
          {!overAccredited && overRegistered && (
            <p className="rounded-xl bg-red-50 px-4 py-3 text-sm font-bold text-[#dc2626]">
              {t('accreditedOverRegistered')}
            </p>
          )}
          {partyMismatch && !overAccredited && !overRegistered && (
            <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-bold text-[#92400e]">
              {t('partySumWarn')} ({partySum} ≠ {valid})
            </p>
          )}
          {formComplete && !photo && (
            <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-bold text-[#92400e]">
              {t('photoRequired')}
            </p>
          )}
        </div>

        {/* Guided camera capture (P2-6: viewfinder frame + preview step) */}
        <div className="mt-4 rounded-2xl border-2 border-dashed border-slate-300 bg-white p-4 shadow-sm">
          <p className="text-sm font-semibold text-slate-600">
            {t('guidedOverlay')}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-testid="open-camera"
              onClick={() => setCamOpen(true)}
              className="min-h-[56px] rounded-xl bg-[#0f2942] px-5 py-3 text-base font-bold text-white"
            >
              {photo ? t('retake') : t('capturePhoto')}
            </button>
            <label className="min-h-[52px] cursor-pointer rounded-xl border border-[#0f2942] px-4 py-3 text-sm font-bold text-[#0f2942]">
              {t('galleryPick')}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(event) => void pickPhoto(event)}
              />
            </label>
            {photoKb !== null && (
              <span
                className={`rounded-full px-3 py-1.5 text-sm font-bold ${
                  photoKb <= 200
                    ? 'bg-emerald-100 text-[#0f4c3a]'
                    : 'bg-red-100 text-[#dc2626]'
                }`}
              >
                ✓ {t('ready', photoKb)}
              </span>
            )}
          </div>
          {photoError && (
            <p className="mt-2 text-sm font-bold text-[#dc2626]">{photoError}</p>
          )}
          {photo && (
            // eslint-disable-next-line @next/next/no-img-element -- local blob preview
            <img
              src={URL.createObjectURL(photo)}
              alt="Form EC8A preview"
              className="mt-3 max-h-56 w-full rounded-lg border border-slate-200 object-contain"
            />
          )}
        </div>

        {toast && (
          <p
            aria-live="polite"
            className="mt-4 rounded-xl bg-[#0f2942] px-4 py-3 text-center text-sm font-semibold text-white"
          >
            {toast}
          </p>
        )}
      </section>

      {camOpen && (
        <CameraOverlay
          onClose={() => setCamOpen(false)}
          onUsePhoto={(blob) => void useCameraPhoto(blob)}
          onUnavailable={cameraUnavailable}
        />
      )}

      <div className="sticky bottom-0 space-y-2 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur">
        <button
          type="button"
          disabled={!formComplete || !photo || busy}
          onClick={() => void submit()}
          className="min-h-[56px] w-full rounded-xl bg-[#0f4c3a] text-lg font-extrabold text-white disabled:opacity-40"
        >
          {busy ? t('submitting') : t('submit')}
        </button>
        <button
          type="button"
          onClick={() => {
            void buildResSms(
              {
                accredited,
                valid,
                rejected,
                apc: num(figures.apc),
                pdp: num(figures.pdp),
                nnpp: num(figures.nnpp),
                lp: num(figures.lp),
                others: num(figures.others),
              },
              session?.agent.sms_secret,
            ).then(openSmsComposer);
          }}
          className="min-h-[52px] w-full rounded-xl border border-[#0f2942] bg-white text-base font-bold text-[#0f2942]"
        >
          {t('smsPrefill')}
        </button>
        <span className="sr-only">{lang}</span>
      </div>
    </main>
  );
}
