-- ============================================================================
-- Migration 0044: BankSync Hybrid Webhook Inbox, Coordination & Observability
-- ============================================================================
-- Forward-only migration extending Task 06 BankSync infrastructure with:
--   1. Durable bank webhook subscription metadata & coordination columns
--   2. Durable, deduplicated incoming webhook inbox (public.bank_webhook_inbox)
--   3. Strict per-connection job coordination partial unique indexes
--      (at most 1 RUNNING + at most 1 coalesced PENDING job per connection)
--   4. Updated least-privilege SECURITY DEFINER RPCs for webhook ingestion,
--      dirty-flag follow-up scheduling, lease-safe claim, and completion
-- ============================================================================

-- ============================================================================
-- 1. Extend bank_connections for webhook subscriptions & sync coordination
-- ============================================================================
ALTER TABLE public.bank_connections
  ADD COLUMN IF NOT EXISTS webhook_subscription_id TEXT,
  ADD COLUMN IF NOT EXISTS webhook_secret_enc TEXT,
  ADD COLUMN IF NOT EXISTS webhook_status TEXT NOT NULL DEFAULT 'NONE'
    CHECK (webhook_status IN ('NONE', 'ACTIVE', 'PAUSED', 'REVOKED', 'FAILED')),
  ADD COLUMN IF NOT EXISTS webhook_callback_url TEXT,
  ADD COLUMN IF NOT EXISTS last_webhook_received_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_webhook_event_id TEXT,
  ADD COLUMN IF NOT EXISTS last_attempted_sync_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dirty_sync_pending BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS last_error_category TEXT;

CREATE INDEX IF NOT EXISTS idx_bank_connections_provider_consent
  ON public.bank_connections(provider_id, consent_id)
  WHERE consent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bank_connections_provider_webhook_sub
  ON public.bank_connections(provider_id, webhook_subscription_id)
  WHERE webhook_subscription_id IS NOT NULL;

-- Grant SELECT on ONLY the safe non-secret columns added above to authenticated users.
-- Never grant webhook_secret_enc or credentials_enc to authenticated or anon roles.
GRANT SELECT (
  webhook_subscription_id,
  webhook_status,
  webhook_callback_url,
  last_webhook_received_at,
  last_webhook_event_id,
  last_attempted_sync_at,
  dirty_sync_pending,
  last_error_category
) ON public.bank_connections TO authenticated;

-- ============================================================================
-- 2. Durable Webhook Inbox Table (with Replay & Deduplication Enforcement)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.bank_webhook_inbox (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id         TEXT NOT NULL CHECK (provider_id IN ('banksim')),
  user_id             UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  connection_id       UUID NOT NULL,
  subscription_id     TEXT,
  event_id            TEXT NOT NULL CHECK (char_length(trim(event_id)) BETWEEN 1 AND 160),
  delivery_id         TEXT,
  event_type          TEXT NOT NULL CHECK (char_length(trim(event_type)) BETWEEN 1 AND 120),
  schema_version      TEXT NOT NULL DEFAULT 'v1',
  consent_id          TEXT,
  external_account_id TEXT,
  sequence_no         BIGINT,
  occurred_at         TIMESTAMPTZ,
  signature_verified  BOOLEAN NOT NULL DEFAULT FALSE,
  status              TEXT NOT NULL DEFAULT 'RECEIVED'
                        CHECK (status IN ('RECEIVED', 'DISPATCHED', 'IGNORED', 'FAILED')),
  sync_job_id         UUID,
  metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_bank_webhook_inbox_provider_event UNIQUE (provider_id, event_id),
  CONSTRAINT fk_bank_webhook_inbox_conn_owner FOREIGN KEY (connection_id, user_id)
    REFERENCES public.bank_connections(id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bank_webhook_inbox_conn_received
  ON public.bank_webhook_inbox(connection_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_bank_webhook_inbox_job
  ON public.bank_webhook_inbox(sync_job_id)
  WHERE sync_job_id IS NOT NULL;

ALTER TABLE public.bank_webhook_inbox ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'bank_webhook_inbox'
      AND policyname = 'bank_webhook_inbox_select_own'
  ) THEN
    CREATE POLICY bank_webhook_inbox_select_own
      ON public.bank_webhook_inbox
      FOR SELECT
      TO authenticated
      USING (user_id = auth.uid());
  END IF;
END $$;

REVOKE ALL ON public.bank_webhook_inbox FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bank_webhook_inbox TO authenticated;

-- ============================================================================
-- 3. Strict Per-Connection Sync Job Coordination Indexes
-- ============================================================================
-- Guard cleanly if pre-existing rows existed before index creation
WITH ranked_running AS (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY connection_id ORDER BY started_at DESC NULLS LAST, created_at DESC) AS rn
  FROM public.bank_sync_jobs
  WHERE status = 'RUNNING'
)
UPDATE public.bank_sync_jobs j
SET status = 'CANCELLED',
    lease_owner = NULL,
    lease_expires_at = NULL,
    finished_at = now(),
    error_code = 'SUPERSEDED_BY_COORDINATION_MIGRATION'
FROM ranked_running rr
WHERE j.id = rr.id AND rr.rn > 1;

WITH ranked_pending AS (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY connection_id ORDER BY scheduled_for ASC, created_at ASC) AS rn
  FROM public.bank_sync_jobs
  WHERE status = 'PENDING'
)
UPDATE public.bank_sync_jobs j
SET status = 'CANCELLED',
    finished_at = now(),
    error_code = 'COALESCED_BY_COORDINATION_MIGRATION'
