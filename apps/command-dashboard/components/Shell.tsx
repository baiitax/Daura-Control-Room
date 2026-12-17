'use client';

/** Situation Room shell: role-aware left sidebar + session gate (App Flow §2). */
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  clearSession,
  NAV_VISIBILITY,
  readSession,
  type DeskSession,
} from '@/lib/auth';
import { disconnectSocket } from '@/lib/socket';
import { Icon } from '@/components/icons';

const TABS = [
  { href: '/', label: 'Wall Display', key: 'wall', icon: 'grid' },
  { href: '/video-wall', label: 'Video Wall', key: 'video-wall', icon: 'tv' },
  { href: '/analytics', label: 'Analytics', key: 'analytics', icon: 'chart' },
  { href: '/lga', label: 'LGA Drill-down', key: 'lga', icon: 'map' },
  { href: '/clerk', label: 'Clerk Desk', key: 'clerk', icon: 'check' },
  { href: '/incidents', label: 'Incidents', key: 'incidents', icon: 'alert' },
  {
    href: '/reconciliations',
    label: 'Reconciliation',
    key: 'recons',
    icon: 'scale',
  },
  { href: '/report', label: 'Situation Report', key: 'report', icon: 'file' },
  { href: '/system', label: 'System Health', key: 'system', icon: 'server' },
] as const;

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<DeskSession | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const stored = readSession();
    if (!stored && pathname !== '/login') {
      router.replace('/login');
      return;
    }
    setSession(stored);
    setReady(true);
  }, [pathname, router]);

  if (pathname === '/login') return <>{children}</>;
  if (!ready || !session) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-white/60">
        …
      </div>
    );
  }

  const visible = TABS.filter((tab) =>
    NAV_VISIBILITY[tab.key]?.includes(session.user.role),
  );

  return (
    <div className="flex h-dvh overflow-hidden">
      {/* ── Left sidebar: brand · nav · session ───────────────────── */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-white/10 bg-[#0f2942]">
        <div className="border-b border-white/10 px-4 py-4">
          <p className="text-[10px] font-bold tracking-[0.22em] text-[#d97706] uppercase">
            Decidido
          </p>
          <p className="text-base font-extrabold tracking-tight">Daura Command</p>
          <p className="text-[10px] tracking-wider text-white/40 uppercase">
            Situation Room
          </p>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3">
          {visible.map((tab) => {
            const active =
              pathname === tab.href ||
              (tab.href !== '/' && pathname.startsWith(tab.href));
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-bold transition ${
                  active
                    ? 'bg-white/15 text-white shadow-[inset_3px_0_0_#d97706]'
                    : 'text-white/55 hover:bg-white/5 hover:text-white'
                }`}
              >
                <Icon name={tab.icon} className="h-4.5 w-4.5 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-3">
          <div className="mb-2 flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#d97706]/25 text-xs font-black text-[#fbbf24]">
              {session.user.full_name
                .split(' ')
                .map((part) => part[0])
                .slice(0, 2)
                .join('')}
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-bold text-white/85">
                {session.user.full_name}
              </p>
              <p className="text-[10px] font-bold tracking-wider text-[#d97706] uppercase">
                {session.user.role}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              clearSession();
              disconnectSocket();
              router.replace('/login');
            }}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-xs font-bold text-white/65 transition hover:bg-white/10 hover:text-white"
          >
            <Icon name="logout" className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      {/* ── Content region (pages own their headers) ──────────────── */}
      <main className="min-w-0 flex-1 overflow-y-auto bg-[#0f2942]">
        {children}
      </main>
    </div>
  );
}
