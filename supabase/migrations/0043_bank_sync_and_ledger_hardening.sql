-- Migration 0043: SpendSense BankSync Persistence, Least-Privilege Worker RPCs,
-- Simulator Isolation, and Forward-Only Ledger/Dashboard Regression Fixes.
-- Non-destructive, additive, owner-scoped with RLS and composite foreign keys.

-- ============================================================================
-- 1. Simulated Data Isolation & Expanded Ingestion Source Provenance
-- ============================================================================
ALTER TABLE public.financial_accounts
  ADD COLUMN IF NOT EXISTS is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS sync_provider TEXT,
  ADD COLUMN IF NOT EXISTS current_balance_paise BIGINT,
  ADD COLUMN IF NOT EXISTS available_balance_paise BIGINT,
  ADD COLUMN IF NOT EXISTS balance_synced_at TIMESTAMPTZ;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS is_simulated BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS chk_transactions_ingestion_source;

ALTER TABLE public.transactions
  ADD CONSTRAINT chk_transactions_ingestion_source
  CHECK (
    ingestion_source IN (
      'manual',
      'bank_statement',
      'sms',
      'notification',
      'message_share',
      'message',
      'account_aggregator',
      'mock_bank_api'
    )
  );

CREATE INDEX IF NOT EXISTS idx_transactions_user_simulated
  ON public.transactions(user_id, is_simulated, transaction_date DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_financial_accounts_user_simulated
  ON public.financial_accounts(user_id, is_simulated, is_active);

-- ============================================================================
-- 2. Forward-Only Fixes for Pre-Existing Balance & Dashboard Regressions
-- ============================================================================

-- 2a. Restore account_id IS NULL & is_simulated = FALSE scoping in fn_account_balances()
--     (fixes regression introduced in 0038/0039 where bank-account-linked entries
--      and simulated rows could distort manual Cash + Online/UPI balances).
CREATE OR REPLACE FUNCTION public.fn_account_balances()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id UUID;
  v_starting_cash BIGINT;
  v_starting_online BIGINT;
  v_starting_total BIGINT;
  v_configured BOOLEAN;
  v_configured_at TIMESTAMPTZ;

  v_cash_income BIGINT;
  v_cash_expense BIGINT;
  v_online_income BIGINT;
  v_online_expense BIGINT;

  v_transfers_cash_in BIGINT;
  v_transfers_cash_out BIGINT;
  v_transfers_online_in BIGINT;
  v_transfers_online_out BIGINT;

  v_cash_adjustments BIGINT;
  v_online_adjustments BIGINT;

  v_current_cash BIGINT;
  v_current_online BIGINT;
  v_total_available BIGINT;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to calculate account balances' USING ERRCODE = '28000';
  END IF;

  SELECT
    coalesce(starting_cash_paise, 0),
    coalesce(starting_online_paise, 0),
    coalesce(balances_configured, FALSE),
    balances_configured_at
  INTO
    v_starting_cash,
    v_starting_online,
    v_configured,
    v_configured_at
  FROM public.profiles
  WHERE id = v_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'starting_cash_paise', 0,
      'starting_online_paise', 0,
      'starting_total_paise', 0,
      'current_cash_paise', 0,
      'current_online_paise', 0,
      'total_available_paise', 0,
      'balances_configured', FALSE,
      'balances_configured_at', NULL
    );
  END IF;

  IF v_configured IS TRUE AND v_configured_at IS NOT NULL THEN
    SELECT
      coalesce(sum(amount_paise) FILTER (WHERE type = 'income' AND payment_method = 'cash'), 0),
      coalesce(sum(amount_paise) FILTER (WHERE type = 'expense' AND payment_method = 'cash'), 0),
      coalesce(sum(amount_paise) FILTER (WHERE type = 'income' AND payment_method IN ('online', 'upi')), 0),
      coalesce(sum(amount_paise) FILTER (WHERE type = 'expense' AND payment_method IN ('online', 'upi')), 0)
    INTO
      v_cash_income,
      v_cash_expense,
      v_online_income,
      v_online_expense
    FROM public.transactions
    WHERE user_id = v_user_id
      AND deleted_at IS NULL
      AND account_id IS NULL
      AND is_simulated = FALSE
      AND recorded_at > v_configured_at;

    SELECT
      coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND to_method = 'cash'), 0),
      coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND from_method = 'cash'), 0),
      coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND to_method IN ('online', 'upi')), 0),
      coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND from_method IN ('online', 'upi')), 0),
      coalesce(sum(adjustment_paise) FILTER (WHERE movement_type = 'adjustment' AND payment_method = 'cash'), 0),
      coalesce(sum(adjustment_paise) FILTER (WHERE movement_type = 'adjustment' AND payment_method IN ('online', 'upi')), 0)
    INTO
      v_transfers_cash_in,
      v_transfers_cash_out,
      v_transfers_online_in,
      v_transfers_online_out,
      v_cash_adjustments,
      v_online_adjustments
    FROM public.balance_movements
    WHERE user_id = v_user_id
      AND deleted_at IS NULL
      AND recorded_at > v_configured_at;
  ELSE
    v_starting_cash := 0;
    v_starting_online := 0;

    SELECT
      coalesce(sum(amount_paise) FILTER (WHERE type = 'income' AND payment_method = 'cash'), 0),
      coalesce(sum(amount_paise) FILTER (WHERE type = 'expense' AND payment_method = 'cash'), 0),
      coalesce(sum(amount_paise) FILTER (WHERE type = 'income' AND payment_method IN ('online', 'upi')), 0),
      coalesce(sum(amount_paise) FILTER (WHERE type = 'expense' AND payment_method IN ('online', 'upi')), 0)
    INTO
      v_cash_income,
      v_cash_expense,
      v_online_income,
      v_online_expense
    FROM public.transactions
    WHERE user_id = v_user_id
      AND deleted_at IS NULL
      AND account_id IS NULL
      AND is_simulated = FALSE;

    SELECT
      coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND to_method = 'cash'), 0),
      coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND from_method = 'cash'), 0),
      coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND to_method IN ('online', 'upi')), 0),
      coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND from_method IN ('online', 'upi')), 0),
      coalesce(sum(adjustment_paise) FILTER (WHERE movement_type = 'adjustment' AND payment_method = 'cash'), 0),
      coalesce(sum(adjustment_paise) FILTER (WHERE movement_type = 'adjustment' AND payment_method IN ('online', 'upi')), 0)
    INTO
      v_transfers_cash_in,
      v_transfers_cash_out,
      v_transfers_online_in,
      v_transfers_online_out,
      v_cash_adjustments,
      v_online_adjustments
    FROM public.balance_movements
    WHERE user_id = v_user_id
      AND deleted_at IS NULL;
  END IF;

  v_current_cash := v_starting_cash + v_cash_income - v_cash_expense + v_transfers_cash_in - v_transfers_cash_out + v_cash_adjustments;
  v_current_online := v_starting_online + v_online_income - v_online_expense + v_transfers_online_in - v_transfers_online_out + v_online_adjustments;
  v_starting_total := v_starting_cash + v_starting_online;
  v_total_available := v_current_cash + v_current_online;

  RETURN jsonb_build_object(
    'starting_cash_paise', v_starting_cash,
    'starting_online_paise', v_starting_online,
    'starting_total_paise', v_starting_total,
    'current_cash_paise', v_current_cash,
    'current_online_paise', v_current_online,
    'total_available_paise', v_total_available,
    'balances_configured', coalesce(v_configured, FALSE),
    'balances_configured_at', v_configured_at
  );
