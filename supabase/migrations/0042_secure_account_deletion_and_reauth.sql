-- Migration 0042: Secure Account Deletion Challenges, Idempotent Deletion Jobs & Full Reverse-Dependency Purge
-- Supports Google-only OAuth reauthentication, verified-email OTP verification, and password verification
-- without forcing Google-only accounts to create a SpendSense password.
-- Also updates fn_delete_own_account() to purge all user-owned tables introduced in migrations 0017–0041
-- in reverse-dependency order (including tables with ON DELETE RESTRICT foreign keys).

-- 1. Account deletion reauthentication challenges (strictly server / service_role only)
CREATE TABLE IF NOT EXISTS public.account_deletion_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('google_oauth', 'email_otp', 'password')),
  target_email TEXT NOT NULL,
  expected_provider_uid TEXT,
  oauth_state_hash TEXT,
  attempt_count INT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  resend_count INT NOT NULL DEFAULT 0 CHECK (resend_count >= 0),
  last_sent_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  verified_proof_hash TEXT,
  consumed_at TIMESTAMPTZ,
  invalidated_reason TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS account_deletion_challenges_user_created_idx
  ON public.account_deletion_challenges (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS account_deletion_challenges_user_active_idx
  ON public.account_deletion_challenges (user_id, method, expires_at)
  WHERE consumed_at IS NULL AND invalidated_reason IS NULL;

ALTER TABLE public.account_deletion_challenges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.account_deletion_challenges FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.account_deletion_challenges TO service_role;

-- 2. Idempotent deletion progress ledger (tracks storage purge, DB purge, and auth revocation)
CREATE TABLE IF NOT EXISTS public.account_deletion_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  challenge_id UUID,
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'storage_purged', 'db_purged', 'auth_revoked', 'completed', 'failed')),
  step_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS account_deletion_jobs_user_idx
  ON public.account_deletion_jobs (user_id, started_at DESC);

ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.account_deletion_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.account_deletion_jobs TO service_role;

-- 3. Complete reverse-dependency purge function scoped by explicit UUID parameter (service_role only)
CREATE OR REPLACE FUNCTION public.fn_delete_user_account_by_id(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID required' USING ERRCODE = '22004';
  END IF;

  -- Clean child / restricted ledger & tax records first
  DELETE FROM public.person_money_settlements WHERE user_id = p_user_id;
  DELETE FROM public.person_money_records WHERE user_id = p_user_id;
  DELETE FROM public.people WHERE user_id = p_user_id;

  DELETE FROM public.statement_import_batch_items WHERE user_id = p_user_id;
  DELETE FROM public.transaction_links WHERE user_id = p_user_id;
  DELETE FROM public.account_movements WHERE user_id = p_user_id;
  DELETE FROM public.balance_movements WHERE user_id = p_user_id;

  DELETE FROM public.tax_extracted_fields WHERE user_id = p_user_id;
  DELETE FROM public.financial_documents WHERE user_id = p_user_id;
  DELETE FROM public.tax_profiles WHERE user_id = p_user_id;

  -- Transactions reference categories, financial_accounts, and statement_import_batches (ON DELETE RESTRICT)
  DELETE FROM public.transactions WHERE user_id = p_user_id;
  DELETE FROM public.statement_import_batches WHERE user_id = p_user_id;

  -- Merchant rules reference categories (ON DELETE RESTRICT)
  DELETE FROM public.merchant_rules WHERE user_id = p_user_id;
  DELETE FROM public.categories WHERE user_id = p_user_id;
  DELETE FROM public.financial_accounts WHERE user_id = p_user_id;

  DELETE FROM public.outbox_events WHERE user_id = p_user_id;
  DELETE FROM public.user_sheet_connections WHERE user_id = p_user_id;
  DELETE FROM public.app_lock_challenges WHERE user_id = p_user_id;
  DELETE FROM public.app_lock_credentials WHERE user_id = p_user_id;
  DELETE FROM public.account_deletion_challenges WHERE user_id = p_user_id;

  -- Finally delete profile row
  DELETE FROM public.profiles WHERE id = p_user_id;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_delete_user_account_by_id(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_delete_user_account_by_id(UUID) TO service_role;

-- 4. Update authenticated self-service wrapper fn_delete_own_account() to run full cleanup for auth.uid()
CREATE OR REPLACE FUNCTION public.fn_delete_own_account()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id UUID := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  RETURN public.fn_delete_user_account_by_id(v_user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_delete_own_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_delete_own_account() TO authenticated;
