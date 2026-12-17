'use client';

/**
 * Determinate progress bar with optional target marker — used across the
 * wall, video wall and situation report for readiness / coverage / KPI-vs-target.
 */
export function ProgressBar({
  pct,
  target,
  tone = 'auto',
  height = 'h-2',
  label,
}: {
  /** 0–100 (values outside the range are clamped). */
  pct: number;
  /** Optional target line drawn as a vertical marker at this percent. */
  target?: number;
  /** 'auto' colours against the target (≥target green, ≥70 amber, else red). */
  tone?: 'auto' | 'good' | 'amber' | 'bad';
  height?: string;
  /** Optional left label rendered above the bar. */
  label?: string;
}) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  const color =
    tone === 'good'
      ? '#10b981'
      : tone === 'amber'
        ? '#f59e0b'
        : tone === 'bad'
          ? '#ef4444'
          : target !== undefined && clamped >= target
            ? '#10b981'
            : clamped >= 70
              ? '#f59e0b'
              : '#ef4444';

  return (
    <div className="w-full">
      {label !== undefined && (
        <div className="mb-1 flex items-baseline justify-between text-[11px]">
          <span className="font-semibold text-white/60">{label}</span>
          <span className="font-bold tabular-nums text-white/80">
            {clamped.toFixed(0)}%
            {target !== undefined && (
              <span className="ml-1 font-normal text-white/40">
                / {target}% tgt
              </span>
            )}
          </span>
        </div>
      )}
      <div className={`relative w-full overflow-hidden rounded-full bg-white/10 ${height}`}>
        <div
          className="h-full rounded-full transition-[width] duration-700 ease-out"
          style={{ width: `${clamped}%`, backgroundColor: color }}
        />
        {target !== undefined && (
          <span
            className="absolute top-0 h-full w-0.5 bg-white/80"
            style={{ left: `calc(${Math.min(100, target)}% - 1px)` }}
            title={`Target ${target}%`}
          />
        )}
      </div>
    </div>
  );
}