END;
$$;

-- 2b. Restore account_id IS NULL, is_simulated isolation, and FOR UPDATE lock in fn_validate_transaction_balance()
CREATE OR REPLACE FUNCTION public.fn_validate_transaction_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_configured BOOLEAN;
  v_configured_at TIMESTAMPTZ;
  v_starting_cash BIGINT;
  v_starting_online BIGINT;

  v_cash_income BIGINT;
  v_cash_expense BIGINT;
  v_online_income BIGINT;
  v_online_expense BIGINT;

  v_transfers_cash_in BIGINT;
  v_transfers_online_in BIGINT;

  v_cash_adjustments BIGINT;
  v_online_adjustments BIGINT;

  v_avail_cash BIGINT;
  v_avail_online BIGINT;
BEGIN
  IF NEW.account_id IS NOT NULL OR coalesce(NEW.is_simulated, FALSE) IS TRUE THEN
    RETURN NEW;
  END IF;

  v_user_id := coalesce(NEW.user_id, OLD.user_id);

  SELECT
    coalesce(balances_configured, FALSE),
    balances_configured_at,
    coalesce(starting_cash_paise, 0),
    coalesce(starting_online_paise, 0)
  INTO
    v_configured,
    v_configured_at,
    v_starting_cash,
    v_starting_online
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF v_configured IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  SELECT
    coalesce(sum(amount_paise) FILTER (WHERE type = 'income' AND payment_method = 'cash'), 0),
    coalesce(sum(amount_paise) FILTER (WHERE type = 'expense' AND payment_method = 'cash'), 0),
    coalesce(sum(amount_paise) FILTER (WHERE type = 'income' AND payment_method IN ('online', 'upi')), 0),
    coalesce(sum(amount_paise) FILTER (WHERE type = 'expense' AND payment_method IN ('online', 'upi')), 0)
  INTO
    v_cash_income,
    v_cash_expense,
    v_online_income,
    v_online_expense
  FROM public.transactions
  WHERE user_id = v_user_id
    AND deleted_at IS NULL
    AND account_id IS NULL
    AND is_simulated = FALSE
    AND (v_configured_at IS NULL OR recorded_at > v_configured_at)
    AND (TG_OP <> 'UPDATE' OR id <> NEW.id);

  SELECT
    coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND to_method = 'cash'), 0) -
    coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND from_method = 'cash'), 0),
    coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND to_method IN ('online', 'upi')), 0) -
    coalesce(sum(amount_paise) FILTER (WHERE movement_type = 'transfer' AND from_method IN ('online', 'upi')), 0),
    coalesce(sum(adjustment_paise) FILTER (WHERE movement_type = 'adjustment' AND payment_method = 'cash'), 0),
    coalesce(sum(adjustment_paise) FILTER (WHERE movement_type = 'adjustment' AND payment_method IN ('online', 'upi')), 0)
  INTO
    v_transfers_cash_in,
    v_transfers_online_in,
    v_cash_adjustments,
    v_online_adjustments
  FROM public.balance_movements
  WHERE user_id = v_user_id
    AND deleted_at IS NULL
    AND (v_configured_at IS NULL OR recorded_at > v_configured_at);

  v_avail_cash := v_starting_cash + v_cash_income - v_cash_expense + v_transfers_cash_in + v_cash_adjustments;
  v_avail_online := v_starting_online + v_online_income - v_online_expense + v_transfers_online_in + v_online_adjustments;

  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.deleted_at IS NULL THEN
    IF v_configured_at IS NULL OR NEW.recorded_at > v_configured_at THEN
      IF NEW.type = 'expense' THEN
        IF NEW.payment_method = 'cash' AND (v_avail_cash - NEW.amount_paise) < 0 THEN
          RAISE EXCEPTION 'Insufficient cash balance (available: % paise, required: % paise)',
            v_avail_cash, NEW.amount_paise
            USING ERRCODE = 'check_violation';
        ELSIF NEW.payment_method IN ('online', 'upi') AND (v_avail_online - NEW.amount_paise) < 0 THEN
          RAISE EXCEPTION 'Insufficient digital balance (available: % paise, required: % paise)',
            v_avail_online, NEW.amount_paise
            USING ERRCODE = 'check_violation';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 2c. Keep simulated accounts isolated from real financial account balances
