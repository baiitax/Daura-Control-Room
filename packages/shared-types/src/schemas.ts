/**
 * Daura Command — Zod request/response contracts.
 *
 * Every payload documented in the TRD §2 REST specification is encoded here
 * (agent login, field status, presign, result commit, clerk verification,
 * webhooks, reconciliation queries, dossier export, IReV activation). Both
 * NestJS services validate with these schemas so field-api and command-api
 * cannot drift apart.
 *
 * Note on `z.enum(...)`: arrays are declared `as const` in ./enums and passed
 * straight through — Zod 4 accepts readonly tuples.
 */

import { z } from 'zod';
import {
  CLERK_DECISIONS,
  INCIDENT_CATEGORIES,
  INCIDENT_SEVERITIES,
  INCIDENT_STATUSES,
  INGEST_CHANNELS,
  LEGAL_EXPORT_SCOPES,
  MILESTONE_EVENT_TYPES,
  RECONCILIATION_STATES,
  USER_ROLES,
  VERIFICATION_STATES,
  ANOMALY_FLAGS,
} from './enums';
import {
  LGA_CODE_REGEX,
  PU_CODE_REGEX,
  WARD_CODE_REGEX,
  isDauraZonePuCode,
  isValidLgaCode,
  isValidWardCode,
} from './pu-code';

// ---------------------------------------------------------------------------
// Primitive schemas
// ---------------------------------------------------------------------------

/** INEC PU code, format-checked only (`20/XX/XX/XXX`). */
export const puCodeSchema = z
  .string()
  .regex(PU_CODE_REGEX, 'Invalid INEC PU code (expected 20/XX/XX/XXX)');

/** PU code that must also fall inside the 12 Daura Zone LGAs (PRD §2 scope). */
export const dauraZonePuCodeSchema = puCodeSchema.refine(isDauraZonePuCode, {
  message: 'PU code must belong to the Daura Zone (Katsina North, Katsina State)',
});

export const wardCodeSchema = z
  .string()
  .regex(WARD_CODE_REGEX, 'Invalid INEC ward code (expected 20/XX/XX)');

export const lgaCodeSchema = z
  .string()
  .regex(LGA_CODE_REGEX, 'Invalid INEC LGA code (expected 20/XX)');

/** Nigerian E.164 mobile number, e.g. +2348031234567. */
export const phoneE164Schema = z
  .string()
  .regex(/^\+234[789][01]\d{8}$/, 'Invalid Nigerian E.164 phone number');

/** 6-digit login PIN (FR-1.1) — hashed with Argon2id at rest. */
export const pinSchema = z.string().regex(/^\d{6}$/, 'PIN must be 6 digits');

export const clientEventIdSchema = z.uuid({
  message: 'client_event_id must be a UUIDv4 (idempotency key)',
});

export const sha256HexSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'Expected lowercase SHA-256 hex digest');

export const latitudeSchema = z.number().min(-90).max(90);
export const longitudeSchema = z.number().min(-180).max(180);

/** ISO-8601 timestamp with timezone offset (e.g. 2027-01-16T08:42:15+01:00). */
export const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const userTypeSchema = z.enum(USER_ROLES);
export const ingestChannelSchema = z.enum(INGEST_CHANNELS);
export const milestoneEventTypeSchema = z.enum(MILESTONE_EVENT_TYPES);
export const verificationStateSchema = z.enum(VERIFICATION_STATES);
export const reconciliationStateSchema = z.enum(RECONCILIATION_STATES);
export const clerkDecisionSchema = z.enum(CLERK_DECISIONS);
export const incidentCategorySchema = z.enum(INCIDENT_CATEGORIES);
export const legalExportScopeSchema = z.enum(LEGAL_EXPORT_SCOPES);
export const anomalyFlagSchema = z.enum(ANOMALY_FLAGS);

/**
 * Party-by-party senatorial scores. The five canonical buckets from the
 * TRD §2.3 example are mandatory; additional registered parties are accepted
 * as extra non-negative integer keys (future-proofed without silent drops).
 */
export const partyScoresSchema = z
  .record(z.string().min(1).max(24), z.number().int().min(0))
  .refine(
    (scores) =>
      ['APC', 'PDP', 'NNPP', 'LP', 'OTHERS'].every((p) => p in scores),
    { message: 'party_scores must include APC, PDP, NNPP, LP and OTHERS' },
  );

