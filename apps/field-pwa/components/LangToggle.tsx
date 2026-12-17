'use client';

/** Persistent EN/HA pill (App Flow §2.2 — instant label swap). */
import { useI18n, type Lang } from '@/lib/i18n';

export function LangToggle() {
  const { lang, setLang } = useI18n();

  const options: { value: Lang; label: string }[] = [
    { value: 'en', label: 'EN' },
    { value: 'ha', label: 'HA' },
  ];

  return (
    <div
      className="flex overflow-hidden rounded-full border border-slate-300 bg-white shadow-sm"
      role="group"
      aria-label="Language"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => setLang(option.value)}
          className={`min-h-[40px] px-3 text-sm font-bold ${
            lang === option.value
              ? 'bg-[#0f2942] text-white'
              : 'text-[#0f172a] hover:bg-slate-100'
          }`}
          aria-pressed={lang === option.value}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