CREATE OR REPLACE FUNCTION public.fn_financial_account_balances()
RETURNS TABLE(account_id UUID, current_balance_paise TEXT, transaction_count BIGINT, as_of_date DATE)
LANGUAGE SQL
SECURITY INVOKER
SET search_path = public, auth
AS $$
  SELECT a.id,
    coalesce(
      a.current_balance_paise,
      CASE WHEN a.account_type = 'credit_card'
        THEN a.opening_balance_paise + coalesce(sum(t.amount_paise) FILTER (WHERE t.type = 'expense'), 0)
          - coalesce(sum(t.amount_paise) FILTER (WHERE t.type = 'income'), 0)
        ELSE a.opening_balance_paise + coalesce(sum(t.amount_paise) FILTER (WHERE t.type = 'income'), 0)
          - coalesce(sum(t.amount_paise) FILTER (WHERE t.type = 'expense'), 0)
      END
    )::TEXT,
    count(t.id)::BIGINT,
    coalesce(max(t.transaction_date), a.opening_balance_date)
  FROM public.financial_accounts a
  LEFT JOIN public.transactions t ON t.account_id = a.id AND t.user_id = a.user_id
    AND t.deleted_at IS NULL
    AND t.is_simulated = FALSE
    AND (a.opening_balance_date IS NULL OR t.transaction_date > a.opening_balance_date)
  WHERE a.user_id = auth.uid()
    AND a.is_simulated = FALSE
  GROUP BY a.id
$$;

