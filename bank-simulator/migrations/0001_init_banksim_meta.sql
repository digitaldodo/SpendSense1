-- Migration 0001: BankSim isolated schema foundation and migration ledger.
-- Runs exclusively against the standalone BankSim PostgreSQL database.
-- NEVER run against SpendSense's production Supabase PostgreSQL instance.

CREATE TABLE IF NOT EXISTS public.banksim_schema_migrations (
  version     TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.banksim_schema_migrations IS
  'Append-only migration version ledger for isolated BankSim PostgreSQL database.';
