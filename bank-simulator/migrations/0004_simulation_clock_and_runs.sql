-- Migration 0004: Persistent Virtual Banking Clock, Simulation Runs,
-- Scheduled Instruction Extensions, and Idempotent Simulation Event Ledger.
-- Runs exclusively against the isolated BankSim PostgreSQL database.

-- 1. Virtual banking clock (decoupled strictly from real operational/auth time)
CREATE TABLE public.simulation_clocks (
  clock_id               TEXT PRIMARY KEY DEFAULT 'default' CHECK (char_length(trim(clock_id)) BETWEEN 1 AND 64),
  current_business_date  DATE NOT NULL DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date),
  mode                   TEXT NOT NULL DEFAULT 'RUNNING' CHECK (mode IN ('PAUSED', 'RUNNING', 'REAL_TIME')),
  real_time_anchor_utc   TIMESTAMPTZ,
  day_tick_count         BIGINT NOT NULL DEFAULT 0 CHECK (day_tick_count >= 0),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_simulation_clocks_updated_at
  BEFORE UPDATE ON public.simulation_clocks
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();

-- 2. Persistent simulation runs (seed, scenario, frequency, customer/accounts, progress cursor)
CREATE TABLE public.simulation_runs (
  id                     UUID PRIMARY KEY,
  simulation_key         TEXT NOT NULL UNIQUE CHECK (char_length(trim(simulation_key)) BETWEEN 1 AND 128),
  scenario_name          TEXT NOT NULL CHECK (char_length(trim(scenario_name)) BETWEEN 1 AND 80),
  persona_type           TEXT NOT NULL CHECK (persona_type IN (
    'COLLEGE_STUDENT',
    'SALARIED_PROFESSIONAL',
    'FREELANCER',
    'MIDDLE_CLASS_HOUSEHOLD',
    'HIGH_INCOME_PROFESSIONAL',
    'FINANCIALLY_STRESSED_BORROWER'
  )),
  seed                   TEXT NOT NULL CHECK (char_length(trim(seed)) BETWEEN 1 AND 128),
  start_business_date    DATE NOT NULL,
  last_processed_date    DATE,
  transaction_frequency  TEXT NOT NULL DEFAULT 'STANDARD' CHECK (transaction_frequency IN ('LOW', 'STANDARD', 'HIGH')),
  customer_id            UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  primary_account_id     UUID NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  secondary_account_id   UUID REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  prng_step              BIGINT NOT NULL DEFAULT 0 CHECK (prng_step >= 0),
  config_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
  status                 TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'COMPLETED')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_simulation_runs_status ON public.simulation_runs(status, start_business_date);

CREATE TRIGGER trg_simulation_runs_updated_at
  BEFORE UPDATE ON public.simulation_runs
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();

-- 3. Extend scheduled_instructions additively to bind simulated recurring instructions cleanly
ALTER TABLE public.scheduled_instructions
  ADD COLUMN simulation_run_id UUID REFERENCES public.simulation_runs(id) ON DELETE RESTRICT,
  ADD COLUMN operation_type TEXT,
  ADD COLUMN classification_hint TEXT CHECK (
    classification_hint IS NULL OR classification_hint IN (
      'CONSUMPTION_EXPENSE',
      'INCOME_INFLOW',
      'ATM_CASH_WITHDRAWAL',
      'INTERNAL_TRANSFER',
      'INVESTMENT_MOVEMENT',
      'P2P_TRANSFER',
      'REVERSAL_OR_REFUND',
      'BANK_FEE_OR_INTEREST'
    )
  ),
  ADD COLUMN day_of_month INTEGER CHECK (day_of_month IS NULL OR (day_of_month BETWEEN 1 AND 28)),
  ADD COLUMN delay_days INTEGER NOT NULL DEFAULT 0 CHECK (delay_days >= 0),
  ADD COLUMN active_until_date DATE;

CREATE INDEX idx_scheduled_instructions_sim_run
  ON public.scheduled_instructions(simulation_run_id, status, next_execution_date ASC)
  WHERE simulation_run_id IS NOT NULL;

-- 4. Append-only simulation event execution log (prevents duplicate execution across restarts/retries)
CREATE TABLE public.simulation_events (
  id                            UUID PRIMARY KEY,
  simulation_run_id             UUID NOT NULL REFERENCES public.simulation_runs(id) ON DELETE RESTRICT,
  scheduled_instruction_id      UUID REFERENCES public.scheduled_instructions(id) ON DELETE RESTRICT,
  event_key                     TEXT NOT NULL UNIQUE CHECK (char_length(trim(event_key)) BETWEEN 3 AND 180),
  business_date                 DATE NOT NULL,
  event_category                TEXT NOT NULL,
  classification_hint           TEXT NOT NULL CHECK (classification_hint IN (
    'CONSUMPTION_EXPENSE',
    'INCOME_INFLOW',
    'ATM_CASH_WITHDRAWAL',
    'INTERNAL_TRANSFER',
    'INVESTMENT_MOVEMENT',
    'P2P_TRANSFER',
    'REVERSAL_OR_REFUND',
    'BANK_FEE_OR_INTEREST'
  )),
  bank_transaction_id           UUID REFERENCES public.bank_transactions(id) ON DELETE RESTRICT,
  related_bank_transaction_id   UUID REFERENCES public.bank_transactions(id) ON DELETE RESTRICT,
  outcome_status                TEXT NOT NULL CHECK (outcome_status IN (
    'BOOKED', 'PENDING', 'FAILED', 'REVERSED', 'SKIPPED_INSUFFICIENT_FUNDS'
  )),
  error_message                 TEXT,
  created_at                    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_simulation_events_run_date
  ON public.simulation_events(simulation_run_id, business_date ASC, created_at ASC);

CREATE TRIGGER trg_simulation_events_append_only
  BEFORE UPDATE OR DELETE ON public.simulation_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_reject_mutation();
