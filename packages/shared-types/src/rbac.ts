/**
 * Daura Command — role-based access control matrix.
 *
 * Source of truth: PRD §3 (role permissions & data visibility table) and
 * TRD §2.4 (endpoint role matrix). Rule #1 of the security model:
 * Polling Unit Agents are bound to a single `pu_code` + `device_fingerprint`
 * + `phone_e164` whitelist and must NEVER reach Ward/LGA/Zone vote totals.
 *
 * This module is pure data + pure functions so the same matrix enforces
 * behaviour in NestJS guards, the PWA route guards, and tests.
 */

import { USER_ROLES, type UserRole } from './enums';

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export const CAPABILITIES = [
  // Field (PU_AGENT only — bound to own PU)
  'field:check_in',
  'field:submit_result',
  'field:sos',
  // Ward Supervisor
  'ward:view_status',
  'ward:upload_ec8b',
  // LGA Commander
  'lga:view_status',
  'lga:upload_ec8c',
  'lga:dispatch_incident',
  // Verification desk
  'clerk:verify_submission',
  'clerk:view_queue',
  // Incident desk
  'incident:view_feed',
  'incident:update_lifecycle',
  // Legal & audit
  'legal:view_reconciliation',
  'legal:resolve_reconciliation',
  'legal:view_hash_trail',
  'legal:export_dossier',
  // Executive
  'exec:dashboard',
  // Admin
  'admin:provision_users',
  'admin:configure_irev',
  'admin:feature_flags',
  'admin:system_health',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/**
 * PRD §3 permission matrix. Every role lists exactly the capabilities it may
 * exercise — anything absent is denied (least privilege).
 */
export const ROLE_CAPABILITIES: Record<UserRole, readonly Capability[]> = {
  PU_AGENT: ['field:check_in', 'field:submit_result', 'field:sos'],
  WARD_SUP: ['ward:view_status', 'ward:upload_ec8b', 'incident:view_feed'],
  LGA_CMD: [
    'lga:view_status',
    'lga:upload_ec8c',
    'lga:dispatch_incident',
    'incident:view_feed',
    'incident:update_lifecycle',
    // TRD §2.4 grants LGA_CMD `/dashboard/summary`; the dashboard service
    // scopes the response to the commander's own LGA (never zone figures).
    'exec:dashboard',
  ],
  CLERK: ['clerk:view_queue', 'clerk:verify_submission'],
  INCIDENT_OPS: ['incident:view_feed', 'incident:update_lifecycle'],
  LEGAL: [
    'legal:view_reconciliation',
    'legal:resolve_reconciliation',
    'legal:view_hash_trail',
    'legal:export_dossier',
  ],
  EXEC: ['exec:dashboard'],
  ADMIN: [
    'field:check_in',
    'field:submit_result',
    'field:sos',
    'ward:view_status',
    'ward:upload_ec8b',
    'lga:view_status',
    'lga:upload_ec8c',
    'lga:dispatch_incident',
    'clerk:view_queue',
    'clerk:verify_submission',
    'incident:view_feed',
    'incident:update_lifecycle',
    'legal:view_reconciliation',
    'legal:resolve_reconciliation',
    'legal:view_hash_trail',
    'legal:export_dossier',
    'exec:dashboard',
    'admin:provision_users',
    'admin:configure_irev',
    'admin:feature_flags',
    'admin:system_health',
  ],
};

/** Least-privilege capability check (never throws). */
export function can(role: UserRole, capability: Capability): boolean {
  return ROLE_CAPABILITIES[role].includes(capability);
}

/** Throwing variant for guards — use at the edge, `can()` in logic. */
export function assertCan(
  role: UserRole,
  capability: Capability,
): asserts role is UserRole {
  if (!can(role, capability)) {
    throw new RbacDeniedError(role, capability);
  }
}

export class RbacDeniedError extends Error {
  readonly role: UserRole;
  readonly capability: Capability;

  constructor(role: UserRole, capability: Capability) {
    super(`RBAC denied: role ${role} lacks capability ${capability}`);
    this.name = 'RbacDeniedError';
    this.role = role;
    this.capability = capability;
  }
}

// ---------------------------------------------------------------------------
// Data visibility scopes (PRD §3 — "Permissions & Data Visibility")
// ---------------------------------------------------------------------------

/**
 * Furthest geographic scope a role may observe for operational status.
 * `PU` is always the agent's single assigned polling unit.
 */
export type DataScope = 'PU' | 'WARD' | 'LGA' | 'ZONE' | 'NONE';

export const ROLE_DATA_SCOPE: Record<UserRole, DataScope> = {
  PU_AGENT: 'PU',
  WARD_SUP: 'WARD',
  LGA_CMD: 'LGA',
  CLERK: 'ZONE',
  INCIDENT_OPS: 'ZONE',
  LEGAL: 'ZONE',
  EXEC: 'ZONE',
  ADMIN: 'ZONE',
};

/**
 * Roles allowed to receive AGGREGATED vote totals (Ward/LGA/Zone PVT or IReV
 * figures). PRD §3 is explicit: a PU_AGENT must never see Ward, LGA, or Zone
 * vote totals — a lost field device must not leak the race. Ward Supervisors
 * and Incident Officers are also excluded from aggregates: they manage status
 * and incidents, not tallies (TRD §2.4 grants `/dashboard/summary` only to
 * EXEC, LGA_CMD, ADMIN; LEGAL/CLERK reach figures through their own scoped
 * endpoints).
 */
export const ROLES_WITH_AGGREGATE_VOTE_VISIBILITY: readonly UserRole[] = [
  'LGA_CMD',
  'CLERK',
  'LEGAL',
  'EXEC',
  'ADMIN',
];

export function canViewAggregateVotes(role: UserRole): boolean {
  return ROLES_WITH_AGGREGATE_VOTE_VISIBILITY.includes(role);
}

// ---------------------------------------------------------------------------
// Endpoint access matrix (TRD §2 / §2.4)
// ---------------------------------------------------------------------------

export type EndpointAccess =
  | { readonly kind: 'public' }
  | { readonly kind: 'gateway' } // webhook signature + sender whitelist
  | { readonly kind: 'role'; readonly roles: readonly UserRole[] };

/**
 * Method+path → access rule. Field endpoints are PU_AGENT-only by contract;
 * gateway endpoints authenticate via provider signature instead of JWT.
 */
export const API_ACCESS: Readonly<Record<string, EndpointAccess>> = {
  'POST /api/v1/auth/agent-login': { kind: 'public' },
  /** Command-desk login (P3): phone+PIN, no device binding (TRD §2.1). */
  'POST /api/v1/auth/desk-login': { kind: 'public' },
  'POST /api/v1/field/status': { kind: 'role', roles: ['PU_AGENT'] },
  'POST /api/v1/field/results/presign': { kind: 'role', roles: ['PU_AGENT'] },
  'POST /api/v1/field/results': { kind: 'role', roles: ['PU_AGENT'] },
  'POST /api/v1/field/sos': { kind: 'role', roles: ['PU_AGENT'] },
  'POST /api/v1/webhooks/sms/africastalking': { kind: 'gateway' },
  'POST /api/v1/webhooks/ussd/africastalking': { kind: 'gateway' },
  'GET /api/v1/clerk/queue': { kind: 'role', roles: ['CLERK', 'ADMIN'] },
  'PATCH /api/v1/clerk/submissions/:id/verify': {
    kind: 'role',
    roles: ['CLERK', 'ADMIN'],
  },
  'GET /api/v1/dashboard/summary': {
    kind: 'role',
    roles: ['EXEC', 'LGA_CMD', 'ADMIN'],
  },
  'GET /api/v1/irev/reconciliations': {
    kind: 'role',
    roles: ['LEGAL', 'EXEC', 'ADMIN'],
  },
  'POST /api/v1/legal/export-dossier': {
    kind: 'role',
    roles: ['LEGAL', 'ADMIN'],
  },
  'POST /api/v1/admin/irev/activate': { kind: 'role', roles: ['ADMIN'] },
  // Incident Command & Dispatch Board (PRD FR-5.3) — scoped by data scope:
  // WARD_SUP sees own ward, LGA_CMD own LGA, INCIDENT_OPS/ADMIN the zone.
  'GET /api/v1/incidents': {
    kind: 'role',
    roles: ['WARD_SUP', 'LGA_CMD', 'INCIDENT_OPS', 'ADMIN'],
  },
  'PATCH /api/v1/incidents/:id': {
    kind: 'role',
    roles: ['LGA_CMD', 'INCIDENT_OPS', 'ADMIN'],
  },
  // Legal export state polling alongside WS `export:ready` (FR-5.4).
  'GET /api/v1/legal/exports': { kind: 'role', roles: ['LEGAL', 'ADMIN'] },
};

/** Does the role satisfy the access rule for `GET /path` style keys? */
export function endpointAllows(access: EndpointAccess, role: UserRole): boolean {
  if (access.kind === 'public' || access.kind === 'gateway') return true;
  return access.roles.includes(role);
}

/** Every role constant re-exported for convenience in guards/tests. */
export { USER_ROLES };
