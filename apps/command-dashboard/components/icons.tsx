'use client';

/** Inline SVG icon set for the sidebar nav (no external icon dependency). */
import type { ReactElement, SVGProps } from 'react';

const PATHS: Record<string, ReactElement> = {
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  tv: (
    <>
      <rect x="2.5" y="6" width="19" height="13" rx="2" />
      <path d="M8 2.5 12 6l4-3.5" />
    </>
  ),
  chart: (
    <>
      <path d="M4 20V10" />
      <path d="M10 20V4" />
      <path d="M16 20v-7" />
      <path d="M21 20H3" />
    </>
  ),
  map: (
    <>
      <path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5 9 4Z" />
      <path d="M9 4v13" />
      <path d="M15 6.5v13" />
    </>
  ),
  check: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
      <path d="m8 12.5 3 3 5.5-6.5" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5 2.8 19.5h18.4L12 3.5Z" />
      <path d="M12 10v4.5" />
      <path d="M12 17.4v.1" />
    </>
  ),
  scale: (
    <>
      <path d="M12 3.5v17" />
      <path d="M6.5 6.5h11" />
      <path d="M4 14 6.5 7 9 14" />
      <path d="m15 14 2.5-7L20 14" />
      <path d="M8.5 20.5h7" />
    </>
  ),
  file: (
    <>
      <path d="M6 3.5h8l4 4v13H6v-17Z" />
      <path d="M14 3.5v4h4" />
      <path d="M9 13h6" />
      <path d="M9 16.5h6" />
    </>
  ),
  server: (
    <>
      <rect x="3.5" y="4" width="17" height="6.5" rx="1.5" />
      <rect x="3.5" y="13.5" width="17" height="6.5" rx="1.5" />
      <path d="M7 7.2v.1" />
      <path d="M7 16.7v.1" />
    </>
  ),
  logout: (
    <>
      <path d="M14 4.5H6.5v15H14" />
      <path d="M11 12h9.5" />
      <path d="m17 8.5 3.5 3.5L17 15.5" />
    </>
  ),
  back: (
    <>
      <path d="M10 5.5 4.5 11 10 16.5" />
      <path d="M4.5 11H15a4.5 4.5 0 0 1 0 9h-3" />
    </>
  ),
};

export function Icon({
  name,
  ...rest
}: { name: keyof typeof PATHS | string } & SVGProps<SVGSVGElement>) {
  const path = PATHS[name];
  if (!path) return null;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...rest}
    >
      {path}
    </svg>
  );
}
