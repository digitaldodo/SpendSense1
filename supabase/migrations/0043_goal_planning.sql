-- Migration 0043: Module D — Financial Goals & Contribution Ledger
-- Tables owned: public.financial_goals, public.goal_contributions
-- Security: RLS + column-level least-privilege grants + SECURITY DEFINER atomic RPCs
-- Accounting: BIGINT integer paise, UUID v7 IDs, immutable append-only contribution ledger,
--             ordered transaction-scoped advisory locks for retry/idempotency safety.

-- ---------------------------------------------------------------------------
-- 1. Financial Goals Table
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.financial_goals (
  id                         UUID PRIMARY KEY,
  user_id                    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name                       TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  description                TEXT CHECK (description IS NULL OR char_length(description) <= 500),
  target_amount_paise        BIGINT NOT NULL CHECK (target_amount_paise > 0),
  current_saved_paise        BIGINT NOT NULL DEFAULT 0 CHECK (current_saved_paise >= 0),
  monthly_contribution_paise BIGINT NOT NULL DEFAULT 0 CHECK (monthly_contribution_paise >= 0),
  target_date                DATE NOT NULL,
  priority_tier              SMALLINT NOT NULL DEFAULT 2 CHECK (priority_tier IN (1, 2, 3)),
  is_active                  BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at                 TIMESTAMPTZ,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- UUID v7 version-nibble enforcement (matches 0031 convention)
  CONSTRAINT chk_financial_goals_id_uuidv7 CHECK (substring(id::text FROM 15 FOR 1) = '7'),
  -- Composite uniqueness enables same-owner composite FKs from child tables
  CONSTRAINT uq_financial_goals_id_user UNIQUE (id, user_id)
);

COMMENT ON TABLE public.financial_goals IS
  'User-owned savings goals with integer-paise amounts, priority tiers (1-3), and soft deletion.';

CREATE OR REPLACE TRIGGER trg_financial_goals_updated_at
  BEFORE UPDATE ON public.financial_goals
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();

-- Ownership immutability guard (defense-in-depth alongside column-level UPDATE grants)
CREATE OR REPLACE FUNCTION public.fn_financial_goals_protect_owner()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Cannot change user ownership of a financial goal'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_financial_goals_protect_owner
  BEFORE UPDATE ON public.financial_goals
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_financial_goals_protect_owner();

-- ---------------------------------------------------------------------------
-- 2. Immutable Goal Contributions Ledger Table
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.goal_contributions (
  id                UUID PRIMARY KEY,
  goal_id           UUID NOT NULL,
  user_id           UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  amount_paise      BIGINT NOT NULL CHECK (amount_paise > 0),
  contribution_date DATE NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date,
  notes             TEXT CHECK (notes IS NULL OR char_length(notes) <= 500),
  idempotency_key   TEXT CHECK (
    idempotency_key IS NULL OR char_length(trim(idempotency_key)) BETWEEN 1 AND 128
  ),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_goal_contributions_id_uuidv7 CHECK (substring(id::text FROM 15 FOR 1) = '7'),
  -- Composite ownership FK prevents cross-user goal references; ON DELETE CASCADE preserves
  -- compatibility with fn_delete_own_account() (0016/0017) while authenticated DELETE is revoked.
  CONSTRAINT fk_goal_contributions_goal_owner
    FOREIGN KEY (goal_id, user_id)
    REFERENCES public.financial_goals(id, user_id)
    ON DELETE CASCADE
);

COMMENT ON TABLE public.goal_contributions IS
  'Append-only contribution ledger storing positive integer-paise deposits and IST cycle dates.';

-- ---------------------------------------------------------------------------
-- 3. Performance & Idempotency Indexes
-- ---------------------------------------------------------------------------

-- Matches Priority-Waterfall ordering (priorityTier ASC, targetDate ASC, id ASC) on non-deleted goals
CREATE INDEX IF NOT EXISTS idx_financial_goals_user_active_priority
  ON public.financial_goals (user_id, priority_tier ASC, target_date ASC, id ASC)
  WHERE deleted_at IS NULL;

-- Per-goal contribution history lookup
CREATE INDEX IF NOT EXISTS idx_goal_contributions_goal_date
  ON public.goal_contributions (goal_id, contribution_date DESC, created_at DESC);

-- Covering index for cycle commitment aggregation (Module D -> Module B GoalCommitmentProvider)
CREATE INDEX IF NOT EXISTS idx_goal_contributions_user_cycle
  ON public.goal_contributions (user_id, contribution_date, goal_id)
  INCLUDE (amount_paise);

