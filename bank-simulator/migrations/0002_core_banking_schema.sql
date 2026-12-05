-- Migration 0002: BankSim core banking, double-entry ledger, counterparties,
-- holds, scheduled instructions, snapshots, and idempotency schema.
-- Runs exclusively against the isolated BankSim PostgreSQL database.

-- Shared trigger helpers
CREATE OR REPLACE FUNCTION public.fn_banksim_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_banksim_reject_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Append-only ledger table "%" forbids % operations', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '0A000';
END;
$$;

-- 1. Customers (synthetic identities only)
CREATE TABLE public.customers (
  id                     UUID PRIMARY KEY,
  external_customer_ref  TEXT NOT NULL UNIQUE CHECK (char_length(trim(external_customer_ref)) BETWEEN 3 AND 64),
  full_name              TEXT NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 2 AND 120),
  email                  TEXT NOT NULL UNIQUE CHECK (char_length(trim(email)) BETWEEN 5 AND 160),
  mobile_masked          TEXT NOT NULL CHECK (mobile_masked ~ '^X{4,8}[0-9]{4}$'),
  kyc_tier               TEXT NOT NULL DEFAULT 'FULL_SYNTHETIC' CHECK (kyc_tier IN ('MINIMAL', 'FULL_SYNTHETIC')),
  status                 TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'FROZEN', 'CLOSED')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();

-- 2. Bank accounts & institutional clearing/control accounts
-- Accommodates deposit products (SAVINGS, CURRENT) cleanly separated from future
-- CREDIT_CARD, LOAN, and INVESTMENT semantics, plus SYSTEM_CLEARING double-entry accounts.
CREATE TABLE public.bank_accounts (
  id                       UUID PRIMARY KEY,
  customer_id              UUID REFERENCES public.customers(id) ON DELETE RESTRICT,
  is_system_account        BOOLEAN NOT NULL DEFAULT FALSE,
  system_account_code      TEXT UNIQUE,
  account_number           TEXT NOT NULL UNIQUE CHECK (char_length(trim(account_number)) BETWEEN 6 AND 32),
  account_number_masked    TEXT NOT NULL CHECK (char_length(trim(account_number_masked)) BETWEEN 4 AND 32),
  ifsc_code                TEXT NOT NULL DEFAULT 'BSIM0000001' CHECK (ifsc_code ~ '^BSIM[A-Z0-9]{7}$'),
  institution_name         TEXT NOT NULL DEFAULT 'BankSim Synthetic Bank',
  product_type             TEXT NOT NULL CHECK (product_type IN (
    'SAVINGS', 'CURRENT', 'CREDIT_CARD', 'LOAN', 'INVESTMENT', 'SYSTEM_CLEARING'
  )),
  balance_semantics        TEXT NOT NULL CHECK (balance_semantics IN (
    'DEPOSIT_ASSET', 'REVOLVING_CREDIT_LIABILITY', 'LOAN_LIABILITY', 'INVESTMENT_HOLDING', 'SYSTEM_CONTROL'
  )),
  currency                 CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  ledger_balance_paise     BIGINT NOT NULL DEFAULT 0,
  available_balance_paise  BIGINT NOT NULL DEFAULT 0,
  pending_hold_paise       BIGINT NOT NULL DEFAULT 0 CHECK (pending_hold_paise >= 0),
  overdraft_limit_paise    BIGINT NOT NULL DEFAULT 0 CHECK (overdraft_limit_paise >= 0),
  credit_limit_paise       BIGINT CHECK (credit_limit_paise IS NULL OR credit_limit_paise >= 0),
  status                   TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'FROZEN', 'CLOSED')),
  opened_business_date     DATE NOT NULL DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_bank_accounts_owner_type CHECK (
    (is_system_account = FALSE AND customer_id IS NOT NULL AND system_account_code IS NULL AND product_type <> 'SYSTEM_CLEARING')
    OR (is_system_account = TRUE AND customer_id IS NULL AND system_account_code IS NOT NULL AND product_type = 'SYSTEM_CLEARING' AND balance_semantics = 'SYSTEM_CONTROL')
  ),
  CONSTRAINT chk_bank_accounts_product_semantics CHECK (
    (product_type IN ('SAVINGS', 'CURRENT') AND balance_semantics = 'DEPOSIT_ASSET' AND credit_limit_paise IS NULL)
    OR (product_type = 'CREDIT_CARD' AND balance_semantics = 'REVOLVING_CREDIT_LIABILITY')
    OR (product_type = 'LOAN' AND balance_semantics = 'LOAN_LIABILITY')
    OR (product_type = 'INVESTMENT' AND balance_semantics = 'INVESTMENT_HOLDING')
    OR (product_type = 'SYSTEM_CLEARING' AND balance_semantics = 'SYSTEM_CONTROL')
  ),
  CONSTRAINT chk_bank_accounts_savings_no_od CHECK (
    product_type <> 'SAVINGS' OR overdraft_limit_paise = 0
  ),
  CONSTRAINT chk_bank_accounts_deposit_balance_invariant CHECK (
    balance_semantics <> 'DEPOSIT_ASSET'
    OR (
      available_balance_paise = ledger_balance_paise - pending_hold_paise
      AND ledger_balance_paise >= -overdraft_limit_paise
      AND available_balance_paise >= -overdraft_limit_paise
    )
  )
);

