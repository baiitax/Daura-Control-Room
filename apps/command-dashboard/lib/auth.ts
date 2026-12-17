'use client';

/** Desk session storage (command-api desk-login — no device binding). */
export interface DeskSession {
  access_token: string;
  refresh_token: string;
  user: { id: string; full_name: string; role: string };
}

const KEY = 'daura.cmd.session';

export function readSession(): DeskSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as DeskSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: DeskSession): void {
  window.localStorage.setItem(KEY, JSON.stringify(session));
}

export function clearSession(): void {
  window.localStorage.removeItem(KEY);
}

export async function deskLogin(
  phone: string,
  pin: string,
): Promise<DeskSession> {
  const response = await fetch('/api/v1/auth/desk-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone_e164: phone, pin }),
  });
  const body = (await response.json()) as DeskSession & {
    code?: string;
    message?: string;
  };
  if (!response.ok) {
    throw Object.assign(new Error(body.message ?? 'Login failed'), {
      status: response.status,
      code: body.code,
    });
  }
  saveSession(body);
  return body;
}

/** Roles allowed on each nav destination (PRD §3 matrix). */
export const NAV_VISIBILITY: Record<string, string[]> = {
  wall: ['EXEC', 'LGA_CMD', 'ADMIN'],
  'video-wall': ['EXEC', 'LGA_CMD', 'ADMIN'],
  analytics: ['EXEC', 'LGA_CMD', 'ADMIN'],
  lga: ['EXEC', 'LGA_CMD', 'ADMIN'],
  clerk: ['CLERK', 'ADMIN'],
  incidents: ['INCIDENT_OPS', 'LGA_CMD', 'WARD_SUP', 'ADMIN'],
  recons: ['LEGAL', 'ADMIN'],
  report: ['LEGAL', 'EXEC', 'ADMIN'],
  system: ['EXEC', 'ADMIN'],
};
