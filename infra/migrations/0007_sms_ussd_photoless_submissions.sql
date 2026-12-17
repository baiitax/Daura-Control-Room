-- =============================================================================
-- 0007: allow photoless submissions on the SMS/USSD channels
--
-- PRD FR-2.1/2.2: agents in a dead zone file by SMS/USSD where no EC8A photo
-- can travel. Those rows carry NULL ec8a_file_key / ec8a_sha256 and are
-- reconciled against the PWA upload or the IReV sync (voice call-back runbook,
-- PRD §7). The PWA channel keeps both columns mandatory, enforced here with
-- table CHECKs (the original NOT NULL constraints are dropped so the guard is
-- per-channel, not global).
-- =============================================================================

-- The original NOT NULLs are column constraints (no named CHECK to drop);
-- dropping them here makes room for the per-channel guard below.
ALTER TABLE agent_submissions
  ALTER COLUMN ec8a_file_key DROP NOT NULL,
  ALTER COLUMN ec8a_sha256 DROP NOT NULL;

-- PWA submissions must always carry photo + hash (TRD §2.2 column notes).
ALTER TABLE agent_submissions
  ADD CONSTRAINT chk_pwa_requires_photo
    CHECK (ec8a_file_key IS NOT NULL OR channel <> 'PWA'),
  ADD CONSTRAINT chk_pwa_requires_hash
    CHECK (ec8a_sha256 IS NOT NULL OR channel <> 'PWA');

COMMENT ON COLUMN agent_submissions.ec8a_file_key IS
  'R2 private object key of the compressed EC8A photo; NULL only for SMS/USSD channel rows pending call-back/photo sync.';
COMMENT ON COLUMN agent_submissions.ec8a_sha256 IS
  'SHA-256 of the EC8A photo; NULL only for SMS/USSD channel rows pending call-back/photo sync.';