CREATE INDEX idx_bank_accounts_customer ON public.bank_accounts(customer_id, product_type, status)
  WHERE is_system_account = FALSE;

CREATE TRIGGER trg_bank_accounts_updated_at
  BEFORE UPDATE ON public.bank_accounts
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();

-- 3. Counterparties (synthetic payees/payers)
CREATE TABLE public.counterparties (
  id                     UUID PRIMARY KEY,
  customer_id            UUID REFERENCES public.customers(id) ON DELETE RESTRICT,
  counterparty_type      TEXT NOT NULL CHECK (counterparty_type IN (
    'MERCHANT', 'EMPLOYER', 'UTILITY', 'INDIVIDUAL', 'BANK_SYSTEM', 'SELF_INTERNAL'
  )),
  display_name           TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 160),
  vpa_handle             TEXT,
  account_number_masked  TEXT,
  ifsc_code              TEXT,
  merchant_category      TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_counterparties_customer ON public.counterparties(customer_id, counterparty_type);

-- 4. Journal entries & double-entry postings (append-only accounting core)
CREATE TABLE public.journal_entries (
  id                    UUID PRIMARY KEY,
  entry_type            TEXT NOT NULL CHECK (entry_type IN (
    'OPENING_FUNDING', 'SETTLEMENT', 'COMPENSATING_REVERSAL', 'FEE', 'INTEREST'
  )),
  description           TEXT NOT NULL CHECK (char_length(trim(description)) BETWEEN 1 AND 300),
  currency              CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  posted_business_date  DATE NOT NULL DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_journal_entries_append_only
  BEFORE UPDATE OR DELETE ON public.journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_reject_mutation();

CREATE TABLE public.journal_postings (
  id                   UUID PRIMARY KEY,
  journal_entry_id     UUID NOT NULL REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  account_id           UUID NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  entry_side           TEXT NOT NULL CHECK (entry_side IN ('DEBIT', 'CREDIT')),
  amount_paise         BIGINT NOT NULL CHECK (amount_paise > 0),
  signed_amount_paise  BIGINT NOT NULL CHECK (
    (entry_side = 'CREDIT' AND signed_amount_paise = amount_paise)
    OR (entry_side = 'DEBIT' AND signed_amount_paise = -amount_paise)
  ),
  balance_after_paise  BIGINT NOT NULL,
  posting_sequence     BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_journal_postings_entry ON public.journal_postings(journal_entry_id);
CREATE INDEX idx_journal_postings_account_seq ON public.journal_postings(account_id, posting_sequence ASC);

CREATE TRIGGER trg_journal_postings_append_only
  BEFORE UPDATE OR DELETE ON public.journal_postings
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_reject_mutation();

CREATE OR REPLACE FUNCTION public.fn_banksim_verify_journal_entry_balanced()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_sum BIGINT;
  v_count INTEGER;
BEGIN
  SELECT coalesce(sum(signed_amount_paise), 0), count(*)
  INTO v_sum, v_count
  FROM public.journal_postings
  WHERE journal_entry_id = NEW.journal_entry_id;

  IF v_count < 2 OR v_sum <> 0 THEN
    RAISE EXCEPTION 'Unbalanced journal_entry % (postings=%, net_signed_paise=%)', NEW.journal_entry_id, v_count, v_sum
      USING ERRCODE = '22000';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_journal_postings_check_balanced
  AFTER INSERT ON public.journal_postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_verify_journal_entry_balanced();

-- 5. Bank transactions (customer-visible ledger records + lifecycle)
CREATE TABLE public.bank_transactions (
  id                         UUID PRIMARY KEY,
  sequence_no                BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  external_transaction_id    TEXT NOT NULL UNIQUE,
  account_id                 UUID NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  related_account_id         UUID REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  counterparty_id            UUID REFERENCES public.counterparties(id) ON DELETE RESTRICT,
  journal_entry_id           UUID REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  reversed_transaction_id    UUID REFERENCES public.bank_transactions(id) ON DELETE RESTRICT,
  operation_type             TEXT NOT NULL CHECK (operation_type IN (
    'OPENING_FUNDING', 'DEPOSIT', 'WITHDRAWAL', 'UPI_DEBIT', 'UPI_CREDIT',
    'NEFT_TRANSFER', 'IMPS_TRANSFER', 'INTERNAL_TRANSFER', 'MERCHANT_PURCHASE',
    'SALARY_CREDIT', 'REFUND', 'REVERSAL', 'TRANSACTION_FEE', 'INTEREST_CREDIT'
  )),
  direction                  TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  rail                       TEXT NOT NULL CHECK (rail IN (
    'INTERNAL', 'CASH_TELLER', 'UPI', 'NEFT', 'IMPS', 'CARD_POS', 'ACH_SALARY', 'BANK_FEE', 'BANK_INTEREST'
  )),
  amount_paise               BIGINT NOT NULL CHECK (amount_paise > 0),
  currency                   CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status                     TEXT NOT NULL CHECK (status IN ('PENDING', 'BOOKED', 'FAILED', 'REVERSED')),
  narration                  TEXT NOT NULL CHECK (char_length(trim(narration)) BETWEEN 1 AND 300),
  failure_reason             TEXT,
  value_date                 DATE NOT NULL DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date),
  booked_at                  TIMESTAMPTZ,
  running_balance_after_paise BIGINT,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_bank_txn_booked_fields CHECK (
    (status IN ('PENDING', 'FAILED') AND journal_entry_id IS NULL AND booked_at IS NULL AND running_balance_after_paise IS NULL)
    OR (status IN ('BOOKED', 'REVERSED') AND journal_entry_id IS NOT NULL AND booked_at IS NOT NULL AND running_balance_after_paise IS NOT NULL)
  ),
  CONSTRAINT chk_bank_txn_reversal_link CHECK (
    (operation_type = 'REVERSAL' AND reversed_transaction_id IS NOT NULL AND reversed_transaction_id <> id)
    OR (operation_type <> 'REVERSAL' AND reversed_transaction_id IS NULL)
  )
);

CREATE UNIQUE INDEX uq_bank_txn_single_reversal
  ON public.bank_transactions(reversed_transaction_id)
  WHERE reversed_transaction_id IS NOT NULL;

CREATE INDEX idx_bank_txns_account_seq
  ON public.bank_transactions(account_id, sequence_no ASC);

CREATE INDEX idx_bank_txns_account_value_date
  ON public.bank_transactions(account_id, value_date ASC, sequence_no ASC);

CREATE OR REPLACE FUNCTION public.fn_banksim_guard_txn_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bank_transactions rows cannot be deleted' USING ERRCODE = '0A000';
  END IF;

  -- Core immutable attributes cannot change after insert
  IF NEW.id <> OLD.id
     OR NEW.external_transaction_id <> OLD.external_transaction_id
     OR NEW.account_id <> OLD.account_id
     OR NEW.related_account_id IS DISTINCT FROM OLD.related_account_id
     OR NEW.counterparty_id IS DISTINCT FROM OLD.counterparty_id
     OR NEW.reversed_transaction_id IS DISTINCT FROM OLD.reversed_transaction_id
     OR NEW.operation_type <> OLD.operation_type
     OR NEW.direction <> OLD.direction
     OR NEW.rail <> OLD.rail
     OR NEW.amount_paise <> OLD.amount_paise
     OR NEW.currency <> OLD.currency
     OR NEW.narration <> OLD.narration
     OR NEW.value_date <> OLD.value_date
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Immutable financial fields on bank_transactions cannot be modified'
      USING ERRCODE = '22000';
  END IF;

  IF NEW.status <> OLD.status THEN
    IF NOT (
      (OLD.status = 'PENDING' AND NEW.status IN ('BOOKED', 'FAILED'))
      OR (OLD.status = 'BOOKED' AND NEW.status = 'REVERSED')
    ) THEN
      RAISE EXCEPTION 'Invalid bank_transactions status transition from % to %', OLD.status, NEW.status
        USING ERRCODE = '22000';
    END IF;
  END IF;

  IF OLD.status IN ('BOOKED', 'REVERSED') THEN
    IF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
       OR NEW.booked_at IS DISTINCT FROM OLD.booked_at
       OR NEW.running_balance_after_paise IS DISTINCT FROM OLD.running_balance_after_paise THEN
      RAISE EXCEPTION 'Booked financial snapshot on bank_transactions cannot be modified'
        USING ERRCODE = '22000';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_bank_transactions_lifecycle
  BEFORE UPDATE OR DELETE ON public.bank_transactions
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_guard_txn_lifecycle();

-- 6. Transaction state history (append-only lifecycle audit)
CREATE TABLE public.transaction_state_history (
  id              UUID PRIMARY KEY,
  transaction_id  UUID NOT NULL REFERENCES public.bank_transactions(id) ON DELETE RESTRICT,
  from_status     TEXT CHECK (from_status IS NULL OR from_status IN ('PENDING', 'BOOKED', 'FAILED', 'REVERSED')),
  to_status       TEXT NOT NULL CHECK (to_status IN ('PENDING', 'BOOKED', 'FAILED', 'REVERSED')),
  reason          TEXT,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_txn_state_history_txn ON public.transaction_state_history(transaction_id, occurred_at ASC);

CREATE TRIGGER trg_txn_state_history_append_only
  BEFORE UPDATE OR DELETE ON public.transaction_state_history
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_reject_mutation();

-- 7. Transaction references (immutable synthetic UTR / RRN / internal refs)
CREATE TABLE public.transaction_references (
  id               UUID PRIMARY KEY,
  transaction_id   UUID NOT NULL REFERENCES public.bank_transactions(id) ON DELETE RESTRICT,
  reference_type   TEXT NOT NULL CHECK (reference_type IN (
    'UTR', 'UPI_RRN', 'NEFT_UTR', 'IMPS_RRN', 'INTERNAL_REF', 'FEE_REF', 'REVERSAL_REF'
  )),
  reference_value  TEXT NOT NULL UNIQUE CHECK (char_length(trim(reference_value)) BETWEEN 6 AND 64),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_txn_references_txn ON public.transaction_references(transaction_id);

CREATE TRIGGER trg_txn_references_append_only
  BEFORE UPDATE OR DELETE ON public.transaction_references
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_reject_mutation();

-- 8. Pending authorization holds
CREATE TABLE public.pending_holds (
  id              UUID PRIMARY KEY,
  transaction_id  UUID NOT NULL UNIQUE REFERENCES public.bank_transactions(id) ON DELETE RESTRICT,
  account_id      UUID NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  amount_paise    BIGINT NOT NULL CHECK (amount_paise > 0),
  status          TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CAPTURED', 'RELEASED')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at     TIMESTAMPTZ
);

CREATE INDEX idx_pending_holds_account_active ON public.pending_holds(account_id, status)
  WHERE status = 'ACTIVE';

-- 9. Scheduled financial instructions (mandates / recurring templates)
CREATE TABLE public.scheduled_instructions (
  id                      UUID PRIMARY KEY,
  customer_id             UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  source_account_id       UUID NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  destination_account_id  UUID REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  counterparty_id         UUID REFERENCES public.counterparties(id) ON DELETE RESTRICT,
  instruction_type        TEXT NOT NULL CHECK (instruction_type IN (
    'STANDING_ORDER', 'SIP_MANDATE', 'UTILITY_AUTOPAY', 'SALARY_DISBURSEMENT'
  )),
  amount_paise            BIGINT NOT NULL CHECK (amount_paise > 0),
  currency                CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  cadence                 TEXT NOT NULL CHECK (cadence IN ('DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY')),
  next_execution_date     DATE NOT NULL,
  last_executed_at        TIMESTAMPTZ,
  status                  TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED')),
  narration_template      TEXT NOT NULL CHECK (char_length(trim(narration_template)) BETWEEN 1 AND 200),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_scheduled_instructions_next_exec
  ON public.scheduled_instructions(status, next_execution_date ASC);

CREATE TRIGGER trg_scheduled_instructions_updated_at
  BEFORE UPDATE ON public.scheduled_instructions
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();

-- 10. Balance snapshots
CREATE TABLE public.balance_snapshots (
  id                          UUID PRIMARY KEY,
  account_id                  UUID NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  snapshot_date               DATE NOT NULL,
  snapshot_type               TEXT NOT NULL CHECK (snapshot_type IN (
    'EOD', 'STATEMENT_OPENING', 'STATEMENT_CLOSING', 'CHECKPOINT'
  )),
  ledger_balance_paise        BIGINT NOT NULL,
  available_balance_paise     BIGINT NOT NULL,
  pending_hold_paise          BIGINT NOT NULL CHECK (pending_hold_paise >= 0),
  posting_sequence_watermark  BIGINT NOT NULL DEFAULT 0 CHECK (posting_sequence_watermark >= 0),
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_balance_snapshots_account_date_type UNIQUE (account_id, snapshot_date, snapshot_type)
);

-- 11. Idempotency records (transactional unique lock per operation scope + key)
CREATE TABLE public.idempotency_records (
  scope            TEXT NOT NULL CHECK (char_length(trim(scope)) BETWEEN 1 AND 64),
  idempotency_key  TEXT NOT NULL CHECK (char_length(trim(idempotency_key)) BETWEEN 1 AND 128),
  request_hash     CHAR(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  status           TEXT NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETED')),
  response_status  INTEGER NOT NULL,
  response_body    JSONB NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (scope, idempotency_key)
);

CREATE TRIGGER trg_idempotency_records_updated_at
  BEFORE UPDATE ON public.idempotency_records
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();