// ---------------------------------------------------------------------------
// POST /api/v1/auth/agent-login (TRD §2.1)
// ---------------------------------------------------------------------------

export const agentLoginRequestSchema = z.object({
  phone_e164: phoneE164Schema,
  pin: pinSchema,
  device_fingerprint: z.string().min(8).max(128),
});

export const assignedPuSchema = z.object({
  pu_code: dauraZonePuCodeSchema,
  pu_name: z.string().min(1).max(255),
  ward_name: z.string().min(1).max(120),
  lga_name: z.string().min(1).max(100),
  registered_voters: z.number().int().min(0),
});

export const agentLoginResponseDataSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  agent: z.object({
    id: z.uuid(),
    full_name: z.string().min(1).max(150),
    role: userTypeSchema,
    assigned_pu: assignedPuSchema,
  }),
});

export type AgentLoginRequest = z.infer<typeof agentLoginRequestSchema>;
export type AgentLoginResponseData = z.infer<
  typeof agentLoginResponseDataSchema
>;

// ---------------------------------------------------------------------------
// POST /api/v1/auth/desk-login (TRD §2.1 — command-desk roles, P3)
// ---------------------------------------------------------------------------

/** Phone + PIN only: desk machines are not field devices (no fp binding). */
export const deskLoginRequestSchema = z.object({
  phone_e164: phoneE164Schema,
  pin: pinSchema,
});

export const deskLoginResponseDataSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  user: z.object({
    id: z.uuid(),
    full_name: z.string().min(1).max(150),
    role: userTypeSchema,
  }),
});

export type DeskLoginRequest = z.infer<typeof deskLoginRequestSchema>;
export type DeskLoginResponseData = z.infer<typeof deskLoginResponseDataSchema>;

// ---------------------------------------------------------------------------
// POST /api/v1/field/status (TRD §2.2) — idempotent milestone check-in
// ---------------------------------------------------------------------------

export const fieldStatusRequestSchema = z
  .object({
    client_event_id: clientEventIdSchema,
    pu_code: dauraZonePuCodeSchema,
    event_type: milestoneEventTypeSchema,
    /** Required for TURNOUT_MIDDAY (PRD FR-1.2 midday estimate). */
    turnout_estimate: z.number().int().min(0).max(1_000_000).optional(),
    gps_lat: latitudeSchema.optional(),
    gps_lng: longitudeSchema.optional(),
    client_timestamp: isoDateTimeSchema,
  })
  .superRefine((value, ctx) => {
    if (value.event_type === 'TURNOUT_MIDDAY' && value.turnout_estimate === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['turnout_estimate'],
        message: 'turnout_estimate is required for TURNOUT_MIDDAY events',
      });
    }
    const hasLat = value.gps_lat !== undefined;
    const hasLng = value.gps_lng !== undefined;
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: 'custom',
        path: hasLat ? ['gps_lng'] : ['gps_lat'],
        message: 'gps_lat and gps_lng must be provided together',
      });
    }
  });

export const fieldStatusResponseDataSchema = z.object({
  event_id: z.uuid(),
  /** Null when no GPS was supplied (e.g. SMS check-ins). */
  geofence_distance_m: z.number().min(0).nullable(),
  geofence_warning: z.boolean(),
  server_timestamp: isoDateTimeSchema,
});

export type FieldStatusRequest = z.infer<typeof fieldStatusRequestSchema>;
export type FieldStatusResponseData = z.infer<
  typeof fieldStatusResponseDataSchema
>;

// ---------------------------------------------------------------------------
// POST /api/v1/field/results/presign (TRD §2.3 step 1)
// ---------------------------------------------------------------------------

