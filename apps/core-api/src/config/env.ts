/**
 * Typed environment configuration for both core-api entry points.
 *
 * Reads process.env once at boot, applies documented defaults, and fails fast
 * on malformed or missing security-critical values — no silent fallbacks.
 */

function readPort(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`${name} must be a valid TCP port, received "${raw}"`);
  }
  return parsed;
}

function readList(name: string, fallback: string[]): string[] {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer, received "${raw}"`);
  }
  return parsed;
}

function readInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed)) {
    throw new Error(`${name} must be an integer, received "${raw}"`);
  }
  return parsed;
}

/** Required secret — throws when missing so services fail closed at boot. */
function requireSecret(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length < 32) {
    throw new Error(
      `${name} must be set to a random value of at least 32 characters ` +
        '(generate with: openssl rand -hex 32)',
    );
  }
  return value;
}

const nodeEnv = process.env['NODE_ENV'] ?? 'development';
const isProduction = nodeEnv === 'production';

export const env = {
  nodeEnv,
  isProduction,
  logLevel: process.env['LOG_LEVEL'] ?? 'info',
  /** Field Write API port (TRD §1: field-api.dauracommand.ng). */
  fieldApiPort: readPort('FIELD_API_PORT', 4001),
  /** Command Read & WS API port (TRD §1: cmd-api.dauracommand.ng). */
  cmdApiPort: readPort('CMD_API_PORT', 4002),
  corsOrigins: readList('CORS_ORIGINS', [
    'http://localhost:3000',
    'http://localhost:3001',
  ]),

  // ---- Security (TRD §1.1) ------------------------------------------------
  jwtAccessSecret: requireSecret('JWT_ACCESS_SECRET'),
  jwtRefreshSecret: requireSecret('JWT_REFRESH_SECRET'),
  jwtAccessTtlSec: readPositiveInt('JWT_ACCESS_TTL_SEC', 900),
  jwtRefreshTtlSec: readPositiveInt('JWT_REFRESH_TTL_SEC', 604800),
  presignTtlSec: readPositiveInt('R2_PRESIGN_TTL_SEC', 300),
  signedUrlTtlSec: readPositiveInt('SIGNED_URL_TTL_SEC', 900),
  /** WAF-style limits (TRD §1.1) enforced app-side as defence in depth.
   * 0 disables the app-side guard (WAF/edge owns the limit — used by G1). */
  rateLimitWritePerMin: readInt('RATE_LIMIT_WRITE_PER_MIN', 60),
  rateLimitAuthPerMin: readInt('RATE_LIMIT_AUTH_PER_MIN', 10),

  // ---- Data stores --------------------------------------------------------
  databaseUrl: process.env['DATABASE_URL'] ?? '',
  redisUrl: process.env['REDIS_URL'] ?? 'redis://localhost:6379/0',
  /** pg pool sizing — G1 bursts raise PG_POOL_MAX (keep under PG max_connections). */
  pgPoolMax: readPositiveInt('PG_POOL_MAX', 20),
  pgConnTimeoutMs: readPositiveInt('PG_CONN_TIMEOUT_MS', 5_000),

  // ---- Object storage (R2 in prod / MinIO locally) ------------------------
  s3: {
    endpoint: process.env['S3_ENDPOINT'] ?? process.env['R2_ENDPOINT'] ?? '',
    region: process.env['S3_REGION'] ?? 'auto',
    bucket: process.env['S3_BUCKET'] ?? process.env['R2_BUCKET'] ?? 'daura-ec8a-evidence',
    accessKeyId: process.env['S3_ACCESS_KEY'] ?? process.env['R2_ACCESS_KEY_ID'] ?? '',
    secretAccessKey:
      process.env['S3_SECRET_ACCESS_KEY'] ?? process.env['R2_SECRET_ACCESS_KEY'] ?? '',
    forcePathStyle: (process.env['S3_FORCE_PATH_STYLE'] ?? 'true') === 'true',
  },

  // ---- Messaging gateways (PRD FR-2.4) -----------------------------------
  africaSTalking: {
    username: process.env['AT_USERNAME'] ?? '',
    apiKey: process.env['AT_API_KEY'] ?? '',
    shortcode: process.env['AT_SHORTCODE'] ?? '',
    baseUrl: process.env['AT_BASE_URL'] ?? 'https://api.africastalking.com',
    /** Basic-auth credentials required on inbound webhooks (fail closed). */
    webhookUsername: process.env['AT_WEBHOOK_USERNAME'] ?? '',
    webhookPassword: process.env['AT_WEBHOOK_PASSWORD'] ?? '',
  },
  termii: {
    apiKey: process.env['TERMII_API_KEY'] ?? '',
    senderId: process.env['TERMII_SENDER_ID'] ?? 'DAURACOMMAND',
    baseUrl: process.env['TERMII_BASE_URL'] ?? 'https://api.termii.com',
  },
} as const;

export type AppEnv = typeof env;

/** Guard used by the webhook basic-auth guard — fail closed when unset. */
export function webhookBasicAuthConfigured(): boolean {
  return (
    env.africaSTalking.webhookUsername.length > 0 &&
    env.africaSTalking.webhookPassword.length > 0
  );
}