-- 2d. Restore confirmed transfer/card-settlement exclusion AND simulated isolation in fn_dashboard_summary()
--     (fixes double-counting regression introduced in 0037/0041 while preserving all 0041 output fields)
CREATE OR REPLACE FUNCTION public.fn_dashboard_summary(
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id UUID;
  v_income_paise BIGINT;
  v_expenses_paise BIGINT;
  v_net_cash_flow_paise BIGINT;
  v_spending_json JSONB;
  v_necessity_json JSONB;
  v_unclassified_necessity_json JSONB;
  v_recent_json JSONB;
  v_has_activity BOOLEAN;
  v_total_active_count BIGINT;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  IF p_start_date IS NOT NULL AND p_end_date IS NOT NULL AND p_start_date > p_end_date THEN
    RAISE EXCEPTION 'Start date cannot be after end date' USING ERRCODE = '22000';
  END IF;

  SELECT
    coalesce(sum(t.amount_paise) FILTER (WHERE t.type = 'income'), 0),
    coalesce(sum(t.amount_paise) FILTER (WHERE t.type = 'expense'), 0)
  INTO
    v_income_paise,
    v_expenses_paise
  FROM public.transactions t
  WHERE t.user_id = v_user_id
    AND t.deleted_at IS NULL
    AND t.is_simulated = FALSE
    AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
    AND (p_end_date IS NULL OR t.transaction_date <= p_end_date)
    AND NOT EXISTS (
      SELECT 1 FROM public.transaction_links l
      WHERE l.user_id = v_user_id
        AND l.status = 'confirmed'
        AND l.relationship IN ('transfer_pair', 'card_settlement', 'reversal_of')
        AND (l.source_transaction_id = t.id OR l.target_transaction_id = t.id)
    );

  v_net_cash_flow_paise := v_income_paise - v_expenses_paise;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'category_id', cat_summary.category_id,
        'category_name', coalesce(c.name, 'Uncategorized'),
        'category_color', coalesce(c.color, '#64748B'),
        'category_icon', c.icon,
        'amount_paise', cat_summary.cat_amount,
        'transaction_count', cat_summary.tx_count,
        'status', CASE WHEN cat_summary.category_id IS NULL THEN 'uncategorized' ELSE 'categorized' END,
        'share_percentage', CASE
          WHEN v_expenses_paise > 0 THEN
            round((cat_summary.cat_amount::numeric / v_expenses_paise::numeric) * 100, 1)
          ELSE 0
        END
      )
      ORDER BY cat_summary.cat_amount DESC
    ),
    '[]'::jsonb
  )
  INTO v_spending_json
  FROM (
    SELECT
      t.category_id,
      sum(t.amount_paise) AS cat_amount,
      count(*)::int AS tx_count
    FROM public.transactions t
    WHERE t.user_id = v_user_id
      AND t.deleted_at IS NULL
      AND t.is_simulated = FALSE
      AND t.type = 'expense'
      AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
      AND (p_end_date IS NULL OR t.transaction_date <= p_end_date)
      AND NOT EXISTS (
        SELECT 1 FROM public.transaction_links l
        WHERE l.user_id = v_user_id
          AND l.status = 'confirmed'
          AND l.relationship IN ('transfer_pair', 'card_settlement', 'reversal_of')
          AND (l.source_transaction_id = t.id OR l.target_transaction_id = t.id)
      )
    GROUP BY t.category_id
  ) cat_summary
  LEFT JOIN public.categories c ON c.id = cat_summary.category_id;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'necessity', nec.necessity,
        'label', nec.label,
        'amount_paise', coalesce(nec_summary.nec_amount, 0),
        'transaction_count', coalesce(nec_summary.tx_count, 0),
        'formatted_inr', '₹' || to_char((coalesce(nec_summary.nec_amount, 0)::numeric / 100), 'FM999,999,990.00'),
        'share_percentage', CASE
          WHEN v_expenses_paise > 0 THEN
            round((coalesce(nec_summary.nec_amount, 0)::numeric / v_expenses_paise::numeric) * 100, 1)
          ELSE 0
        END
      )
      ORDER BY nec.sort_order
    ),
    '[]'::jsonb
  )
  INTO v_necessity_json
  FROM (
    VALUES
      ('essential'::necessity_class, 'Essential', 1),
      ('optional'::necessity_class, 'Optional', 2),
      ('luxury'::necessity_class, 'Luxury', 3)
  ) AS nec(necessity, label, sort_order)
  LEFT JOIN (
    SELECT
      t.necessity,
      sum(t.amount_paise) AS nec_amount,
      count(*)::int AS tx_count
    FROM public.transactions t
    WHERE t.user_id = v_user_id
      AND t.deleted_at IS NULL
      AND t.is_simulated = FALSE
      AND t.type = 'expense'
      AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
      AND (p_end_date IS NULL OR t.transaction_date <= p_end_date)
      AND NOT EXISTS (
        SELECT 1 FROM public.transaction_links l
        WHERE l.user_id = v_user_id
          AND l.status = 'confirmed'
          AND l.relationship IN ('transfer_pair', 'card_settlement', 'reversal_of')
          AND (l.source_transaction_id = t.id OR l.target_transaction_id = t.id)
      )
    GROUP BY t.necessity
  ) nec_summary ON nec_summary.necessity = nec.necessity;

  SELECT jsonb_build_object(
    'amount_paise', coalesce(sum(t.amount_paise), 0),
    'transaction_count', count(*)::int,
    'formatted_inr', '₹' || to_char((coalesce(sum(t.amount_paise), 0)::numeric / 100), 'FM999,999,990.00'),
    'share_percentage', CASE
      WHEN v_expenses_paise > 0 THEN
        round((coalesce(sum(t.amount_paise), 0)::numeric / v_expenses_paise::numeric) * 100, 1)
      ELSE 0
    END
  )
  INTO v_unclassified_necessity_json
  FROM public.transactions t
  WHERE t.user_id = v_user_id
    AND t.deleted_at IS NULL
    AND t.is_simulated = FALSE
    AND t.type = 'expense'
    AND t.necessity IS NULL
    AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
    AND (p_end_date IS NULL OR t.transaction_date <= p_end_date)
    AND NOT EXISTS (
      SELECT 1 FROM public.transaction_links l
      WHERE l.user_id = v_user_id
        AND l.status = 'confirmed'
        AND l.relationship IN ('transfer_pair', 'card_settlement', 'reversal_of')
        AND (l.source_transaction_id = t.id OR l.target_transaction_id = t.id)
    );

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'amount_paise', t.amount_paise,
        'type', t.type,
        'category_id', t.category_id,
        'category_name', coalesce(c.name, 'Uncategorized'),
        'category_color', c.color,
        'category_icon', c.icon,
        'transaction_date', t.transaction_date,
        'payment_method', t.payment_method,
        'necessity', t.necessity,
        'description', t.description,
        'notes', t.notes,
        'created_at', t.created_at,
        'updated_at', t.updated_at
      )
      ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_recent_json
  FROM (
    SELECT t.*
    FROM public.transactions t
    WHERE t.user_id = v_user_id
      AND t.deleted_at IS NULL
      AND t.is_simulated = FALSE
      AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
      AND (p_end_date IS NULL OR t.transaction_date <= p_end_date)
    ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
    LIMIT 10
  ) t
  LEFT JOIN public.categories c ON c.id = t.category_id;

  v_has_activity := (v_income_paise > 0 OR v_expenses_paise > 0);

  SELECT count(*)
  INTO v_total_active_count
  FROM public.transactions
  WHERE user_id = v_user_id
    AND deleted_at IS NULL
    AND is_simulated = FALSE;

  RETURN jsonb_build_object(
    'income_paise', v_income_paise,
    'expenses_paise', v_expenses_paise,
    'net_cash_flow_paise', v_net_cash_flow_paise,
    'spending_composition', v_spending_json,
    'spending_by_necessity', v_necessity_json,
    'unclassified_necessity', v_unclassified_necessity_json,
    'recent_transactions', v_recent_json,
    'has_activity_in_range', v_has_activity,
    'total_active_transaction_count', v_total_active_count
  );