export const presignRequestSchema = z
  .object({
    pu_code: dauraZonePuCodeSchema,
    /** Client must have already compressed to ≤200 KB WebP/JPEG (FR-1.3). */
    mime_type: z.enum([
      'image/webp',
      'image/jpeg',
      'audio/webm',
      'audio/mp4',
    ]),
    /**
     * ec8a (default) — Form EC8A evidence under agent/<pu>/…
     * sos_media — optional SOS voice note / photo under sos/<pu>/… (FR-1.5)
     */
    purpose: z.enum(['ec8a', 'sos_media']).optional(),
  })
  .superRefine((value, ctx) => {
    const purpose = value.purpose ?? 'ec8a';
    const isImage = value.mime_type.startsWith('image/');
    if (purpose === 'ec8a' && !isImage) {
      ctx.addIssue({
        code: 'custom',
        message: 'ec8a presign accepts image/webp or image/jpeg only',
        path: ['mime_type'],
      });
    }
    // sos_media accepts images (SOS photo) and short audio voice notes.
  });

export const presignResponseDataSchema = z.object({
  upload_url: z.url(),
  file_key: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[\w\-/]+$/, 'file_key must be a safe object key'),
  expires_in_sec: z.literal(300),
});

export type PresignRequest = z.infer<typeof presignRequestSchema>;
export type PresignResponseData = z.infer<typeof presignResponseDataSchema>;

// ---------------------------------------------------------------------------
// POST /api/v1/field/sos (PRD FR-1.5 — one-tap PWA incident alert)
// ---------------------------------------------------------------------------

/** The six agent-reportable categories; SECURITY_ALERT is gateway-only. */
export const fieldSosCategorySchema = z.enum([
  'BVAS_FAILURE',
  'LATE_INEC_ARRIVAL',
  'THUGGERY_DISRUPTION',
  'VOTE_BUYING',
  'RESULT_TAMPERING',
  'AGENT_INTIMIDATION',
]);

export const sosRequestSchema = z.object({
  client_event_id: clientEventIdSchema,
  category: fieldSosCategorySchema,
  /** Optional short free-text note (≤160 chars, SMS-compatible). */
  note: z.string().trim().min(1).max(160).optional(),
  /** Optional presigned SOS media keys (photo and/or voice note, FR-1.5). */
  photo_file_key: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[\w\-/]+$/, 'file_key must be a safe object key')
    .optional(),
  audio_file_key: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[\w\-/]+$/, 'file_key must be a safe object key')
    .optional(),
  client_timestamp: isoDateTimeSchema.optional(),
});

export const sosResponseDataSchema = z.object({
  incident_id: z.uuid(),
  status: z.enum(['OPEN']),
  server_timestamp: isoDateTimeSchema,
});

export type FieldSosCategory = z.infer<typeof fieldSosCategorySchema>;
export type SosRequest = z.infer<typeof sosRequestSchema>;
export type SosResponseData = z.infer<typeof sosResponseDataSchema>;

// ---------------------------------------------------------------------------
// POST /api/v1/field/results (TRD §2.3 step 2) — result commit
// ---------------------------------------------------------------------------

/**
 * Result commit payload (TRD §2.3 step 2). Over-voting is deliberately NOT a
 * schema-level rejection: FR-3.1 evidence must always be stored — ingestion
 * flags it via evaluateAnomalies() instead of dropping the Form EC8A record.
 */
export const resultCommitRequestSchema = z.object({
  pu_code: dauraZonePuCodeSchema,
  accredited_voters: z.number().int().min(0),
  valid_votes: z.number().int().min(0),
  rejected_votes: z.number().int().min(0),
  party_scores: partyScoresSchema,
  ec8a_file_key: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[\w\-/]+$/, 'file_key must be a safe object key'),
  gps_lat: latitudeSchema.optional(),
  gps_lng: longitudeSchema.optional(),
  client_timestamp: isoDateTimeSchema.optional(),
});

export const resultCommitResponseDataSchema = z.object({
  submission_id: z.uuid(),
  ec8a_sha256: sha256HexSchema,
  anomaly_flags: z.array(anomalyFlagSchema),
  verification_status: verificationStateSchema,
});

export type ResultCommitRequest = z.infer<typeof resultCommitRequestSchema>;
export type ResultCommitResponseData = z.infer<
  typeof resultCommitResponseDataSchema
>;

// ---------------------------------------------------------------------------
// Clerk verification (TRD §2.4)
// ---------------------------------------------------------------------------

export const clerkVerifyRequestSchema = z.object({
  decision: clerkDecisionSchema,
  notes: z.string().max(2000).optional(),
  /**
   * WF-05 (red-team): explicit clerk override for verifying a photoless
   * (SMS/USSD) row — requires `notes` recording the voice call-back
   * ("call-back confirmed …"), enforced by chk_verified_requires_photo.
   */
  photoless_call_back: z.boolean().optional(),
});

