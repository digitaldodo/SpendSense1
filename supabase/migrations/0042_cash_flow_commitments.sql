-- SpendSense Migration 0042: Module B (Safe-to-Spend & Cash-Flow Commitments)
-- Owner: Arun Kushwah (2315000441)
-- Note: Slot 0041 was occupied by 0041_merchant_rules_and_personalization.sql on main;
-- this additive migration uses slot 0042.
-- Preserves all RLS guarantees, BIGINT paise arithmetic, and append-only migration history.

CREATE TABLE IF NOT EXISTS public.cash_flow_commitments (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (
    kind IN ('expected_income', 'recurring_bill', 'one_off_bill', 'cash_buffer', 'pay_cycle_config')
  ),
  label TEXT NOT NULL CHECK (char_length(trim(label)) BETWEEN 1 AND 120),
  amount_paise BIGINT NOT NULL CHECK (amount_paise >= 0),
  cadence TEXT NOT NULL DEFAULT 'monthly' CHECK (
    cadence IN ('once', 'weekly', 'biweekly', 'monthly', 'quarterly', 'annual')
  ),
  due_date DATE,
  due_day_of_month SMALLINT CHECK (
    due_day_of_month IS NULL OR (due_day_of_month BETWEEN 1 AND 31)
  ),
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  merchant_hint TEXT CHECK (
    merchant_hint IS NULL OR char_length(trim(merchant_hint)) BETWEEN 1 AND 120
  ),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT CHECK (notes IS NULL OR char_length(notes) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cash_flow_commitments_user_active
  ON public.cash_flow_commitments (user_id, is_active, kind);

CREATE INDEX IF NOT EXISTS idx_cash_flow_commitments_user_due_date
  ON public.cash_flow_commitments (user_id, due_date)
  WHERE is_active = TRUE AND due_date IS NOT NULL;

DROP TRIGGER IF EXISTS trg_cash_flow_commitments_updated_at ON public.cash_flow_commitments;
CREATE TRIGGER trg_cash_flow_commitments_updated_at
  BEFORE UPDATE ON public.cash_flow_commitments
  FOR EACH ROW EXECUTE FUNCTION public.fn_set_updated_at();

ALTER TABLE public.cash_flow_commitments ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'cash_flow_commitments'
      AND policyname = 'cash_flow_commitments_select_own'
  ) THEN
    CREATE POLICY cash_flow_commitments_select_own
      ON public.cash_flow_commitments
      FOR SELECT TO authenticated
      USING (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'cash_flow_commitments'
      AND policyname = 'cash_flow_commitments_insert_own'
  ) THEN
    CREATE POLICY cash_flow_commitments_insert_own
      ON public.cash_flow_commitments
      FOR INSERT TO authenticated
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'cash_flow_commitments'
      AND policyname = 'cash_flow_commitments_update_own'
  ) THEN
    CREATE POLICY cash_flow_commitments_update_own
      ON public.cash_flow_commitments
      FOR UPDATE TO authenticated
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'cash_flow_commitments'
      AND policyname = 'cash_flow_commitments_delete_own'
  ) THEN
    CREATE POLICY cash_flow_commitments_delete_own
      ON public.cash_flow_commitments
      FOR DELETE TO authenticated
      USING (auth.uid() = user_id);
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.cash_flow_commitments TO authenticated;
GRANT ALL ON public.cash_flow_commitments TO service_role;

NOTIFY pgrst, 'reload schema';
