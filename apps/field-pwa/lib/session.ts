/**
 * Session + device binding (PRD FR-1.1): whitelisted phone + 6-digit PIN,
 * bound to a stable per-device fingerprint. The fingerprint is a SHA-256 of
 * canvas rendering + UA + screen — stable for the physical device, so
 * clearing browser storage does not silently re-bind the account (a real
 * device change still requires the Super Admin reset).
 */
import type { AgentIdentity } from '@daura/shared-types';

const SESSION_KEY = 'daura.session';
const FP_KEY = 'daura.fp';

export interface Session {
  access_token: string;
  refresh_token: string;
  agent: AgentIdentity;
  fp: string;
}

export function readSession(): Session | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Session;
  } catch {
    return null;
  }
}

export function writeSession(session: Session): void {
  window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  window.localStorage.removeItem(SESSION_KEY);
}

function canvasHash(): string {
  const canvas = document.createElement('canvas');
  canvas.width = 240;
  canvas.height = 40;
  const ctx = canvas.getContext('2d');
  if (!ctx) return 'no-canvas';
  ctx.textBaseline = 'top';
  ctx.font = '16px monospace';
  ctx.fillStyle = '#d97706';
  ctx.fillRect(0, 0, 240, 40);
  ctx.fillStyle = '#0f172a';
  ctx.fillText('daura-command::ec8a::2027', 4, 8);
  return canvas.toDataURL();
}

/** Stable device fingerprint (hex SHA-256), cached per install. */
export async function getDeviceFingerprint(): Promise<string> {
  const cached = window.localStorage.getItem(FP_KEY);
  if (cached) return cached;
  const material = [
    canvasHash(),
    navigator.userAgent,
    `${screen.width}x${screen.height}x${screen.colorDepth}`,
    navigator.language,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  ].join('|');
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(material),
  );
  const fp = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  window.localStorage.setItem(FP_KEY, fp);
  return fp;
}

interface LoginResponse {
  access_token: string;
  refresh_token: string;
  agent: AgentIdentity;
}

/** POST /api/v1/auth/agent-login and persist the session (FR-1.1). */
export async function login(
  phoneE164: string,
  pin: string,
): Promise<Session> {
  const fp = await getDeviceFingerprint();
  const response = await fetch('/api/v1/auth/agent-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      phone_e164: phoneE164,
      pin,
      device_fingerprint: fp,
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    | (LoginResponse & { code?: string; message?: string })
    | null;
  if (!response.ok || !payload || !('access_token' in payload)) {
    const code = payload?.code ?? 'LOGIN_FAILED';
    const message =
      payload?.message ??
      (response.status === 0 ? 'Network unavailable' : 'Login failed');
    throw Object.assign(new Error(message), { code, status: response.status });
  }
  const session: Session = {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    agent: payload.agent,
    fp,
  };
  writeSession(session);
  // P1-3: a fresh session removes the auth cause that parked failed outbox
  // rows (expired refresh after a long dead zone) — put them back in the
  // drain. Dynamic import keeps this module free of a static cycle with sync.
  void import('./sync')
    .then((m) => m.noteReauthenticated())
    .catch(() => undefined);
  return session;
}

/** Exchange the refresh token for a new pair; throws when unusable. */
export async function refreshSession(
  current: Session,
): Promise<Session> {
  const response = await fetch('/api/v1/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: current.refresh_token }),
  });
  if (!response.ok) {
    throw Object.assign(new Error('Session expired'), {
      code: 'REFRESH_FAILED',
      status: response.status,
    });
  }
  const payload = (await response.json()) as LoginResponse;
  const session: Session = {
    ...current,
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    agent: payload.agent,
  };
  writeSession(session);
  return session;
}