export const clerkQueueQuerySchema = z.object({
  lga_id: z.coerce.number().int().positive().optional(),
  ward_id: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ClerkQueueQuery = z.infer<typeof clerkQueueQuerySchema>;

export type ClerkVerifyRequest = z.infer<typeof clerkVerifyRequestSchema>;

// ---------------------------------------------------------------------------
// Dashboard summary (TRD §2.4)
// ---------------------------------------------------------------------------

export const dashboardSummaryQuerySchema = z.object({
  /** Optional LGA filter for LGA_CMD scoping. */
  lga_code: lgaCodeSchema.optional(),
});

// ---------------------------------------------------------------------------
// IReV reconciliations (TRD §2.4)
// ---------------------------------------------------------------------------

export const reconciliationQuerySchema = z.object({
  status: reconciliationStateSchema.optional(),
  lga_id: z.coerce.number().int().positive().optional(),
  ward_id: z.coerce.number().int().positive().optional(),
  /** 'true' → only adjudicated rows, 'false' → only open rows. */
  resolved: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ReconciliationQuery = z.infer<typeof reconciliationQuerySchema>;

/**
 * PATCH /api/v1/irev/reconciliations/:id/resolve (PRD G4 — "mock IReV
 * discrepancy resolution"). LEGAL/ADMIN adjudicate an open discrepancy:
 * which source stands (ACCEPT_AGENT / ACCEPT_IREV) or escalate to legal
 * hold (ESCALATE_LEGAL). First write wins — a second resolve → 409.
 */
export const reconciliationResolveRequestSchema = z.object({
  decision: z.enum(['ACCEPT_AGENT', 'ACCEPT_IREV', 'ESCALATE_LEGAL']),
  notes: z.string().min(1).max(500).optional(),
});

export type ReconciliationResolveRequest = z.infer<
  typeof reconciliationResolveRequestSchema
>;

// ---------------------------------------------------------------------------
// Legal dossier export (TRD §2.4)
// ---------------------------------------------------------------------------

export const exportDossierRequestSchema = z
  .object({
    scope_type: legalExportScopeSchema,
    scope_code: z.string().min(1).max(15),
  })
  .superRefine((value, ctx) => {
    const ok =
      value.scope_type === 'WARD'
        ? isValidWardCode(value.scope_code)
        : isValidLgaCode(value.scope_code);
    if (!ok) {
      ctx.addIssue({
        code: 'custom',
        path: ['scope_code'],
        message:
          value.scope_type === 'WARD'
            ? 'scope_code must be a ward code (20/XX/XX) when scope_type is WARD'
            : 'scope_code must be an LGA code (20/XX) when scope_type is LGA',
      });
    }
  });

export type ExportDossierRequest = z.infer<typeof exportDossierRequestSchema>;

// ---------------------------------------------------------------------------
// Incident Command & Dispatch Board (PRD FR-5.3)
// ---------------------------------------------------------------------------

export const incidentQuerySchema = z.object({
  status: z.enum(INCIDENT_STATUSES).optional(),
  severity: z.enum(INCIDENT_SEVERITIES).optional(),
  lga_id: z.coerce.number().int().positive().optional(),
  ward_id: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Lifecycle transition only (NEW → ASSIGNED → RESOLVED in PRD terms ==
 * OPEN → DISPATCHED → RESOLVED in the schema). Notes are appended to
 * `incident_updates`; DISPATCH auto-assigns the LGA's commander.
 */
export const incidentUpdateRequestSchema = z.object({
  status: z.enum(['DISPATCHED', 'RESOLVED']),
  note: z.string().max(500).optional(),
});

export type IncidentQuery = z.infer<typeof incidentQuerySchema>;
export type IncidentUpdateRequest = z.infer<typeof incidentUpdateRequestSchema>;

// ---------------------------------------------------------------------------
// GET /api/v1/legal/exports (FR-5.4 polling companion to WS export:ready)
// ---------------------------------------------------------------------------

export const legalExportQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type LegalExportQuery = z.infer<typeof legalExportQuerySchema>;

// ---------------------------------------------------------------------------
// Admin: IReV activation (TRD §3.3)
// ---------------------------------------------------------------------------

export const irevActivateRequestSchema = z.object({
  irev_election_id: z.string().min(1).max(64),
});

export type IrevActivateRequest = z.infer<typeof irevActivateRequestSchema>;

// ---------------------------------------------------------------------------
// Africa's Talking webhooks (TRD §3.2) — application/x-www-form-urlencoded
// ---------------------------------------------------------------------------

export const smsWebhookSchema = z.object({
  from: phoneE164Schema.or(z.string().min(1).max(20)), // shortcodes inbound
  to: z.string().min(1).max(20),
  text: z.string().min(1).max(1610),
  date: z.string().min(1).max(64),
  id: z.string().min(1).max(64),
});

export const ussdWebhookSchema = z.object({
  sessionId: z.string().min(1).max(128),
  phoneNumber: phoneE164Schema,
  /** Asterisk-delimited accumulated input; empty string = session start. */
  text: z.string().max(512),
});

export type SmsWebhook = z.infer<typeof smsWebhookSchema>;
export type UssdWebhook = z.infer<typeof ussdWebhookSchema>;

// ---------------------------------------------------------------------------
// GET /api/v1/field/submissions/mine — agent receipt loop (PWA P1-4)
// ---------------------------------------------------------------------------

/** One row of the submitting PU agent's own submissions (own pu_code, RBAC). */
export const mySubmissionSchema = z.object({
  submission_id: z.uuid(),
  client_event_id: z.uuid().nullable(),
  pu_code: z.string().min(1).max(32),
  channel: z.enum(['PWA', 'SMS', 'USSD']),
  accredited_voters: z.number().int().min(0),
  valid_votes: z.number().int().min(0),
  rejected_votes: z.number().int().min(0),
  party_scores: partyScoresSchema,
  /** Null for photoless SMS/USSD tallies. */
  ec8a_sha256: sha256HexSchema.nullable(),
  geofence_distance_m: z.number().min(0).nullable(),
  geofence_warning: z.boolean(),
  anomaly_flags: z.array(anomalyFlagSchema),
  verification_status: verificationStateSchema,
  clerk_notes: z.string().nullable(),
  verified_at: isoDateTimeSchema.nullable(),
  client_timestamp: isoDateTimeSchema.nullable(),
  server_timestamp: isoDateTimeSchema,
});

export const mySubmissionsResponseSchema = z.object({
  items: z.array(mySubmissionSchema),
  total: z.number().int().min(0),
});

export type MySubmission = z.infer<typeof mySubmissionSchema>;
export type MySubmissionsResponse = z.infer<typeof mySubmissionsResponseSchema>;

// ---------------------------------------------------------------------------
// GET /api/v1/field/status — server-derived milestone events (PWA P2-13)
// ---------------------------------------------------------------------------

/** One persisted PU milestone (device-rebind recovery + supervisor view). */
export const puStatusEventSchema = z.object({
  event_type: milestoneEventTypeSchema,
  client_timestamp: isoDateTimeSchema.nullable(),
  server_timestamp: isoDateTimeSchema,
  turnout_estimate: z.number().int().nullable(),
});

export const puStatusEventsResponseSchema = z.object({
  items: z.array(puStatusEventSchema),
  total: z.number().int().min(0),
});

export type PuStatusEvent = z.infer<typeof puStatusEventSchema>;
export type PuStatusEventsResponse = z.infer<
  typeof puStatusEventsResponseSchema
>;

// ---------------------------------------------------------------------------
// Standard response envelope (TRD §2)
// ---------------------------------------------------------------------------

export const apiMetaSchema = z.object({
  timestamp: isoDateTimeSchema,
});

export const apiErrorDataSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  details: z.unknown().optional(),
});

export function apiOkSchema<T extends z.ZodType>(data: T) {
  return z.object({
    status: z.literal('ok'),
    data,
    meta: apiMetaSchema,
  });
}

export function apiErrorSchema() {
  return z.object({
    status: z.literal('error'),
    data: apiErrorDataSchema,
    meta: apiMetaSchema,
  });
}

export type ApiErrorData = z.infer<typeof apiErrorDataSchema>;