END;
$$;

-- ============================================================================
-- 3. BankSync Provider Connections, Mappings, Cursors, Jobs & Review Queue
-- ============================================================================

CREATE TABLE public.bank_connections (
  id                     UUID PRIMARY KEY,
  user_id                UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider_id            TEXT NOT NULL CHECK (provider_id IN ('banksim')),
  provider_instance_id   TEXT NOT NULL CHECK (char_length(trim(provider_instance_id)) BETWEEN 2 AND 80),
  environment            TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  is_simulated           BOOLEAN NOT NULL DEFAULT TRUE,
  external_customer_id   TEXT,
  consent_id             TEXT,
  consent_status         TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    consent_status IN ('PENDING', 'ACTIVE', 'EXPIRED', 'REVOKED', 'ERROR')
  ),
  consent_scopes         TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  consent_from_date      DATE,
  consent_to_date        DATE,
  consent_expires_at     TIMESTAMPTZ,
  credentials_enc        TEXT,
  connection_status      TEXT NOT NULL DEFAULT 'PENDING_AUTH' CHECK (
    connection_status IN ('PENDING_AUTH', 'ACTIVE', 'PAUSED', 'DISCONNECTED', 'REAUTH_REQUIRED', 'ERROR')
  ),
  backfill_days          INTEGER NOT NULL DEFAULT 90 CHECK (backfill_days BETWEEN 1 AND 365),
  poll_interval_seconds  INTEGER NOT NULL DEFAULT 900 CHECK (poll_interval_seconds BETWEEN 60 AND 86400),
  last_synced_at         TIMESTAMPTZ,
  next_sync_at           TIMESTAMPTZ,
  last_error_code        TEXT,
  last_error_message     TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_bank_connections_id_user UNIQUE (id, user_id),
  CONSTRAINT chk_bank_connections_sim_env CHECK (
    (is_simulated = TRUE AND environment = 'sandbox') OR (is_simulated = FALSE)
  )
);

