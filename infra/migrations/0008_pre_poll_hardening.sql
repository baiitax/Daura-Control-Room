-- ============================================================================
-- 0008 — Pre-poll hardening (red-team §4.5 backlog items 5)
--
--   WF-05  VERIFIED rows must carry EC8A evidence or a recorded voice
--          call-back ("call-back confirmed …" in clerk_notes). Photoless
--          SMS/USSD rows can no longer be approved silently.
--   SEC-05 Per-agent SMS HMAC secret: inbound RES messages must append
--          msgAuth = HMAC-SHA256(sms_secret, body)[0:6] (verified with
--          timingSafeEqual in sms.service; PWA composes it from the secret
--          returned at login).
-- ============================================================================
BEGIN;

ALTER TABLE agent_submissions
  ADD CONSTRAINT chk_verified_requires_photo
  CHECK (verification_status <> 'VERIFIED'
         OR ec8a_file_key IS NOT NULL
         OR (clerk_notes IS NOT NULL AND clerk_notes ILIKE '%call-back confirmed%'));

ALTER TABLE users ADD COLUMN sms_secret TEXT;
CREATE UNIQUE INDEX uq_users_sms_secret
  ON users (sms_secret) WHERE sms_secret IS NOT NULL;

-- Seed every active field agent (16 hex bytes → 32 hex chars).
UPDATE users
   SET sms_secret = encode(gen_random_bytes(16), 'hex')
 WHERE role = 'PU_AGENT'
   AND assigned_pu_code IS NOT NULL
   AND sms_secret IS NULL;

COMMENT ON COLUMN users.sms_secret IS
  'SEC-05: HMAC key (32 hex) for inbound RES SMS msgAuth verification';

COMMIT;
