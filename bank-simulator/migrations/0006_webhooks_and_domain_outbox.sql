-- Migration 0006: Versioned Financial Domain Events, Transactional Outbox,
-- Consent-Bound Webhook Subscriptions, Durable Delivery Queue, and Worker Leases.
-- Runs exclusively against the isolated BankSim PostgreSQL database.

-- 1. Webhook subscriptions owned by registered clients & bound to explicit account consents
CREATE TABLE public.webhook_subscriptions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id           TEXT NOT NULL REFERENCES public.registered_clients(client_id) ON DELETE RESTRICT,
  consent_id          UUID NOT NULL REFERENCES public.consents(id) ON DELETE RESTRICT,
  callback_url        TEXT NOT NULL CHECK (char_length(trim(callback_url)) BETWEEN 8 AND 1024),
  event_types         TEXT[] NOT NULL CHECK (
    cardinality(event_types) >= 1
    AND event_types <@ ARRAY[
      'transaction.booked',
      'transaction.updated',
      'transaction.failed',
      'transaction.reversed',
      'refund.booked',
      'balance.updated',
      'statement.available',
      'consent.expired',
      'consent.revoked'
    ]::text[]
  ),
  signing_secret_enc  TEXT NOT NULL,
  secret_hint         TEXT NOT NULL CHECK (char_length(secret_hint) BETWEEN 2 AND 16),
  description         TEXT,
  status              TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'REVOKED')),
  max_attempts        INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  revoked_at          TIMESTAMPTZ,
  revocation_reason   TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_webhook_subs_client_status
  ON public.webhook_subscriptions(client_id, status);

CREATE INDEX idx_webhook_subs_consent_status
  ON public.webhook_subscriptions(consent_id, status);

CREATE TRIGGER trg_webhook_subscriptions_updated_at
  BEFORE UPDATE ON public.webhook_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();

-- 2. Immutable append-only financial domain event outbox
CREATE TABLE public.webhook_domain_events (
  event_id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence        BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE NOT NULL,
  event_type      TEXT NOT NULL CHECK (event_type IN (
    'transaction.booked',
    'transaction.updated',
    'transaction.failed',
    'transaction.reversed',
    'refund.booked',
    'balance.updated',
    'statement.available',
    'consent.expired',
    'consent.revoked'
  )),
  schema_version  TEXT NOT NULL DEFAULT '1.0',
  account_id      UUID REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
  consent_id      UUID REFERENCES public.consents(id) ON DELETE RESTRICT,
  customer_id     UUID REFERENCES public.customers(id) ON DELETE RESTRICT,
  value_date      DATE,
  metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_webhook_domain_event_target CHECK (account_id IS NOT NULL OR consent_id IS NOT NULL)
);

CREATE INDEX idx_webhook_domain_events_acc_seq
  ON public.webhook_domain_events(account_id, sequence ASC);

CREATE INDEX idx_webhook_domain_events_consent_seq
  ON public.webhook_domain_events(consent_id, sequence ASC);

CREATE INDEX idx_webhook_domain_events_type_time
  ON public.webhook_domain_events(event_type, occurred_at DESC);

CREATE TRIGGER trg_webhook_domain_events_append_only
  BEFORE UPDATE OR DELETE ON public.webhook_domain_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_reject_mutation();

-- 3. Durable per-subscription delivery jobs with lease ownership, retry schedule & dead-letter
CREATE TABLE public.webhook_deliveries (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id            UUID NOT NULL REFERENCES public.webhook_domain_events(event_id) ON DELETE RESTRICT,
  subscription_id     UUID NOT NULL REFERENCES public.webhook_subscriptions(id) ON DELETE RESTRICT,
  status              TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'PROCESSING', 'RETRY_SCHEDULED', 'DELIVERED', 'DEAD_LETTER', 'CANCELLED')
  ),
  attempt_count       INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts        INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_owner         TEXT,
  claimed_at          TIMESTAMPTZ,
  lease_expires_at    TIMESTAMPTZ,
  last_attempt_at     TIMESTAMPTZ,
  last_http_status    INTEGER,
  last_error_code     TEXT,
  last_error_message  TEXT,
  delivered_at        TIMESTAMPTZ,
  dead_lettered_at    TIMESTAMPTZ,
  replay_count        INTEGER NOT NULL DEFAULT 0 CHECK (replay_count >= 0),
  last_replayed_at    TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_webhook_delivery_event_sub UNIQUE (event_id, subscription_id)
);