CREATE INDEX idx_bank_connections_user_status ON public.bank_connections(user_id, connection_status);
CREATE INDEX idx_bank_connections_due_poll
  ON public.bank_connections(next_sync_at ASC)
  WHERE connection_status = 'ACTIVE' AND consent_status = 'ACTIVE';

CREATE TRIGGER trg_bank_connections_updated_at
  BEFORE UPDATE ON public.bank_connections
  FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

CREATE TABLE public.bank_external_accounts (
  id                          UUID PRIMARY KEY,
  user_id                     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  connection_id               UUID NOT NULL,
  financial_account_id        UUID NOT NULL,
  provider_id                 TEXT NOT NULL CHECK (provider_id IN ('banksim')),
  provider_instance_id        TEXT NOT NULL,
  external_account_id         TEXT NOT NULL CHECK (char_length(trim(external_account_id)) BETWEEN 1 AND 120),
  account_number_masked       TEXT NOT NULL CHECK (char_length(trim(account_number_masked)) BETWEEN 4 AND 32),
  ifsc_code                   TEXT,
  institution_name            TEXT NOT NULL,
  product_type                TEXT NOT NULL,
  balance_semantics           TEXT NOT NULL,
  currency                    CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  sync_enabled                BOOLEAN NOT NULL DEFAULT TRUE,
  is_simulated                BOOLEAN NOT NULL DEFAULT TRUE,
  last_ledger_balance_paise   BIGINT,
  last_available_balance_paise BIGINT,
  last_pending_hold_paise     BIGINT,
  balance_synced_at           TIMESTAMPTZ,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_bank_ext_account_id_user UNIQUE (id, user_id),
  CONSTRAINT uq_bank_ext_account_identity UNIQUE (user_id, provider_instance_id, external_account_id),
  CONSTRAINT fk_bank_ext_acc_connection_owner FOREIGN KEY (connection_id, user_id)
    REFERENCES public.bank_connections(id, user_id) ON DELETE CASCADE,
  CONSTRAINT fk_bank_ext_acc_financial_owner FOREIGN KEY (financial_account_id, user_id)
    REFERENCES public.financial_accounts(id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_bank_ext_accounts_connection ON public.bank_external_accounts(connection_id, sync_enabled);

CREATE TRIGGER trg_bank_external_accounts_updated_at
  BEFORE UPDATE ON public.bank_external_accounts
  FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

CREATE TABLE public.bank_sync_cursors (
  id                       UUID PRIMARY KEY,
  user_id                  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  connection_id            UUID NOT NULL,
  external_account_map_id  UUID NOT NULL,
  cursor_token             TEXT,
  sync_watermark           TEXT NOT NULL DEFAULT '0',
  backfill_from_date       DATE,
  backfill_to_date         DATE,
  backfill_completed       BOOLEAN NOT NULL DEFAULT FALSE,
  last_committed_at        TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_bank_sync_cursor_account UNIQUE (external_account_map_id),
  CONSTRAINT fk_bank_cursor_connection_owner FOREIGN KEY (connection_id, user_id)
    REFERENCES public.bank_connections(id, user_id) ON DELETE CASCADE,
  CONSTRAINT fk_bank_cursor_ext_account_owner FOREIGN KEY (external_account_map_id, user_id)
    REFERENCES public.bank_external_accounts(id, user_id) ON DELETE CASCADE
);

CREATE TRIGGER trg_bank_sync_cursors_updated_at
  BEFORE UPDATE ON public.bank_sync_cursors
  FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

CREATE TABLE public.bank_sync_jobs (
  id                     UUID PRIMARY KEY,
  user_id                UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  connection_id          UUID NOT NULL,
  job_type               TEXT NOT NULL CHECK (
    job_type IN ('INITIAL_BACKFILL', 'INCREMENTAL_POLL', 'WEBHOOK_TRIGGERED', 'MANUAL_SYNC')
  ),
  status                 TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED')
  ),
  attempt_count          INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts           INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  scheduled_for          TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_owner            TEXT,
  lease_expires_at       TIMESTAMPTZ,
  started_at             TIMESTAMPTZ,
  finished_at            TIMESTAMPTZ,
  pages_fetched          INTEGER NOT NULL DEFAULT 0 CHECK (pages_fetched >= 0),
  transactions_ingested  INTEGER NOT NULL DEFAULT 0 CHECK (transactions_ingested >= 0),
  transactions_deduped   INTEGER NOT NULL DEFAULT 0 CHECK (transactions_deduped >= 0),
  pending_staged         INTEGER NOT NULL DEFAULT 0 CHECK (pending_staged >= 0),
  reconciliation_flagged INTEGER NOT NULL DEFAULT 0 CHECK (reconciliation_flagged >= 0),
  error_code             TEXT,
  error_message          TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_bank_sync_jobs_id_user UNIQUE (id, user_id),
  CONSTRAINT fk_bank_sync_job_connection_owner FOREIGN KEY (connection_id, user_id)
    REFERENCES public.bank_connections(id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_bank_sync_jobs_claimable
  ON public.bank_sync_jobs(scheduled_for ASC, created_at ASC)
  WHERE status = 'PENDING';
CREATE INDEX idx_bank_sync_jobs_expired_lease
  ON public.bank_sync_jobs(lease_expires_at ASC)
  WHERE status = 'RUNNING';
CREATE INDEX idx_bank_sync_jobs_connection_hist
  ON public.bank_sync_jobs(connection_id, created_at DESC);

CREATE TRIGGER trg_bank_sync_jobs_updated_at
  BEFORE UPDATE ON public.bank_sync_jobs
  FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

CREATE TABLE public.bank_external_transactions (
  id                                UUID PRIMARY KEY,
  user_id                           UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  connection_id                     UUID NOT NULL,
  external_account_map_id           UUID NOT NULL,
  provider_id                       TEXT NOT NULL CHECK (provider_id IN ('banksim')),
  provider_instance_id              TEXT NOT NULL,
  external_account_id               TEXT NOT NULL,
  external_transaction_id           TEXT NOT NULL CHECK (char_length(trim(external_transaction_id)) BETWEEN 1 AND 160),
  reference_value                   TEXT,
  internal_transaction_id           UUID,
  status                            TEXT NOT NULL CHECK (status IN ('PENDING', 'BOOKED', 'FAILED', 'REVERSED')),
  operation_type                    TEXT NOT NULL,
  direction                         TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_paise                      BIGINT NOT NULL CHECK (amount_paise > 0),
  value_date                        DATE NOT NULL,
  booked_at                         TIMESTAMPTZ,
  reversed_external_transaction_id  TEXT,
  last_change_seq                   BIGINT NOT NULL DEFAULT 0,
  raw_metadata                      JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_simulated                      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at                        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                        TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_bank_ext_txn_id_user UNIQUE (id, user_id),
  CONSTRAINT uq_bank_ext_txn_identity UNIQUE (user_id, provider_instance_id, external_account_id, external_transaction_id),
  CONSTRAINT fk_bank_ext_txn_connection_owner FOREIGN KEY (connection_id, user_id)
    REFERENCES public.bank_connections(id, user_id) ON DELETE CASCADE,
  CONSTRAINT fk_bank_ext_txn_account_owner FOREIGN KEY (external_account_map_id, user_id)
    REFERENCES public.bank_external_accounts(id, user_id) ON DELETE CASCADE,
  CONSTRAINT fk_bank_ext_txn_internal_owner FOREIGN KEY (internal_transaction_id, user_id)
    REFERENCES public.transactions(id, user_id) ON DELETE SET NULL
);

CREATE INDEX idx_bank_ext_txns_conn_status
  ON public.bank_external_transactions(connection_id, status, value_date DESC);

CREATE TRIGGER trg_bank_external_transactions_updated_at
  BEFORE UPDATE ON public.bank_external_transactions
  FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

CREATE TABLE public.bank_reconciliation_reviews (
  id                              UUID PRIMARY KEY,
  user_id                         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  connection_id                   UUID NOT NULL,
  external_transaction_record_id  UUID,
  primary_transaction_id          UUID,
  candidate_transaction_ids       UUID[] NOT NULL DEFAULT ARRAY[]::uuid[],
  review_type                     TEXT NOT NULL CHECK (
    review_type IN ('AMBIGUOUS_TRANSFER', 'AMBIGUOUS_REFUND', 'UNMATCHED_REVERSAL', 'AMBIGUOUS_DUPLICATE')
  ),
  status                          TEXT NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (
    status IN ('PENDING_REVIEW', 'CONFIRMED_MATCH', 'MARKED_DISTINCT', 'DISMISSED')
  ),
  reason                          TEXT NOT NULL,
  metadata                        JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved_at                     TIMESTAMPTZ,
  created_at                      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                      TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT fk_bank_rev_connection_owner FOREIGN KEY (connection_id, user_id)
    REFERENCES public.bank_connections(id, user_id) ON DELETE CASCADE,
  CONSTRAINT fk_bank_rev_ext_txn_owner FOREIGN KEY (external_transaction_record_id, user_id)
    REFERENCES public.bank_external_transactions(id, user_id) ON DELETE SET NULL,
  CONSTRAINT fk_bank_rev_primary_txn_owner FOREIGN KEY (primary_transaction_id, user_id)
    REFERENCES public.transactions(id, user_id) ON DELETE SET NULL
);

CREATE INDEX idx_bank_reviews_user_status ON public.bank_reconciliation_reviews(user_id, status, created_at DESC);

CREATE TRIGGER trg_bank_reconciliation_reviews_updated_at
  BEFORE UPDATE ON public.bank_reconciliation_reviews
  FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

CREATE TABLE public.bank_sync_audit_log (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  connection_id  UUID,
  job_id         UUID,
  worker_id      TEXT NOT NULL,
  action         TEXT NOT NULL,
  details        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_bank_sync_audit_user ON public.bank_sync_audit_log(user_id, created_at DESC);

-- ============================================================================
-- 4. Strict Row-Level Security & Least-Privilege Column Access
-- ============================================================================
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'bank_connections',
    'bank_external_accounts',
    'bank_sync_cursors',
    'bank_sync_jobs',
    'bank_external_transactions',
    'bank_reconciliation_reviews',
    'bank_sync_audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_select_own') THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (user_id = auth.uid())', t || '_select_own', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_insert_own') THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid())', t || '_insert_own', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_update_own') THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid())', t || '_update_own', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_delete_own') THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (user_id = auth.uid())', t || '_delete_own', t);
    END IF;
  END LOOP;
