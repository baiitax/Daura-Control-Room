'use client';

/** Login & device binding (App Flow §1.1 step 1). */
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { login } from '@/lib/session';
import { useT, useI18n } from '@/lib/i18n';
import { LangToggle } from '@/components/LangToggle';

export default function LoginPage() {
  const router = useRouter();
  const t = useT();
  const { lang } = useI18n();
  const [phone, setPhone] = useState('+234');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(phone.replace(/\s+/g, ''), pin);
      router.replace('/');
    } catch (loginError) {
      const message = (loginError as Error).message;
      setError(
        (loginError as { status?: number }).status === 0
          ? lang === 'ha'
            ? 'Ba a da yanar gizo — shiga ba zai yau ba'
            : 'No network connection — login needs connectivity once'
          : message,
      );
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-6">
      <div className="absolute top-4 right-4">
        <LangToggle />
      </div>

      <header className="text-center">
        <p className="text-sm font-semibold tracking-wide text-[#d97706] uppercase">
          Decidido Limited
        </p>
        <h1 className="mt-2 text-3xl font-bold text-[#0f172a]">{t('loginTitle')}</h1>
        <p className="mt-1 text-lg text-[#0f172a]/80">{t('loginSubtitle')}</p>
      </header>

      <form
        onSubmit={(event) => void onSubmit(event)}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
      >
        <label className="block text-sm font-semibold text-slate-600">
          {t('phone')}
          <input
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            required
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            className="mt-1 min-h-[56px] w-full rounded-xl border border-slate-300 px-3 text-lg text-[#0f172a]"
          />
        </label>

        <label className="mt-4 block text-sm font-semibold text-slate-600">
          {t('pin')}
          <input
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            pattern="\d{6}"
            maxLength={6}
            required
            value={pin}
            onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
            className="mt-1 min-h-[56px] w-full rounded-xl border border-slate-300 px-3 text-2xl tracking-[0.4em] text-[#0f172a]"
          />
        </label>

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-[#dc2626]"
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || pin.length !== 6}
          className="mt-5 min-h-[56px] w-full rounded-xl bg-[#0f4c3a] text-lg font-bold text-white disabled:opacity-40"
        >
          {busy ? t('loggingIn') : t('signIn')}
        </button>
      </form>
    </main>
  );
}
