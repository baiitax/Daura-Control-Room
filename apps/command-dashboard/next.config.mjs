// Daura Command — Situation Room dashboard (TRD §1: command.dauracommand.ng).
// `/api` is rewritten server-side to command-api so the browser only ever
// talks to this origin (same pattern as the field PWA).
const CMD_API_URL = process.env.CMD_API_URL ?? 'http://127.0.0.1:4002';

export default {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${CMD_API_URL}/api/:path*`,
      },
    ];
  },
};
