/**
 * Same-origin API client with single-flight refresh (FR-1.1) and
 * Idempotency-Key plumbing (invariant I-5). All paths are relative — the
 * Next rewrite proxies to the Field Write API.
 */
import { refreshSession, readSession, clearSession, type Session } from './session';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  /** True when the request never reached the server (offline / DNS / CORS). */
  readonly network: boolean;

  constructor(
    message: string,
    status: number,
    code: string,
    network = false,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.network = network;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
  session?: Session;
}

let refreshInFlight: Promise<Session> | null = null;

async function tryRefresh(session: Session): Promise<Session> {
  refreshInFlight ??= refreshSession(session).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function once<T>(path: string, opts: RequestOptions): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  if (opts.session) headers.Authorization = `Bearer ${opts.session.access_token}`;

  let response: Response;
  try {
    response = await fetch(path, {
      method: opts.method ?? 'POST',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError('Network unavailable', 0, 'NETWORK', true);
  }

  const payload = (await response.json().catch(() => null)) as
    | (T & { code?: string; message?: string })
    | null;

  if (!response.ok) {
    throw new ApiError(
      payload?.message ?? `HTTP ${response.status}`,
      response.status,
      payload?.code ?? `HTTP_${response.status}`,
      false,
    );
  }
  return payload as T;
}

/**
 * API call with transparent one-shot token refresh on 401. When the refresh
 * itself fails the session is cleared so the UI bounces to login.
 */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const session = opts.session ?? readSession();
  const authed: RequestOptions = { ...opts, session: session ?? undefined };
  try {
    return await once<T>(path, authed);
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 401 &&
      session &&
      !path.includes('/auth/')
    ) {
      try {
        const refreshed = await tryRefresh(session);
        return await once<T>(path, { ...opts, session: refreshed });
      } catch (refreshError) {
        clearSession();
        throw refreshError;
      }
    }
    throw error;
  }
}

/** Presigned PUT — goes straight to object storage, not through the API. */
export async function putPresigned(
  uploadUrl: string,
  blob: Blob,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob,
    });
  } catch {
    throw new ApiError('Upload network failure', 0, 'NETWORK', true);
  }
  if (!response.ok) {
    throw new ApiError(
      `Upload failed (HTTP ${response.status})`,
      response.status,
      'UPLOAD_FAILED',
      false,
    );
  }
}
