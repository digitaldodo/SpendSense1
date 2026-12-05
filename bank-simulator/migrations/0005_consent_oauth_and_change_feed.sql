-- Migration 0005: Consent-Scoped Authorization, OAuth2/PKCE Tokens,
-- and Monotonic Transaction Change Feed for External /v1 APIs.
-- Runs exclusively against the isolated BankSim PostgreSQL database.

-- 1. Registered external client applications (e.g. SpendSense read-only consumer)
CREATE TABLE public.registered_clients (
  id                     UUID PRIMARY KEY,
  client_id              TEXT NOT NULL UNIQUE CHECK (char_length(trim(client_id)) BETWEEN 3 AND 64),
  client_name            TEXT NOT NULL CHECK (char_length(trim(client_name)) BETWEEN 2 AND 120),
  client_secret_hash     TEXT NOT NULL,
  redirect_uris          JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_scopes         TEXT[] NOT NULL CHECK (
    cardinality(allowed_scopes) >= 1
    AND allowed_scopes <@ ARRAY['accounts:read', 'balances:read', 'transactions:read', 'statements:read']::text[]
  ),
  can_initiate_payments  BOOLEAN NOT NULL DEFAULT FALSE CHECK (can_initiate_payments = FALSE),
  status                 TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Consent artefacts granting read-only, account-scoped, time-bounded access
CREATE TABLE public.consents (
  id                     UUID PRIMARY KEY,
  customer_id            UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  client_id              TEXT NOT NULL REFERENCES public.registered_clients(client_id) ON DELETE RESTRICT,
  scopes                 TEXT[] NOT NULL CHECK (
    cardinality(scopes) >= 1
    AND scopes <@ ARRAY['accounts:read', 'balances:read', 'transactions:read', 'statements:read']::text[]
  ),
  data_from_date         DATE NOT NULL,
  data_to_date           DATE NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'PENDING_AUTHORIZATION' CHECK (
    status IN ('PENDING_AUTHORIZATION', 'ACTIVE', 'REVOKED', 'EXPIRED')
  ),
  redirect_uri           TEXT,
  oauth_state            TEXT,
  code_challenge         TEXT,
  code_challenge_method  TEXT CHECK (code_challenge_method IS NULL OR code_challenge_method = 'S256'),
  expires_at             TIMESTAMPTZ NOT NULL,
  authorized_at          TIMESTAMPTZ,
  revoked_at             TIMESTAMPTZ,
  revocation_reason      TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_consents_date_window CHECK (data_from_date <= data_to_date)
);

CREATE INDEX idx_consents_customer_status ON public.consents(customer_id, status, expires_at);

CREATE TRIGGER trg_consents_updated_at
  BEFORE UPDATE ON public.consents
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();

-- 3. Accounts explicitly authorized under a consent
CREATE TABLE public.consent_accounts (
  consent_id  UUID NOT NULL REFERENCES public.consents(id) ON DELETE CASCADE,
  account_id  UUID NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (consent_id, account_id)
);

CREATE INDEX idx_consent_accounts_account ON public.consent_accounts(account_id);

-- 4. Single-use short-lived PKCE authorization codes
CREATE TABLE public.consent_auth_codes (
  code_hash       CHAR(64) PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  consent_id      UUID NOT NULL REFERENCES public.consents(id) ON DELETE CASCADE,
  client_id       TEXT NOT NULL REFERENCES public.registered_clients(client_id) ON DELETE RESTRICT,
  redirect_uri    TEXT,
  code_challenge  TEXT NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  consumed_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Rotating refresh tokens (with family replay detection)
CREATE TABLE public.consent_refresh_tokens (
  id              UUID PRIMARY KEY,
  token_hash      CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  consent_id      UUID NOT NULL REFERENCES public.consents(id) ON DELETE CASCADE,
  client_id       TEXT NOT NULL REFERENCES public.registered_clients(client_id) ON DELETE RESTRICT,
  family_id       UUID NOT NULL,
  replaced_by_id  UUID REFERENCES public.consent_refresh_tokens(id) ON DELETE RESTRICT,
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_consent_refresh_family ON public.consent_refresh_tokens(family_id, consent_id);

-- 6. Monotonically ordered transaction change feed for durable cursor sync
CREATE TABLE public.transaction_change_feed (
  change_seq       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id   UUID NOT NULL REFERENCES public.bank_transactions(id) ON DELETE RESTRICT,
  account_id       UUID NOT NULL REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  event_type       TEXT NOT NULL CHECK (event_type IN (
    'CREATED_PENDING',
    'CREATED_BOOKED',
    'CREATED_FAILED',
    'SETTLED_BOOKED',
    'MARKED_FAILED',
    'MARKED_REVERSED',
    'REVERSAL_BOOKED'
  )),
  status_snapshot  TEXT NOT NULL CHECK (status_snapshot IN ('PENDING', 'BOOKED', 'FAILED', 'REVERSED')),
  value_date       DATE NOT NULL,
  occurred_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_txn_change_feed_acc_seq
  ON public.transaction_change_feed(account_id, change_seq ASC);

CREATE INDEX idx_txn_change_feed_acc_date_seq
  ON public.transaction_change_feed(account_id, value_date ASC, change_seq ASC);

CREATE TRIGGER trg_txn_change_feed_append_only
  BEFORE UPDATE OR DELETE ON public.transaction_change_feed
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_reject_mutation();

CREATE OR REPLACE FUNCTION public.fn_banksim_emit_txn_change_feed()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_event_type TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.operation_type = 'REVERSAL' AND NEW.status = 'BOOKED' THEN
      v_event_type := 'REVERSAL_BOOKED';
    ELSIF NEW.status = 'PENDING' THEN
      v_event_type := 'CREATED_PENDING';
    ELSIF NEW.status = 'BOOKED' THEN
      v_event_type := 'CREATED_BOOKED';
    ELSE
      v_event_type := 'CREATED_FAILED';
    END IF;

    INSERT INTO public.transaction_change_feed (
      transaction_id, account_id, event_type, status_snapshot, value_date
    ) VALUES (
      NEW.id, NEW.account_id, v_event_type, NEW.status, NEW.value_date
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'BOOKED' THEN
      v_event_type := 'SETTLED_BOOKED';
    ELSIF NEW.status = 'FAILED' THEN
      v_event_type := 'MARKED_FAILED';
    ELSIF NEW.status = 'REVERSED' THEN
      v_event_type := 'MARKED_REVERSED';
    ELSE
      RETURN NEW;
    END IF;

    INSERT INTO public.transaction_change_feed (
      transaction_id, account_id, event_type, status_snapshot, value_date
    ) VALUES (
      NEW.id, NEW.account_id, v_event_type, NEW.status, NEW.value_date
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_bank_transactions_emit_change_feed
  AFTER INSERT OR UPDATE OF status ON public.bank_transactions
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_emit_txn_change_feed();

-- Backfill any pre-existing transactions safely when upgrading from 0004
INSERT INTO public.transaction_change_feed (
  transaction_id, account_id, event_type, status_snapshot, value_date
)
SELECT
  t.id,
  t.account_id,
  CASE
    WHEN t.operation_type = 'REVERSAL' AND t.status = 'BOOKED' THEN 'REVERSAL_BOOKED'
    WHEN t.status = 'PENDING' THEN 'CREATED_PENDING'
    WHEN t.status = 'BOOKED' THEN 'CREATED_BOOKED'
    WHEN t.status = 'FAILED' THEN 'CREATED_FAILED'
    ELSE 'MARKED_REVERSED'
  END,
  t.status,
  t.value_date
FROM public.bank_transactions t
WHERE NOT EXISTS (
  SELECT 1 FROM public.transaction_change_feed cf WHERE cf.transaction_id = t.id
)
ORDER BY t.sequence_no ASC;