CREATE INDEX idx_webhook_deliveries_claimable
  ON public.webhook_deliveries(next_attempt_at ASC)
  WHERE status IN ('PENDING', 'RETRY_SCHEDULED');

CREATE INDEX idx_webhook_deliveries_expired_lease
  ON public.webhook_deliveries(lease_expires_at ASC)
  WHERE status = 'PROCESSING';

CREATE INDEX idx_webhook_deliveries_sub_status
  ON public.webhook_deliveries(subscription_id, status, created_at DESC);

CREATE TRIGGER trg_webhook_deliveries_updated_at
  BEFORE UPDATE ON public.webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_set_updated_at();

-- 4. Append-only per-attempt delivery log
CREATE TABLE public.webhook_delivery_attempts (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id              UUID NOT NULL REFERENCES public.webhook_deliveries(id) ON DELETE RESTRICT,
  attempt_number           INTEGER NOT NULL CHECK (attempt_number >= 1),
  worker_id                TEXT NOT NULL,
  outcome                  TEXT NOT NULL CHECK (outcome IN (
    'SUCCEEDED',
    'FAILED_HTTP',
    'TIMED_OUT',
    'NETWORK_ERROR',
    'BLOCKED_SSRF',
    'CANCELLED_CONSENT',
    'CANCELLED_SUBSCRIPTION'
  )),
  http_status              INTEGER,
  response_snippet         TEXT,
  error_code               TEXT,
  error_message            TEXT,
  duration_ms              INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  request_timestamp_epoch  BIGINT NOT NULL,
  attempted_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_webhook_attempts_delivery
  ON public.webhook_delivery_attempts(delivery_id, attempt_number DESC);

CREATE TRIGGER trg_webhook_attempts_append_only
  BEFORE UPDATE OR DELETE ON public.webhook_delivery_attempts
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_reject_mutation();

-- 5. Scope mapping & atomic outbox fan-out functions
CREATE OR REPLACE FUNCTION public.fn_banksim_required_scope_for_event(p_event_type TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_event_type IN (
    'transaction.booked',
    'transaction.updated',
    'transaction.failed',
    'transaction.reversed',
    'refund.booked'
  ) THEN
    RETURN 'transactions:read';
  ELSIF p_event_type = 'balance.updated' THEN
    RETURN 'balances:read';
  ELSIF p_event_type = 'statement.available' THEN
    RETURN 'statements:read';
  ELSE
    RETURN NULL;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_banksim_fanout_domain_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_req_scope TEXT;
BEGIN
  v_req_scope := public.fn_banksim_required_scope_for_event(NEW.event_type);

  IF v_req_scope IS NULL THEN
    -- Consent lifecycle event (consent.revoked / consent.expired) routed to bound subscription(s)
    INSERT INTO public.webhook_deliveries (event_id, subscription_id, status, max_attempts)
    SELECT NEW.event_id, s.id, 'PENDING', s.max_attempts
    FROM public.webhook_subscriptions s
    JOIN public.consents c ON c.id = s.consent_id
    WHERE s.status = 'ACTIVE'
      AND s.consent_id = NEW.consent_id
      AND c.client_id = s.client_id
      AND s.event_types @> ARRAY[NEW.event_type]::text[]
    ON CONFLICT (event_id, subscription_id) DO NOTHING;

    RETURN NEW;
  END IF;

  -- Account/financial event routed strictly to ACTIVE consents authorizing the client, account, scope & dates
  INSERT INTO public.webhook_deliveries (event_id, subscription_id, status, max_attempts)
  SELECT NEW.event_id, s.id, 'PENDING', s.max_attempts
  FROM public.webhook_subscriptions s
  JOIN public.consents c ON c.id = s.consent_id
  JOIN public.consent_accounts ca ON ca.consent_id = c.id AND ca.account_id = NEW.account_id
  WHERE s.status = 'ACTIVE'
    AND c.client_id = s.client_id
    AND c.status = 'ACTIVE'
    AND c.revoked_at IS NULL
    AND c.expires_at > now()
    AND c.scopes @> ARRAY[v_req_scope]::text[]
    AND s.event_types @> ARRAY[NEW.event_type]::text[]
    AND (
      NEW.value_date IS NULL
      OR (NEW.value_date >= c.data_from_date AND NEW.value_date <= c.data_to_date)
    )
  ON CONFLICT (event_id, subscription_id) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_webhook_domain_events_fanout
  AFTER INSERT ON public.webhook_domain_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_fanout_domain_event();

-- 6. Atomic emission triggers on ledger transactions, balances, and consent lifecycle
CREATE OR REPLACE FUNCTION public.fn_banksim_emit_txn_domain_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_customer_id UUID;
  v_is_system   BOOLEAN;
  v_meta        JSONB;
BEGIN
  SELECT customer_id, is_system_account
    INTO v_customer_id, v_is_system
  FROM public.bank_accounts
  WHERE id = NEW.account_id;

  IF COALESCE(v_is_system, TRUE) THEN
    RETURN NEW;
  END IF;

  v_meta := jsonb_build_object(
    'transaction_id', NEW.id,
    'external_transaction_id', NEW.external_transaction_id,
    'operation_type', NEW.operation_type,
    'direction', NEW.direction,
    'rail', NEW.rail,
    'status', NEW.status,
    'value_date', to_char(NEW.value_date, 'YYYY-MM-DD'),
    'currency', 'INR'
  );

  IF NEW.reversed_transaction_id IS NOT NULL THEN
    v_meta := v_meta || jsonb_build_object('reversed_transaction_id', NEW.reversed_transaction_id);
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'BOOKED' AND NEW.operation_type = 'REFUND' THEN
      INSERT INTO public.webhook_domain_events (
        event_type, account_id, customer_id, value_date, metadata
      ) VALUES ('refund.booked', NEW.account_id, v_customer_id, NEW.value_date, v_meta);
    ELSIF NEW.status = 'BOOKED' THEN
      INSERT INTO public.webhook_domain_events (
        event_type, account_id, customer_id, value_date, metadata
      ) VALUES ('transaction.booked', NEW.account_id, v_customer_id, NEW.value_date, v_meta);
    ELSIF NEW.status = 'PENDING' THEN
      INSERT INTO public.webhook_domain_events (
        event_type, account_id, customer_id, value_date, metadata
      ) VALUES (
        'transaction.updated',
        NEW.account_id,
        v_customer_id,
        NEW.value_date,
        v_meta || jsonb_build_object('transition', 'CREATED_PENDING')
      );
    ELSIF NEW.status = 'FAILED' THEN
      INSERT INTO public.webhook_domain_events (
        event_type, account_id, customer_id, value_date, metadata
      ) VALUES ('transaction.failed', NEW.account_id, v_customer_id, NEW.value_date, v_meta);
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    v_meta := v_meta || jsonb_build_object('previous_status', OLD.status);

    INSERT INTO public.webhook_domain_events (
      event_type, account_id, customer_id, value_date, metadata
    ) VALUES (
      'transaction.updated',
      NEW.account_id,
      v_customer_id,
      NEW.value_date,
      v_meta || jsonb_build_object('transition', OLD.status || '_TO_' || NEW.status)
    );

    IF NEW.status = 'BOOKED' AND NEW.operation_type = 'REFUND' THEN
      INSERT INTO public.webhook_domain_events (
        event_type, account_id, customer_id, value_date, metadata
      ) VALUES ('refund.booked', NEW.account_id, v_customer_id, NEW.value_date, v_meta);
    ELSIF NEW.status = 'BOOKED' THEN
      INSERT INTO public.webhook_domain_events (
        event_type, account_id, customer_id, value_date, metadata
      ) VALUES ('transaction.booked', NEW.account_id, v_customer_id, NEW.value_date, v_meta);
    ELSIF NEW.status = 'FAILED' THEN
      INSERT INTO public.webhook_domain_events (
        event_type, account_id, customer_id, value_date, metadata
      ) VALUES ('transaction.failed', NEW.account_id, v_customer_id, NEW.value_date, v_meta);
    ELSIF NEW.status = 'REVERSED' THEN
      INSERT INTO public.webhook_domain_events (
        event_type, account_id, customer_id, value_date, metadata
      ) VALUES ('transaction.reversed', NEW.account_id, v_customer_id, NEW.value_date, v_meta);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_bank_transactions_emit_webhook_events
  AFTER INSERT OR UPDATE OF status ON public.bank_transactions
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_emit_txn_domain_event();

CREATE OR REPLACE FUNCTION public.fn_banksim_emit_balance_domain_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_reason TEXT;
BEGIN
  IF NEW.is_system_account THEN
    RETURN NEW;
  END IF;

  IF NEW.ledger_balance_paise IS NOT DISTINCT FROM OLD.ledger_balance_paise
     AND NEW.available_balance_paise IS NOT DISTINCT FROM OLD.available_balance_paise
     AND NEW.pending_hold_paise IS NOT DISTINCT FROM OLD.pending_hold_paise THEN
    RETURN NEW;
  END IF;

  v_reason := CASE
    WHEN NEW.ledger_balance_paise IS DISTINCT FROM OLD.ledger_balance_paise THEN 'LEDGER_POSTING'
    ELSE 'HOLD_ADJUSTMENT'
  END;

  INSERT INTO public.webhook_domain_events (
    event_type, account_id, customer_id, metadata
  ) VALUES (
    'balance.updated',
    NEW.id,
    NEW.customer_id,
    jsonb_build_object(
      'currency', 'INR',
      'reason', v_reason
    )
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_bank_accounts_emit_balance_event
  AFTER UPDATE OF ledger_balance_paise, available_balance_paise, pending_hold_paise ON public.bank_accounts
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_emit_balance_domain_event();

CREATE OR REPLACE FUNCTION public.fn_banksim_emit_consent_domain_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_event_type TEXT;
  v_err_code   TEXT;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'REVOKED' THEN
    v_event_type := 'consent.revoked';
    v_err_code := 'CONSENT_REVOKED';
  ELSIF NEW.status = 'EXPIRED' THEN
    v_event_type := 'consent.expired';
    v_err_code := 'CONSENT_EXPIRED';
  ELSE
    RETURN NEW;
  END IF;

  -- Cancel pending/retry financial deliveries bound to this deactivated consent
  UPDATE public.webhook_deliveries d
  SET status = 'CANCELLED',
      last_error_code = v_err_code,
      last_error_message = 'Consent became inactive before financial webhook delivery.',
      lease_owner = NULL,
      lease_expires_at = NULL,
      updated_at = now()
  FROM public.webhook_subscriptions s,
       public.webhook_domain_events e
  WHERE d.subscription_id = s.id
    AND d.event_id = e.event_id
    AND s.consent_id = NEW.id
    AND d.status IN ('PENDING', 'RETRY_SCHEDULED')
    AND e.event_type NOT IN ('consent.revoked', 'consent.expired');

  INSERT INTO public.webhook_domain_events (
    event_type, consent_id, customer_id, metadata
  ) VALUES (
    v_event_type,
    NEW.id,
    NEW.customer_id,
    jsonb_build_object(
      'client_id', NEW.client_id,
      'status', NEW.status,
      'reason', COALESCE(NEW.revocation_reason, v_err_code)
    )
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_consents_emit_webhook_event
  AFTER UPDATE OF status ON public.consents
  FOR EACH ROW EXECUTE FUNCTION public.fn_banksim_emit_consent_domain_event();
