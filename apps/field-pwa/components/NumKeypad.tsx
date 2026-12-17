'use client';

/**
 * Large numeric keypad (App Flow §3 screen 2, §2.2 touch targets): the
 * three primary figures are entered through fixed ≥52 px keys instead of
 * the OEM soft keyboard, whose size and layout vary across budget Android
 * devices. Party scores keep their native inputs (secondary fields, the
 * gap analysis scopes the keypad to Accredited/Valid/Rejected).
 */
import { useT } from '@/lib/i18n';

interface NumKeypadProps {
  /** Label of the figure being edited — shown in the panel header. */
  label: string;
  value: string;
  onChange: (next: string) => void;
  onDone: () => void;
}

const ROWS: readonly (readonly string[])[] = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['⌫', '0', 'C'],
];

/** Figures never approach 7 digits (registered voters are 4). */
const MAX_DIGITS = 7;

export function NumKeypad({ label, value, onChange, onDone }: NumKeypadProps) {
  const t = useT();

  function press(key: string) {
    if (key === '⌫') {
      onChange(value.slice(0, -1));
      return;
    }
    if (key === 'C') {
      onChange('');
      return;
    }
    if (value.length >= MAX_DIGITS) return;
    onChange(value + key);
  }

  return (
    <div
      data-testid="num-keypad"
      className="mt-3 rounded-2xl border-2 border-[#0f2942] bg-white p-3 shadow-sm"
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="truncate text-xs font-bold uppercase tracking-wide text-slate-600">
          {label}
        </p>
        <button
          type="button"
          data-testid="keypad-done"
          onClick={onDone}
          className="min-h-[52px] shrink-0 rounded-xl bg-[#0f2942] px-6 text-sm font-bold text-white"
        >
          {t('keypadDone')}
        </button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {ROWS.flat().map((key) => (
          <button
            key={key}
            type="button"
            data-testid={
              key === '⌫'
                ? 'key-backspace'
                : key === 'C'
                  ? 'key-clear'
                  : undefined
            }
            aria-label={key === '⌫' ? 'Backspace' : key === 'C' ? 'Clear' : undefined}
            onClick={() => press(key)}
            className="min-h-[52px] rounded-xl border border-slate-200 bg-slate-50 text-2xl font-extrabold text-[#0f172a] active:bg-slate-200"
          >
            {key}
          </button>
        ))}
      </div>
    </div>
  );
}