FROM ranked_pending rp
WHERE j.id = rp.id AND rp.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_sync_one_active_running_per_conn
  ON public.bank_sync_jobs(connection_id)
  WHERE status = 'RUNNING';

CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_sync_one_pending_per_conn
  ON public.bank_sync_jobs(connection_id)
  WHERE status = 'PENDING';

-- ============================================================================
-- 4. Updated Lease-Safe Coordination RPCs + Durable Webhook Inbox Acceptance
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_banksync_enqueue_due_polls(
  p_worker_id TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER := 0;
  v_inserted UUID;
  v_rec RECORD;
BEGIN
  IF p_worker_id IS NULL OR char_length(trim(p_worker_id)) = 0 THEN
    RAISE EXCEPTION 'worker_id is required' USING ERRCODE = '22000';
  END IF;

  FOR v_rec IN
    SELECT c.id, c.user_id
    FROM public.bank_connections c
    WHERE c.connection_status = 'ACTIVE'
      AND c.consent_status = 'ACTIVE'
      AND (c.next_sync_at IS NULL OR c.next_sync_at <= now())
      AND NOT EXISTS (
        SELECT 1 FROM public.bank_sync_jobs j
        WHERE j.connection_id = c.id
          AND j.status IN ('PENDING', 'RUNNING')
      )
    FOR UPDATE OF c SKIP LOCKED
  LOOP
    v_inserted := NULL;
    INSERT INTO public.bank_sync_jobs (
      id, user_id, connection_id, job_type, status, scheduled_for
    ) VALUES (
      gen_random_uuid(), v_rec.user_id, v_rec.id, 'INCREMENTAL_POLL', 'PENDING', now()
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_inserted;

    IF v_inserted IS NOT NULL THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_banksync_accept_webhook_event(
  p_provider_id TEXT,
  p_connection_id UUID,
  p_user_id UUID,
  p_subscription_id TEXT,
  p_event_id TEXT,
  p_delivery_id TEXT,
  p_event_type TEXT,
  p_schema_version TEXT,
  p_consent_id TEXT,
  p_external_account_id TEXT,
  p_sequence_no BIGINT,
  p_occurred_at TIMESTAMPTZ,
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE(
  accepted BOOLEAN,
  duplicate BOOLEAN,
  inbox_id UUID,
  action TEXT,
  sync_job_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inbox_id UUID;
  v_conn public.bank_connections%ROWTYPE;
  v_existing_job_id UUID;
  v_new_job_id UUID;
  v_action TEXT;
BEGIN
  IF p_event_id IS NULL OR char_length(trim(p_event_id)) = 0 THEN
    RAISE EXCEPTION 'event_id is required' USING ERRCODE = '22000';
  END IF;

  -- Step 1: Atomic durable event deduplication via unique (provider_id, event_id)
  INSERT INTO public.bank_webhook_inbox (
    id,
    provider_id,
    user_id,
    connection_id,
    subscription_id,
    event_id,
    delivery_id,
    event_type,
    schema_version,
    consent_id,
    external_account_id,
    sequence_no,
    occurred_at,
    signature_verified,
    status,
    metadata
  ) VALUES (
    gen_random_uuid(),
    p_provider_id,
    p_user_id,
    p_connection_id,
    p_subscription_id,
    p_event_id,
    p_delivery_id,
    p_event_type,
    coalesce(nullif(trim(p_schema_version), ''), 'v1'),
    p_consent_id,
    p_external_account_id,
    p_sequence_no,
    p_occurred_at,
    TRUE,
    'RECEIVED',
    coalesce(p_metadata, '{}'::jsonb)
  )
  ON CONFLICT (provider_id, event_id) DO NOTHING
  RETURNING id INTO v_inbox_id;

  IF v_inbox_id IS NULL THEN
    RETURN QUERY
    SELECT TRUE, TRUE, i.id, 'DUPLICATE'::TEXT, i.sync_job_id
    FROM public.bank_webhook_inbox i
    WHERE i.provider_id = p_provider_id AND i.event_id = p_event_id
    LIMIT 1;
    RETURN;
  END IF;

  -- Step 2: Lock verified connection row owned by verified user_id
  SELECT * INTO v_conn
  FROM public.bank_connections
  WHERE id = p_connection_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    UPDATE public.bank_webhook_inbox
    SET status = 'FAILED', processed_at = now()
    WHERE id = v_inbox_id;

    RETURN QUERY SELECT FALSE, FALSE, v_inbox_id, 'CONNECTION_NOT_FOUND'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  UPDATE public.bank_connections
  SET last_webhook_received_at = now(),
      last_webhook_event_id = p_event_id
  WHERE id = v_conn.id;

  -- Do not reactivate manually paused or disconnected connections via webhooks
  IF v_conn.connection_status IN ('DISCONNECTED', 'PAUSED') THEN
    UPDATE public.bank_webhook_inbox
    SET status = 'IGNORED', processed_at = now()
    WHERE id = v_inbox_id;

    RETURN QUERY SELECT TRUE, FALSE, v_inbox_id, 'IGNORED_DISCONNECTED'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  -- Step 3: Coalesce with PENDING job or mark dirty if RUNNING job is active
  SELECT j.id INTO v_existing_job_id
  FROM public.bank_sync_jobs j
  WHERE j.connection_id = v_conn.id AND j.status = 'PENDING'
  LIMIT 1
  FOR UPDATE;

  IF v_existing_job_id IS NOT NULL THEN
    UPDATE public.bank_sync_jobs
    SET scheduled_for = least(scheduled_for, now()),
        job_type = CASE WHEN job_type = 'INCREMENTAL_POLL' THEN 'WEBHOOK_TRIGGERED' ELSE job_type END
    WHERE id = v_existing_job_id;

    UPDATE public.bank_webhook_inbox
    SET sync_job_id = v_existing_job_id
    WHERE id = v_inbox_id;

    v_new_job_id := v_existing_job_id;
    v_action := 'COALESCED_PENDING';
  ELSE
    SELECT j.id INTO v_existing_job_id
    FROM public.bank_sync_jobs j
    WHERE j.connection_id = v_conn.id AND j.status = 'RUNNING'
    LIMIT 1
    FOR UPDATE;

    IF v_existing_job_id IS NOT NULL THEN
      UPDATE public.bank_connections
      SET dirty_sync_pending = TRUE
      WHERE id = v_conn.id;

      UPDATE public.bank_webhook_inbox
      SET sync_job_id = v_existing_job_id
      WHERE id = v_inbox_id;

      v_new_job_id := v_existing_job_id;
      v_action := 'MARKED_DIRTY';
    ELSE
      INSERT INTO public.bank_sync_jobs (
        id, user_id, connection_id, job_type, status, scheduled_for
      ) VALUES (
        gen_random_uuid(), v_conn.user_id, v_conn.id, 'WEBHOOK_TRIGGERED', 'PENDING', now()
      )
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_new_job_id;

      IF v_new_job_id IS NULL THEN
        SELECT j.id INTO v_new_job_id
        FROM public.bank_sync_jobs j
        WHERE j.connection_id = v_conn.id AND j.status IN ('PENDING', 'RUNNING')
        ORDER BY CASE WHEN j.status = 'PENDING' THEN 0 ELSE 1 END
        LIMIT 1;
        v_action := 'COALESCED_PENDING';
      ELSE
        v_action := 'ENQUEUED_JOB';
      END IF;

      UPDATE public.bank_webhook_inbox
      SET sync_job_id = v_new_job_id
      WHERE id = v_inbox_id;
    END IF;
  END IF;

  INSERT INTO public.bank_sync_audit_log (
    user_id, connection_id, job_id, worker_id, action, details
  ) VALUES (
    v_conn.user_id,
    v_conn.id,
    v_new_job_id,
    'webhook-receiver',
    'WEBHOOK_RECEIVED',
    jsonb_build_object(
      'event_id', p_event_id,
      'event_type', p_event_type,
      'action', v_action
    )
  );

  RETURN QUERY SELECT TRUE, FALSE, v_inbox_id, v_action, v_new_job_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_banksync_claim_next_jobs(
  p_worker_id TEXT,
  p_limit INTEGER DEFAULT 5,
  p_lease_ms INTEGER DEFAULT 60000
)
RETURNS TABLE(
  job_id UUID,
  user_id UUID,
  connection_id UUID,
  job_type TEXT,
  attempt_count INTEGER,
  max_attempts INTEGER,
  provider_id TEXT,
  provider_instance_id TEXT,
  environment TEXT,
  is_simulated BOOLEAN,
  external_customer_id TEXT,
  consent_id TEXT,
  consent_status TEXT,
  consent_scopes TEXT[],
  consent_from_date DATE,
  consent_to_date DATE,
  consent_expires_at TIMESTAMPTZ,
  credentials_enc TEXT,
  connection_status TEXT,
  backfill_days INTEGER,
  poll_interval_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_worker_id IS NULL OR char_length(trim(p_worker_id)) = 0 THEN
    RAISE EXCEPTION 'worker_id is required' USING ERRCODE = '22000';
  END IF;

  RETURN QUERY
  WITH candidate AS (
    SELECT j.id, j.status AS prev_status
    FROM public.bank_sync_jobs j
    JOIN public.bank_connections c ON c.id = j.connection_id AND c.user_id = j.user_id
    WHERE c.connection_status IN ('ACTIVE', 'PENDING_AUTH')
      AND (
        (
          j.status = 'PENDING'
          AND j.scheduled_for <= now()
          AND NOT EXISTS (
            SELECT 1 FROM public.bank_sync_jobs r
            WHERE r.connection_id = j.connection_id
              AND r.status = 'RUNNING'
          )
        )
        OR (j.status = 'RUNNING' AND j.lease_expires_at <= now())
      )
    ORDER BY j.scheduled_for ASC, j.created_at ASC
    LIMIT greatest(1, least(coalesce(p_limit, 5), 50))
    FOR UPDATE OF j SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.bank_sync_jobs j
    SET status = CASE
          WHEN cand.prev_status = 'RUNNING' AND (j.attempt_count + 1) >= j.max_attempts THEN 'FAILED'
          ELSE 'RUNNING'
        END,
        attempt_count = j.attempt_count + 1,
        lease_owner = CASE
          WHEN cand.prev_status = 'RUNNING' AND (j.attempt_count + 1) >= j.max_attempts THEN NULL
          ELSE p_worker_id
        END,
        lease_expires_at = CASE
          WHEN cand.prev_status = 'RUNNING' AND (j.attempt_count + 1) >= j.max_attempts THEN NULL
          ELSE now() + (greatest(500, coalesce(p_lease_ms, 60000)) * interval '1 millisecond')
        END,
        started_at = coalesce(j.started_at, now()),
        finished_at = CASE
          WHEN cand.prev_status = 'RUNNING' AND (j.attempt_count + 1) >= j.max_attempts THEN now()
          ELSE NULL
        END,
        error_code = CASE
          WHEN cand.prev_status = 'RUNNING' AND (j.attempt_count + 1) >= j.max_attempts THEN 'LEASE_EXPIRED_MAX_ATTEMPTS'
          ELSE j.error_code
        END
    FROM candidate cand
    WHERE j.id = cand.id
    RETURNING j.*
  ),
  touched_conn AS (
    UPDATE public.bank_connections c
    SET last_attempted_sync_at = now()
    FROM claimed cl
    WHERE c.id = cl.connection_id AND cl.status = 'RUNNING'
    RETURNING c.id
  )
  SELECT
    cl.id AS job_id,
    cl.user_id,
    cl.connection_id,
    cl.job_type,
    cl.attempt_count,
    cl.max_attempts,
    c.provider_id,
    c.provider_instance_id,
    c.environment,
    c.is_simulated,
    c.external_customer_id,
    c.consent_id,
    c.consent_status,
    c.consent_scopes,
    c.consent_from_date,
    c.consent_to_date,
    c.consent_expires_at,
    c.credentials_enc,
    c.connection_status,
    c.backfill_days,
    c.poll_interval_seconds
  FROM claimed cl
  JOIN public.bank_connections c ON c.id = cl.connection_id AND c.user_id = cl.user_id
  LEFT JOIN (SELECT count(*) AS _cnt FROM touched_conn) tc ON TRUE
  WHERE cl.status = 'RUNNING';
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_banksync_complete_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_user_id UUID,
  p_status TEXT,
  p_pages_fetched INTEGER DEFAULT 0,
  p_transactions_ingested INTEGER DEFAULT 0,
  p_transactions_deduped INTEGER DEFAULT 0,
  p_pending_staged INTEGER DEFAULT 0,
  p_reconciliation_flagged INTEGER DEFAULT 0,
  p_next_sync_at TIMESTAMPTZ DEFAULT NULL,
  p_retry_after_ms INTEGER DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL,
  p_error_message TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.bank_sync_jobs%ROWTYPE;
  v_conn public.bank_connections%ROWTYPE;
  v_has_pending BOOLEAN := FALSE;
  v_err_cat TEXT := NULL;
BEGIN
  SELECT * INTO v_job
  FROM public.bank_sync_jobs
  WHERE id = p_job_id AND user_id = p_user_id AND status = 'RUNNING' AND lease_owner = p_worker_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  SELECT * INTO v_conn
  FROM public.bank_connections
  WHERE id = v_job.connection_id AND user_id = p_user_id
  FOR UPDATE;

  IF p_error_code IS NOT NULL THEN
    v_err_cat := CASE
      WHEN p_error_code IN ('CONSENT_REVOKED', 'CONSENT_EXPIRED', 'REAUTH_REQUIRED', 'CONSENT_NOT_ACTIVE') THEN 'CONSENT'
      WHEN p_error_code LIKE '%RATE_LIMIT%' THEN 'RATE_LIMIT'
      WHEN p_error_code LIKE '%TIMEOUT%' OR p_error_code LIKE '%NETWORK%' OR p_error_code LIKE '%ECONN%' THEN 'TRANSIENT'
      ELSE 'PROVIDER_OR_INTERNAL'
    END;
  END IF;

  IF p_status = 'PENDING' AND p_retry_after_ms IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.bank_sync_jobs
      WHERE connection_id = v_job.connection_id AND status = 'PENDING'
    ) INTO v_has_pending;

    IF v_has_pending THEN
      UPDATE public.bank_sync_jobs
      SET status = 'FAILED',
          lease_owner = NULL,
          lease_expires_at = NULL,
          finished_at = now(),
          pages_fetched = p_pages_fetched,
          transactions_ingested = p_transactions_ingested,
          transactions_deduped = p_transactions_deduped,
          pending_staged = p_pending_staged,
          reconciliation_flagged = p_reconciliation_flagged,
          error_code = p_error_code,
          error_message = p_error_message
      WHERE id = p_job_id;
    ELSE
      UPDATE public.bank_sync_jobs
      SET status = CASE WHEN v_job.attempt_count >= v_job.max_attempts THEN 'FAILED' ELSE 'PENDING' END,
          scheduled_for = now() + (greatest(50, p_retry_after_ms) * interval '1 millisecond'),
          lease_owner = NULL,
          lease_expires_at = NULL,
          finished_at = CASE WHEN v_job.attempt_count >= v_job.max_attempts THEN now() ELSE NULL END,
          pages_fetched = p_pages_fetched,
          transactions_ingested = p_transactions_ingested,
          transactions_deduped = p_transactions_deduped,
          pending_staged = p_pending_staged,
          reconciliation_flagged = p_reconciliation_flagged,
          error_code = p_error_code,
          error_message = p_error_message
      WHERE id = p_job_id;
    END IF;
  ELSE
    UPDATE public.bank_sync_jobs
    SET status = p_status,
        lease_owner = NULL,
        lease_expires_at = NULL,
        finished_at = now(),
        pages_fetched = p_pages_fetched,
        transactions_ingested = p_transactions_ingested,
        transactions_deduped = p_transactions_deduped,
        pending_staged = p_pending_staged,
        reconciliation_flagged = p_reconciliation_flagged,
        error_code = p_error_code,
        error_message = p_error_message
    WHERE id = p_job_id;
  END IF;

  IF p_status IN ('SUCCEEDED', 'PARTIAL') THEN
    UPDATE public.bank_webhook_inbox
    SET status = 'DISPATCHED',
        processed_at = coalesce(processed_at, now())
    WHERE sync_job_id = p_job_id
      AND status = 'RECEIVED';

    UPDATE public.bank_connections
    SET last_synced_at = now(),
        next_sync_at = coalesce(p_next_sync_at, now() + (poll_interval_seconds * interval '1 second')),
        last_error_code = NULL,
        last_error_message = NULL,
        last_error_category = NULL,
        dirty_sync_pending = FALSE
    WHERE id = v_job.connection_id AND user_id = p_user_id;

    -- If a webhook arrived mid-sync, schedule immediate incremental follow-up
    IF v_conn.dirty_sync_pending
       AND v_conn.connection_status = 'ACTIVE'
       AND v_conn.consent_status = 'ACTIVE' THEN
      INSERT INTO public.bank_sync_jobs (
        id, user_id, connection_id, job_type, status, scheduled_for
      ) VALUES (
        gen_random_uuid(), p_user_id, v_job.connection_id, 'WEBHOOK_TRIGGERED', 'PENDING', now()
      )
      ON CONFLICT DO NOTHING;
    END IF;
  ELSIF p_error_code IS NOT NULL THEN
    UPDATE public.bank_connections
    SET last_error_code = p_error_code,
        last_error_message = p_error_message,
        last_error_category = v_err_cat
    WHERE id = v_job.connection_id AND user_id = p_user_id;
  END IF;

  INSERT INTO public.bank_sync_audit_log (
    user_id, connection_id, job_id, worker_id, action, details
  ) VALUES (
    p_user_id,
    v_job.connection_id,
    p_job_id,
    p_worker_id,
    'JOB_' || p_status,
    jsonb_build_object(
      'pages_fetched', p_pages_fetched,
      'ingested', p_transactions_ingested,
      'deduped', p_transactions_deduped,
      'pending_staged', p_pending_staged,
      'reconciliation_flagged', p_reconciliation_flagged,
      'error_code', p_error_code,
      'dirty_followup_scheduled', coalesce(v_conn.dirty_sync_pending, FALSE) AND p_status IN ('SUCCEEDED', 'PARTIAL')
    )
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_banksync_accept_webhook_event(
  TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TIMESTAMPTZ, JSONB
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fn_banksync_accept_webhook_event(
  TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TIMESTAMPTZ, JSONB
) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'banksync_worker') THEN
    GRANT EXECUTE ON FUNCTION public.fn_banksync_accept_webhook_event(
      TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TIMESTAMPTZ, JSONB
    ) TO banksync_worker;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
