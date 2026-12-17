'use client';

/** Client-side provider shell: i18n + sync engine lifecycle. */
import { useEffect, type ReactNode } from 'react';
import { I18nProvider } from '@/lib/i18n';
import { startSyncEngine } from '@/lib/sync';

export function Providers({ children }: { children: ReactNode }) {
  useEffect(() => {
    startSyncEngine();
  }, []);

  return <I18nProvider>{children}</I18nProvider>;
}
