'use client';

/**
 * SOS drawer (PRD FR-1.5): one-tap categorized alert with optional note,
 * compressed photo and short voice note — enqueued to Dexie so it survives
 * dead zones (silent alert: no confirmation dialogs in the field).
 */
import { useRef, useState } from 'react';
import { newClientEventId, type OutboxItem } from '@/lib/db';
import { enqueueAndFlush } from '@/lib/sync';
import { useT, useI18n, type StringKey } from '@/lib/i18n';
import { compressForUpload, formatKb } from '@/lib/compress';

const CATEGORIES: { code: string; labelKey: StringKey }[] = [
  { code: 'BVAS_FAILURE', labelKey: 'bvasFailure' },
  { code: 'LATE_INEC_ARRIVAL', labelKey: 'lateInec' },
  { code: 'THUGGERY_DISRUPTION', labelKey: 'thuggery' },
  { code: 'VOTE_BUYING', labelKey: 'voteBuying' },
  { code: 'RESULT_TAMPERING', labelKey: 'tampering' },
  { code: 'AGENT_INTIMIDATION', labelKey: 'intimidation' },
];

const MAX_VOICE_MS = 15_000;

export function SosDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const { lang } = useI18n();
  const [category, setCategory] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [photoKb, setPhotoKb] = useState<number | null>(null);
  const [audio, setAudio] = useState<Blob | null>(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  function reset() {
    setCategory(null);
    setNote('');
    setPhoto(null);
    setPhotoKb(null);
    setAudio(null);
    setRecording(false);
    setError(null);
    setBusy(false);
  }

  function close() {
    reset();
    onClose();
  }

  async function pickPhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const { blob, bytes } = await compressForUpload(file);
      setPhoto(blob);
      setPhotoKb(formatKb(bytes));
      setError(null);
    } catch (compressionError) {
      setError((compressionError as Error).message);
    }
  }

  async function toggleRecording() {
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => chunksRef.current.push(event.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setAudio(new Blob(chunksRef.current, { type: 'audio/webm' }));
      };
      recorder.start();
      recorderRef.current = recorder;
      setRecording(true);
      window.setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
        setRecording(false);
      }, MAX_VOICE_MS);
    } catch {
      setError(lang === 'ha' ? 'Ba a iya samun murya' : 'Microphone unavailable');
    }
  }

  async function submit() {
    if (!category) return;
    setBusy(true);
    setError(null);
    try {
      const item: OutboxItem = {
        id: newClientEventId(),
        kind: 'sos',
        state: 'pending',
        payload: {
          client_event_id: '', // filled below — kept equal to item.id (I-5)
          category,
          ...(note.trim() ? { note: note.trim().slice(0, 160) } : {}),
          client_timestamp: new Date().toISOString(),
        },
        photoBlob: photo ?? undefined,
        audioBlob: audio ?? undefined,
        attempts: 0,
        nextAt: Date.now(),
        ts: Date.now(),
      };
      item.payload.client_event_id = item.id;
      await enqueueAndFlush(item);
      close();
    } catch (enqueueError) {
      setError((enqueueError as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-label={t('sosTitle')}
      onClick={close}
    >
      <div
        className="max-h-[85dvh] w-full overflow-y-auto rounded-t-3xl bg-white p-5 pb-8 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1.5 w-14 rounded-full bg-slate-300" />
        <h2 className="text-xl font-bold text-[#dc2626]">{t('sosTitle')}</h2>

        <div className="mt-4 grid grid-cols-2 gap-3">
          {CATEGORIES.map((entry) => (
            <button
              key={entry.code}
              type="button"
              onClick={() => setCategory(entry.code)}
              className={`min-h-[64px] rounded-xl border-2 px-3 py-3 text-left text-sm font-semibold leading-snug transition ${
                category === entry.code
                  ? 'border-[#dc2626] bg-red-50 text-[#dc2626]'
                  : 'border-slate-200 bg-slate-50 text-[#0f172a]'
              }`}
            >
              {t(entry.labelKey)}
            </button>
          ))}
        </div>

        <label className="mt-4 block text-sm font-semibold text-slate-600">
          {t('sosNote')}
          <input
            type="text"
            maxLength={160}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className="mt-1 min-h-[52px] w-full rounded-xl border border-slate-300 px-3 text-base text-[#0f172a]"
          />
        </label>

        <div className="mt-3 flex flex-wrap gap-3">
          <label className="min-h-[52px] cursor-pointer rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm font-semibold text-[#0f172a]">
            {t('sosPhoto')}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(event) => void pickPhoto(event)}
            />
          </label>
          <button
            type="button"
            onClick={() => void toggleRecording()}
            className={`min-h-[52px] rounded-xl border px-4 py-3 text-sm font-semibold ${
              recording
                ? 'border-[#dc2626] bg-red-50 text-[#dc2626]'
                : 'border-slate-300 bg-slate-50 text-[#0f172a]'
            }`}
          >
            {recording ? t('stopRecording') : t('sosVoice')}
          </button>
        </div>
        <div className="mt-2 flex flex-wrap gap-3 text-xs font-semibold text-slate-600" aria-live="polite">
          {photoKb !== null && <span>📷 {t('ready', photoKb)}</span>}
          {audio !== null && !recording && <span>🎙 ✓</span>}
          {recording && <span className="text-[#dc2626]">{t('recording')}</span>}
        </div>

        {error && (
          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-[#dc2626]">
            {error}
          </p>
        )}

        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={close}
            className="min-h-[52px] flex-1 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-600"
          >
            {t('close')}
          </button>
          <button
            type="button"
            disabled={!category || busy}
            onClick={() => void submit()}
            className="min-h-[52px] flex-[2] rounded-xl bg-[#dc2626] text-base font-bold text-white disabled:opacity-40"
          >
            {busy ? '…' : t('sendSos')}
          </button>
        </div>
      </div>
    </div>
  );
}
