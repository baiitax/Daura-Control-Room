'use client';

/** Command-desk login (TRD §2.1 — phone + PIN, no device binding). */
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { deskLogin } from '@/lib/auth';

export default function LoginPage() {
  const router = useRouter();
  const [phone, setPhone] = useState('+234');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await deskLogin(phone.replace(/\s+/g, ''), pin);
      router.replace('/');
    } catch (loginError) {
      setError((loginError as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-white/5 p-8">
        <p className="text-xs font-bold tracking-[0.2em] text-[#d97706] uppercase">
          Decidido Limited
        </p>
        <h1 className="mt-2 text-3xl font-extrabold">Daura Command</h1>
        <p className="mt-1 text-sm text-white/60">
          Situation Room — command-desk sign in
        </p>

        <form onSubmit={(event) => void onSubmit(event)} className="mt-6">
          <label className="block text-xs font-bold tracking-wide text-white/50 uppercase">
            Phone
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              required
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              className="mt-1.5 min-h-[52px] w-full rounded-xl border border-white/15 bg-[#0f2942] px-4 text-lg text-white outline-none focus:border-[#d97706]"
            />
          </label>
          <label className="mt-4 block text-xs font-bold tracking-wide text-white/50 uppercase">
            PIN
            <input
              type="password"
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              required
              value={pin}
              onChange={(event) =>
                setPin(event.target.value.replace(/\D/g, ''))
              }
              className="mt-1.5 min-h-[52px] w-full rounded-xl border border-white/15 bg-[#0f2942] px-4 text-2xl tracking-[0.4em] text-white outline-none focus:border-[#d97706]"
            />
          </label>

          {error && (
            <p
              role="alert"
              className="mt-4 rounded-lg bg-[#dc2626]/20 px-3 py-2 text-sm font-semibold text-[#fca5a5]"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || pin.length !== 6}
            className="mt-6 min-h-[56px] w-full rounded-xl bg-[#0f4c3a] text-lg font-extrabold text-white transition hover:bg-[#0f4c3a]/90 disabled:opacity-40"
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </main>
  );
}
