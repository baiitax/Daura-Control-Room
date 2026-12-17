'use client';

/**
 * Guided Form EC8A camera (App Flow §2.2): a live getUserMedia viewfinder
 * with the rectangular four-corner alignment frame and the plain-language
 * prompt, then an explicit preview step BEFORE compression. When the
 * camera cannot start (permission denied, insecure origin) the parent is
 * notified and falls back to the native gallery input.
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/lib/i18n';

interface CameraOverlayProps {
  onClose: () => void;
  /** Raw JPEG capture — the parent runs compression and the size chip. */
  onUsePhoto: (blob: Blob) => void;
  /** Camera could not start — parent opens the gallery picker. */
  onUnavailable: () => void;
}

export function CameraOverlay({
  onClose,
  onUsePhoto,
  onUnavailable,
}: CameraOverlayProps) {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [phase, setPhase] = useState<'live' | 'preview'>('live');
  const [shot, setShot] = useState<Blob | null>(null);
  const [shotUrl, setShotUrl] = useState<string | null>(null);

  function stopStream() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  async function start() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        attach();
      }
    } catch {
      onUnavailable();
      onClose();
    }
  }

  function attach() {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream || video.srcObject === stream) return;
    video.srcObject = stream;
    void video.play().catch(() => undefined);
  }

  // Mount: start the viewfinder. Retake re-enters 'live' with a fresh
  // <video> element — attach the stream once it has resolved.
  useEffect(() => {
    void start();
    return () => stopStream();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only
  }, []);

  useEffect(() => {
    if (phase === 'live') attach();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on phase flip
  }, [phase]);

  // Revoke the preview object URL when it changes or the overlay closes.
  useEffect(() => {
    return shotUrl ? () => URL.revokeObjectURL(shotUrl) : undefined;
  }, [shotUrl]);

  function shutter() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    stopStream();
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          onUnavailable();
          onClose();
          return;
        }
        setShot(blob);
        setShotUrl(URL.createObjectURL(blob));
        setPhase('preview');
      },
      'image/jpeg',
      0.95,
    );
  }

  function retake() {
    setShot(null);
    setShotUrl(null);
    setPhase('live');
    void start();
  }

  return (
    <div
      data-testid="camera-overlay"
      className="fixed inset-0 z-50 flex flex-col bg-black"
    >
      {phase === 'live' ? (
        <>
          <video
            ref={videoRef}
            data-testid="camera-video"
            autoPlay
            muted
            playsInline
            className="absolute inset-0 h-full w-full object-cover"
          />
          {/* Rectangular four-corner alignment frame (App Flow §2.2) */}
          <svg
            data-testid="camera-frame"
            viewBox="0 0 100 140"
            preserveAspectRatio="xMidYMid meet"
            className="pointer-events-none absolute inset-x-0 top-1/2 mx-auto h-[62%] w-[86%] -translate-y-1/2"
            aria-hidden="true"
          >
            <rect
              x="3"
              y="3"
              width="94"
              height="134"
              fill="none"
              stroke="rgba(255,255,255,0.85)"
              strokeWidth="1.5"
            />
            <path
              d="M3 32 V3 H32"
              fill="none"
              stroke="#f59e0b"
              strokeWidth="6"
              strokeLinecap="round"
            />
            <path
              d="M68 3 H97 V32"
              fill="none"
              stroke="#f59e0b"
              strokeWidth="6"
              strokeLinecap="round"
            />
            <path
              d="M97 108 V137 H68"
              fill="none"
              stroke="#f59e0b"
              strokeWidth="6"
              strokeLinecap="round"
            />
            <path
              d="M32 137 H3 V108"
              fill="none"
              stroke="#f59e0b"
              strokeWidth="6"
              strokeLinecap="round"
            />
          </svg>
          <div className="absolute inset-x-0 top-0 flex justify-between p-3">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[52px] rounded-xl bg-black/50 px-5 text-sm font-bold text-white"
            >
              {t('cancel')}
            </button>
          </div>
          <div className="absolute inset-x-0 bottom-0 space-y-3 bg-gradient-to-t from-black/85 to-transparent p-4 pb-6">
            <p
              data-testid="camera-prompt"
              className="rounded-xl bg-black/60 px-4 py-3 text-center text-sm font-semibold text-white"
            >
              {t('guidedOverlay')}
            </p>
            <div className="flex justify-center">
              <button
                type="button"
                data-testid="camera-shutter"
                aria-label={t('capturePhoto')}
                onClick={shutter}
                className="h-20 w-20 rounded-full border-4 border-white bg-white/30 active:bg-white/60"
              />
            </div>
          </div>
        </>
      ) : (
        <>
          {shotUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- local blob preview
            <img
              src={shotUrl}
              alt="Captured Form EC8A preview"
              data-testid="camera-preview"
              className="absolute inset-0 h-full w-full object-contain"
            />
          )}
          <div className="absolute inset-x-0 top-0 p-3">
            <p className="rounded-xl bg-black/60 px-4 py-3 text-center text-sm font-semibold text-white">
              {t('guidedOverlay')}
            </p>
          </div>
          <div className="absolute inset-x-0 bottom-0 grid grid-cols-2 gap-3 p-4 pb-6">
            <button
              type="button"
              data-testid="camera-retake"
              onClick={retake}
              className="min-h-[56px] rounded-xl border-2 border-white bg-black/50 text-base font-bold text-white"
            >
              {t('retake')}
            </button>
            <button
              type="button"
              data-testid="camera-use"
              onClick={() => {
                if (shot) onUsePhoto(shot);
              }}
              className="min-h-[56px] rounded-xl bg-[#0f4c3a] text-base font-bold text-white"
            >
              {t('usePhoto')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