END $$;

-- Authenticated callers may inspect their own connection metadata EXCEPT encrypted credentials_enc
REVOKE ALL ON public.bank_connections FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, user_id, provider_id, provider_instance_id, environment, is_simulated,
  external_customer_id, consent_id, consent_status, consent_scopes,
  consent_from_date, consent_to_date, consent_expires_at, connection_status,
  backfill_days, poll_interval_seconds, last_synced_at, next_sync_at,
  last_error_code, last_error_message, created_at, updated_at
) ON public.bank_connections TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.bank_connections TO authenticated;

GRANT SELECT ON public.bank_external_accounts, public.bank_sync_cursors, public.bank_sync_jobs,
  public.bank_external_transactions, public.bank_sync_audit_log TO authenticated;
GRANT SELECT, UPDATE ON public.bank_reconciliation_reviews TO authenticated;

-- Dedicated least-privilege role for the autonomous polling worker
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'banksync_worker') THEN
    CREATE ROLE banksync_worker NOLOGIN;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN NULL;
END $$;

-- ============================================================================
-- 5. Narrowly Scoped, Lease-Verified Worker RPCs (No Arbitrary Table Access)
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
    INSERT INTO public.bank_sync_jobs (
      id, user_id, connection_id, job_type, status, scheduled_for
    ) VALUES (
      gen_random_uuid(), v_rec.user_id, v_rec.id, 'INCREMENTAL_POLL', 'PENDING', now()
    );
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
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
        (j.status = 'PENDING' AND j.scheduled_for <= now())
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
BEGIN
  SELECT * INTO v_job
  FROM public.bank_sync_jobs
  WHERE id = p_job_id AND user_id = p_user_id AND status = 'RUNNING' AND lease_owner = p_worker_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF p_status = 'PENDING' AND p_retry_after_ms IS NOT NULL THEN
    -- Reschedule failed job for retry while attempts remain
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
    UPDATE public.bank_connections
    SET last_synced_at = now(),
        next_sync_at = coalesce(p_next_sync_at, now() + (poll_interval_seconds * interval '1 second')),
        last_error_code = NULL,
        last_error_message = NULL
    WHERE id = v_job.connection_id AND user_id = p_user_id;
  ELSIF p_error_code IS NOT NULL THEN
    UPDATE public.bank_connections
    SET last_error_code = p_error_code,
        last_error_message = p_error_message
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
      'error_code', p_error_code
    )
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_banksync_enqueue_due_polls(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_banksync_claim_next_jobs(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_banksync_complete_job(UUID, TEXT, UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fn_banksync_enqueue_due_polls(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_banksync_claim_next_jobs(TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_banksync_complete_job(UUID, TEXT, UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ, INTEGER, TEXT, TEXT) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'banksync_worker') THEN
    GRANT USAGE ON SCHEMA public TO banksync_worker;
    GRANT EXECUTE ON FUNCTION public.fn_banksync_enqueue_due_polls(TEXT) TO banksync_worker;
    GRANT EXECUTE ON FUNCTION public.fn_banksync_claim_next_jobs(TEXT, INTEGER, INTEGER) TO banksync_worker;
    GRANT EXECUTE ON FUNCTION public.fn_banksync_complete_job(UUID, TEXT, UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ, INTEGER, TEXT, TEXT) TO banksync_worker;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
