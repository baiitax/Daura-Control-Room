import type { Request } from 'express';

/** SEC-04 (red-team): request metadata threaded into critical audit writes
 *  (actor + IP + server UTC per PRD FR-3.3). Mirrors field.controller's
 *  local metaOf — kept shared so clerk/incidents/irev stay consistent. */
export interface RequestMeta {
  ip: string;
  userAgent?: string;
}

export type MetaRequest = Request & { user?: unknown };

export function metaOf(req: MetaRequest): RequestMeta {
  return {
    ip: req.ip ?? req.socket.remoteAddress ?? 'unknown',
    userAgent: req.headers['user-agent'],
  };
}
