// Daura Command — Field PWA Next.js config (TRD §1: agent.dauracommand.ng)
// Serwist provides the service worker that keeps the agent app fully
// operational offline (PRD FR-1.4).
//
// All API traffic stays same-origin: the browser calls relative /api/v1/…
// and Next rewrites proxy to the Field Write API — browser code never
// hardcodes a backend host (works behind any deployment topology).
import withSerwistInit from '@serwist/next';

const withSerwistConfig = withSerwistInit({
  swSrc: 'app/sw.ts',
  swDest: 'public/sw.js',
  // Service worker is still registered in production only; dev relies on the
  // Dexie IndexedDB queue without SW caching to avoid stale module graphs.
  disable: process.env.NODE_ENV === 'development',
});

const FIELD_API_URL = process.env.FIELD_API_URL ?? 'http://127.0.0.1:4001';

export default withSerwistConfig({
  reactStrictMode: true,
  poweredByHeader: false,
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${FIELD_API_URL}/api/:path*`,
      },
    ];
  },
});
