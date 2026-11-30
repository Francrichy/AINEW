-- Persistent legacy /api/video jobs and short-lived reference images.
-- This is additive; no user, Wallet, or MlimaniFleet data is deleted or rewritten.

CREATE TABLE IF NOT EXISTS video_reference_images (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  image_data BYTEA NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  daily_day DATE NOT NULL
);

CREATE INDEX IF NOT EXISTS video_reference_images_expiry_idx
  ON video_reference_images(expires_at);

CREATE TABLE IF NOT EXISTS video_jobs (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','working','done','error','review')),
  billing_status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (billing_status IN ('reserved','captured','refunded','review')),
  provider TEXT NOT NULL CHECK (provider IN ('pollinations','openrouter')),
  provider_job_id TEXT,
  polling_url TEXT,
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds IN (5,15)),
  credits_required INTEGER NOT NULL CHECK (credits_required IN (1,3)),
  purpose TEXT NOT NULL CHECK (purpose IN ('video','advertisement')),
  avatar_quality TEXT NOT NULL CHECK (avatar_quality IN ('realistic','stylized','cartoon')),
  aspect_ratio TEXT NOT NULL DEFAULT '9:16',
  prompt TEXT NOT NULL,
  reference_id UUID REFERENCES video_reference_images(id) ON DELETE SET NULL,
  cash_charge_tzs NUMERIC(14,2) NOT NULL CHECK (cash_charge_tzs > 0),
  content_type TEXT,
  output BYTEA,
  error TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS video_jobs_user_status_idx
  ON video_jobs(user_id,status);

CREATE INDEX IF NOT EXISTS video_jobs_queue_idx
  ON video_jobs(status,created_at)
  WHERE status IN ('queued','working');

CREATE INDEX IF NOT EXISTS video_jobs_expiry_idx
  ON video_jobs(expires_at);