-- User-scoped optional retry idempotency key uniqueness
CREATE UNIQUE INDEX IF NOT EXISTS uq_goal_contributions_user_idempotency
  ON public.goal_contributions (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Atomic Contribution Recording RPC
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_record_goal_contribution(
  p_id UUID,
  p_goal_id UUID,
  p_amount_paise BIGINT,
  p_contribution_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.goal_contributions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id UUID;
  v_target_date DATE;
  v_idem_key TEXT;
  v_id_lock BIGINT;
  v_key_lock BIGINT;
  v_existing public.goal_contributions;
  v_goal RECORD;
  v_contribution public.goal_contributions;
  c_max_bigint CONSTANT BIGINT := 9223372036854775807;
BEGIN
  -- 1. Authenticate caller strictly via JWT context
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  -- 2. Validate inputs and UUID v7 requirement
  IF p_id IS NULL OR substring(p_id::text FROM 15 FOR 1) <> '7' THEN
    RAISE EXCEPTION 'Contribution ID must be a valid UUID version 7' USING ERRCODE = '22000';
  END IF;

  IF p_goal_id IS NULL THEN
    RAISE EXCEPTION 'Goal ID is required' USING ERRCODE = '22000';
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'Contribution amount must be positive' USING ERRCODE = '22003';
  END IF;

  IF p_notes IS NOT NULL AND char_length(p_notes) > 500 THEN
    RAISE EXCEPTION 'Contribution notes must not exceed 500 characters' USING ERRCODE = '22001';
  END IF;

  v_idem_key := NULLIF(trim(p_idempotency_key), '');
  IF v_idem_key IS NOT NULL AND char_length(v_idem_key) > 128 THEN
    RAISE EXCEPTION 'Idempotency key must not exceed 128 characters' USING ERRCODE = '22001';
  END IF;

  v_target_date := coalesce(
    p_contribution_date,
    (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date
  );

  -- 3. Pre-lock fast-path idempotency checks (PK first, then user+idempotency_key)
  SELECT * INTO v_existing
    FROM public.goal_contributions
   WHERE id = p_id
     AND user_id = v_user_id;

  IF FOUND THEN
    IF v_existing.goal_id = p_goal_id
       AND v_existing.amount_paise = p_amount_paise
       AND v_existing.contribution_date = v_target_date
       AND (v_existing.notes IS NOT DISTINCT FROM p_notes)
       AND (v_existing.idempotency_key IS NOT DISTINCT FROM v_idem_key) THEN
      RETURN v_existing;
    ELSE
      RAISE EXCEPTION 'A contribution with this ID already exists with different attributes'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  IF v_idem_key IS NOT NULL THEN
    SELECT * INTO v_existing
      FROM public.goal_contributions
     WHERE user_id = v_user_id
       AND idempotency_key = v_idem_key;

    IF FOUND THEN
      IF v_existing.goal_id = p_goal_id
         AND v_existing.amount_paise = p_amount_paise
         AND v_existing.contribution_date = v_target_date
         AND (v_existing.notes IS NOT DISTINCT FROM p_notes) THEN
        RETURN v_existing;
      ELSE
        RAISE EXCEPTION 'Idempotency key already used with different contribution attributes'
          USING ERRCODE = '23505';
      END IF;
    END IF;
  END IF;

  -- 4. Acquire transaction-scoped advisory locks in canonical deadlock-free order:
  --    (a) 'goal_contrib_id:' || user_id || ':' || p_id
  --    (b) 'goal_contrib_key:' || user_id || ':' || v_idem_key  (when provided)
  --    Disjoint prefixes + fixed order prevent deadlocks across concurrent calls targeting
  --    different goals with the same idempotency key.
  v_id_lock := ('x' || substr(md5('goal_contrib_id:' || v_user_id::text || ':' || p_id::text), 1, 16))::bit(64)::bigint;
  PERFORM pg_advisory_xact_lock(v_id_lock);

  IF v_idem_key IS NOT NULL THEN
    v_key_lock := ('x' || substr(md5('goal_contrib_key:' || v_user_id::text || ':' || v_idem_key), 1, 16))::bit(64)::bigint;
    PERFORM pg_advisory_xact_lock(v_key_lock);
  END IF;

  -- 5. Post-lock serialized idempotency re-checks
  SELECT * INTO v_existing
    FROM public.goal_contributions
   WHERE id = p_id
     AND user_id = v_user_id;

  IF FOUND THEN
    IF v_existing.goal_id = p_goal_id
       AND v_existing.amount_paise = p_amount_paise
       AND v_existing.contribution_date = v_target_date
       AND (v_existing.notes IS NOT DISTINCT FROM p_notes)
       AND (v_existing.idempotency_key IS NOT DISTINCT FROM v_idem_key) THEN
      RETURN v_existing;
    ELSE
      RAISE EXCEPTION 'A contribution with this ID already exists with different attributes'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  IF v_idem_key IS NOT NULL THEN
    SELECT * INTO v_existing
      FROM public.goal_contributions
     WHERE user_id = v_user_id
       AND idempotency_key = v_idem_key;

    IF FOUND THEN
      IF v_existing.goal_id = p_goal_id
         AND v_existing.amount_paise = p_amount_paise
         AND v_existing.contribution_date = v_target_date
         AND (v_existing.notes IS NOT DISTINCT FROM p_notes) THEN
        RETURN v_existing;
      ELSE
        RAISE EXCEPTION 'Idempotency key already used with different contribution attributes'
          USING ERRCODE = '23505';
      END IF;
    END IF;
  END IF;

  -- 6. Lock parent goal row FOR UPDATE (after advisory checks)
  SELECT id, user_id, current_saved_paise, is_active, deleted_at
    INTO v_goal
    FROM public.financial_goals
   WHERE id = p_goal_id
     AND user_id = v_user_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial goal not found or access denied' USING ERRCODE = 'P0002';
  END IF;

  IF v_goal.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot record contribution for a deleted goal' USING ERRCODE = '22000';
  END IF;

  IF v_goal.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Cannot record contribution for an inactive goal' USING ERRCODE = '22000';
  END IF;

  -- 7. Guard against PostgreSQL BIGINT overflow before incrementing balance
  IF p_amount_paise > (c_max_bigint - v_goal.current_saved_paise) THEN
    RAISE EXCEPTION 'Contribution amount causes saved balance to exceed maximum BIGINT limit'
      USING ERRCODE = '22003';
  END IF;

  -- 8. Insert immutable ledger entry BEFORE balance update (aborts cleanly on any unique error)
  INSERT INTO public.goal_contributions (
    id,
    goal_id,
    user_id,
    amount_paise,
    contribution_date,
    notes,
    idempotency_key,
    created_at
  ) VALUES (
    p_id,
    p_goal_id,
    v_user_id,
    p_amount_paise,
    v_target_date,
    p_notes,
    v_idem_key,
    now()
  )
  RETURNING * INTO v_contribution;

  -- 9. Atomically increment parent saved balance
  UPDATE public.financial_goals
     SET current_saved_paise = v_goal.current_saved_paise + p_amount_paise,
         updated_at = now()
   WHERE id = p_goal_id
     AND user_id = v_user_id;

  RETURN v_contribution;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Atomic Goal Creation RPC (supports optional opening contribution)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_create_financial_goal(
  p_id UUID,
  p_name TEXT,
  p_target_amount_paise BIGINT,
  p_monthly_contribution_paise BIGINT DEFAULT 0,
  p_target_date DATE DEFAULT NULL,
  p_priority_tier SMALLINT DEFAULT 2,
  p_description TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT TRUE,
  p_initial_saved_paise BIGINT DEFAULT 0,
  p_initial_contribution_id UUID DEFAULT NULL,
  p_initial_contribution_date DATE DEFAULT NULL,
  p_initial_notes TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.financial_goals
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id UUID;
  v_initial_saved BIGINT;
  v_is_active BOOLEAN;
  v_goal public.financial_goals;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  IF p_id IS NULL OR substring(p_id::text FROM 15 FOR 1) <> '7' THEN
    RAISE EXCEPTION 'Goal ID must be a valid UUID version 7' USING ERRCODE = '22000';
  END IF;

  IF p_name IS NULL OR char_length(trim(p_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Goal name must be between 1 and 120 non-whitespace characters' USING ERRCODE = '22000';
  END IF;

  IF p_description IS NOT NULL AND char_length(p_description) > 500 THEN
    RAISE EXCEPTION 'Goal description must not exceed 500 characters' USING ERRCODE = '22001';
  END IF;

  IF p_target_amount_paise IS NULL OR p_target_amount_paise <= 0 THEN
    RAISE EXCEPTION 'Target amount must be positive' USING ERRCODE = '22003';
  END IF;

  IF p_monthly_contribution_paise IS NULL OR p_monthly_contribution_paise < 0 THEN
    RAISE EXCEPTION 'Monthly contribution must be non-negative' USING ERRCODE = '22003';
  END IF;

  IF p_target_date IS NULL THEN
    RAISE EXCEPTION 'Target date is required' USING ERRCODE = '22000';
  END IF;

  IF p_priority_tier IS NULL OR p_priority_tier NOT IN (1, 2, 3) THEN
    RAISE EXCEPTION 'Priority tier must be 1, 2, or 3' USING ERRCODE = '22023';
  END IF;

  v_is_active := coalesce(p_is_active, TRUE);
  v_initial_saved := coalesce(p_initial_saved_paise, 0);

  IF v_initial_saved < 0 THEN
    RAISE EXCEPTION 'Initial saved amount must be non-negative' USING ERRCODE = '22003';
  END IF;

  IF v_initial_saved > 0 THEN
    IF p_initial_contribution_id IS NULL OR substring(p_initial_contribution_id::text FROM 15 FOR 1) <> '7' THEN
      RAISE EXCEPTION 'Initial contribution ID must be a valid UUID version 7 when initial saved amount is positive'
        USING ERRCODE = '22000';
    END IF;
    IF v_is_active IS NOT TRUE THEN
      RAISE EXCEPTION 'Cannot record positive initial saved amount on an inactive goal'
        USING ERRCODE = '22000';
    END IF;
  END IF;

  -- Initialize goal strictly at 0 saved; any opening balance is committed atomically via ledger RPC
  INSERT INTO public.financial_goals (
    id,
    user_id,
    name,
    description,
    target_amount_paise,
    current_saved_paise,
    monthly_contribution_paise,
    target_date,
    priority_tier,
    is_active,
    deleted_at,
    created_at,
    updated_at
  ) VALUES (
    p_id,
    v_user_id,
    trim(p_name),
    p_description,
    p_target_amount_paise,
    0,
    p_monthly_contribution_paise,
    p_target_date,
    p_priority_tier,
    v_is_active,
    NULL,
    now(),
    now()
  )
  RETURNING * INTO v_goal;

  IF v_initial_saved > 0 THEN
    -- Any failure inside fn_record_goal_contribution rolls back the entire creation transaction
    PERFORM public.fn_record_goal_contribution(
      p_initial_contribution_id,
      p_id,
      v_initial_saved,
      p_initial_contribution_date,
      coalesce(p_initial_notes, 'Opening saved balance'),
      p_idempotency_key
    );

    SELECT * INTO v_goal
      FROM public.financial_goals
     WHERE id = p_id
       AND user_id = v_user_id;
  END IF;

  RETURN v_goal;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Row-Level Security & Least-Privilege Column Grants
-- ---------------------------------------------------------------------------

ALTER TABLE public.financial_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goal_contributions ENABLE ROW LEVEL SECURITY;

-- financial_goals policies (SELECT, INSERT, UPDATE own only; no authenticated DELETE)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'financial_goals' AND policyname = 'financial_goals_select_own'
  ) THEN
    CREATE POLICY "financial_goals_select_own"
      ON public.financial_goals FOR SELECT TO authenticated
      USING (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'financial_goals' AND policyname = 'financial_goals_insert_own'
  ) THEN
    CREATE POLICY "financial_goals_insert_own"
      ON public.financial_goals FOR INSERT TO authenticated
      WITH CHECK (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'financial_goals' AND policyname = 'financial_goals_update_own'
  ) THEN
    CREATE POLICY "financial_goals_update_own"
      ON public.financial_goals FOR UPDATE TO authenticated
      USING (user_id = auth.uid())
      WITH CHECK (user_id = auth.uid());
  END IF;

  -- goal_contributions policies (read-only SELECT for authenticated; mutations via RPC only)
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'goal_contributions' AND policyname = 'goal_contributions_select_own'
  ) THEN
    CREATE POLICY "goal_contributions_select_own"
      ON public.goal_contributions FOR SELECT TO authenticated
      USING (user_id = auth.uid());
  END IF;
END $$;

-- Table & column grants: financial_goals
REVOKE ALL ON public.financial_goals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.financial_goals TO authenticated;
GRANT INSERT (
  id,
  user_id,
  name,
  description,
  target_amount_paise,
  monthly_contribution_paise,
  target_date,
  priority_tier,
  is_active
) ON public.financial_goals TO authenticated;
GRANT UPDATE (
  name,
  description,
  target_amount_paise,
  monthly_contribution_paise,
  target_date,
  priority_tier,
  is_active,
  deleted_at
) ON public.financial_goals TO authenticated;
GRANT ALL ON public.financial_goals TO service_role;

-- Table grants: goal_contributions (append-only via RPC only)
REVOKE ALL ON public.goal_contributions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.goal_contributions TO authenticated;
GRANT ALL ON public.goal_contributions TO service_role;

-- Function execution grants
REVOKE ALL ON FUNCTION public.fn_financial_goals_protect_owner() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.fn_record_goal_contribution(UUID, UUID, BIGINT, DATE, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_record_goal_contribution(UUID, UUID, BIGINT, DATE, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.fn_create_financial_goal(UUID, TEXT, BIGINT, BIGINT, DATE, SMALLINT, TEXT, BOOLEAN, BIGINT, UUID, DATE, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_create_financial_goal(UUID, TEXT, BIGINT, BIGINT, DATE, SMALLINT, TEXT, BOOLEAN, BIGINT, UUID, DATE, TEXT, TEXT) TO authenticated, service_role;

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
