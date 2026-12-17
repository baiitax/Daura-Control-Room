/**
 * Serwist service worker entry (PRD FR-1.4 offline companion).
 *
 * @serwist/next injects the build manifest as `self.__SW_MANIFEST` — it lists
 * the precached static shell (JS/CSS/manifest). Data durability during
 * dead-zone operation is owned by the Dexie IndexedDB queue inside the app,
 * so the worker's job is shell availability + lifecycle control.
 *
 * Offline contract (audit 2026-12-17, PWA_GAP_ANALYSIS P0-1):
 *   1. The three route documents (/, /login, /result) are precached with a
 *      revision derived from the build manifest itself. The tag changes
 *      whenever ANY build asset changes, so a new service worker re-fetches
 *      the HTML at install time (always online) and the documents always
 *      reference the chunks of the SAME build — no stale-shell white screens
 *      when a device relaunches the app in a dead zone.
 *   2. A NetworkFirst navigation rule is the safety net for any future route
 *      that is not in the precache: fresh HTML while online, cached copy
 *      when the network is gone.
 *   3. navigationPreload is off: it would fire a wasted parallel network
 *      request for every navigation (2G data cost) that no handler consumes.
 *   4. P1-5: App Router flight payloads (`?_rsc=` GETs) get their own
 *      NetworkFirst cache. Client-side push/replace/back fetch these; with
 *      no cache they fail offline and the router falls back to a full
 *      document navigation — a reload that works only while every route
 *      happens to be precached and that discards client state (form
 *      inputs, scroll, in-memory router cache). With the flight cache the
 *      SPA stays intact offline, and navigation keeps working for routes
 *      whose documents were never precached at all.
 */
import { Serwist, NetworkFirst, type PrecacheEntry } from 'serwist';

declare global {
  // Injected at build time by @serwist/next (not present in development).
  var __SW_MANIFEST: readonly (string | PrecacheEntry)[] | undefined;
}

const manifest = [...(self.__SW_MANIFEST ?? [])];

/** Build-scoped tag: djb2 over the manifest — changes iff the build changes. */
const buildTag = (() => {
  let hash = 5381;
  const serialized = JSON.stringify(manifest);
  for (let i = 0; i < serialized.length; i++) {
    hash = ((hash << 5) + hash + serialized.charCodeAt(i)) >>> 0;
  }
  return `b${manifest.length}-${hash.toString(36)}`;
})();

/** Route documents that must survive a cold offline launch (P0-1). */
const ROUTES = ['/', '/login', '/result'];

const serwist = new Serwist({
  precacheEntries: [
    ...manifest,
    ...ROUTES.map((url) => ({ url, revision: buildTag })),
  ],
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: false,
  runtimeCaching: [
    {
      // P1-5 — App Router RSC flight payloads. Matched by the `?_rsc=`
      // query param (stable per route within a build — measured) or the
      // `RSC: 1` header. RSC responses carry
      // `Vary: rsc, next-router-state-tree, …`, and cache.match() honours
      // Vary by default — a back/forward fetch whose state-tree header
      // differs from the visit that warmed the entry would miss, so
      // ignoreVary is required for offline hits to land.
      matcher: ({ request, url, sameOrigin }) =>
        sameOrigin &&
        request.method === 'GET' &&
        (url.searchParams.has('_rsc') || request.headers.get('RSC') === '1'),
      handler: new NetworkFirst({
        cacheName: 'daura-rsc',
        networkTimeoutSeconds: 4,
        matchOptions: { ignoreVary: true },
      }),
    },
    {
      // Safety net for routes added after this file was written: documents
      // only, same-origin, network-first with a 4 s patience window.
      matcher: ({ request, sameOrigin }) =>
        sameOrigin && request.mode === 'navigate',
      handler: new NetworkFirst({
        cacheName: 'daura-pages-fallback',
        networkTimeoutSeconds: 4,
      }),
    },
  ],
});

serwist.addEventListeners();
