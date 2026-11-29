-- Migration 0041: Cross-Device Merchant Rules Personalization, Expanded ML Provenance & Dashboard Data Integrity
-- Preserves all RLS guarantees, append-only schema history, and BIGINT paise arithmetic.

-- 1. Enhance public.merchant_rules (created in 0028) for full cross-device personalization
ALTER TABLE public.merchant_rules
  ADD COLUMN IF NOT EXISTS display_name TEXT CHECK (display_name IS NULL OR char_length(trim(display_name)) BETWEEN 1 AND 160),
  ADD COLUMN IF NOT EXISTS necessity public.necessity_class,
  ADD COLUMN IF NOT EXISTS rule_source TEXT NOT NULL DEFAULT 'user_confirmed';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_merchant_rules_source'
  ) THEN
    ALTER TABLE public.merchant_rules
      ADD CONSTRAINT chk_merchant_rules_source
      CHECK (rule_source IN ('manual', 'user_confirmed', 'auto_promoted'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_merchant_rules_user_enabled
  ON public.merchant_rules (user_id, is_enabled, transaction_type);

-- 2. Expand chk_transactions_categorization_method to support calibrated hybrid ML & verified catalogs
ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS chk_transactions_categorization_method;

ALTER TABLE public.transactions
  ADD CONSTRAINT chk_transactions_categorization_method
  CHECK (
    categorization_method IS NULL OR categorization_method IN (
      'weak_supervision',
      'anchored_fasttext',
      'hybrid_ml',
      'verified_merchant',
      'user_rule',
      'user_correction',
      'manual',
      'none'
    )
  );

-- 3. Hardened fn_dashboard_summary:
--    - Removes hardcoded 'help-circle' fallback icon (returns c.icon / NULL cleanly)
--    - Emits transaction_count and category status ('categorized' | 'uncategorized')
--    - Emits unclassified_necessity alongside Essential/Optional/Luxury with shared total-expense denominator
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
    coalesce(sum(amount_paise) FILTER (WHERE type = 'income'), 0),
    coalesce(sum(amount_paise) FILTER (WHERE type = 'expense'), 0)
  INTO
    v_income_paise,
    v_expenses_paise
  FROM public.transactions
  WHERE user_id = v_user_id
    AND deleted_at IS NULL
    AND (p_start_date IS NULL OR transaction_date >= p_start_date)
    AND (p_end_date IS NULL OR transaction_date <= p_end_date);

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
      AND t.type = 'expense'
      AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
      AND (p_end_date IS NULL OR t.transaction_date <= p_end_date)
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
      AND t.type = 'expense'
      AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
      AND (p_end_date IS NULL OR t.transaction_date <= p_end_date)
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
    AND t.type = 'expense'
    AND t.necessity IS NULL
    AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
    AND (p_end_date IS NULL OR t.transaction_date <= p_end_date);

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
    AND deleted_at IS NULL;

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

GRANT EXECUTE ON FUNCTION public.fn_dashboard_summary(DATE, DATE) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_dashboard_summary(DATE, DATE) FROM public, anon;
