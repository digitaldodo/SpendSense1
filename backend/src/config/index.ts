/**
 * Backend environment configuration and validation.
 */
export interface BankSyncRuntimeConfig {
  enabled: boolean;
  bankSimProviderEnabled: boolean;
  allowedUserIds: string[];
  tokenEncryptionKey?: string;
  bankSimBaseUrl?: string;
  bankSimClientId?: string;
  bankSimClientSecret?: string;
  defaultBackfillDays: number;
  defaultPollIntervalSeconds: number;
  schedulerSecret?: string;
  databaseUrl?: string;
  webhookReceiverUrl?: string;
  webhookRateLimitMax: number;
  webhookRateLimitWindowMs: number;
}

export interface AppConfig {
  env: 'development' | 'production' | 'test';
  port: number;
  host: string;
  corsOrigin: string | string[];
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  supabaseJwtSecret?: string;
  jwtAudience: string;
  jwtIssuer?: string;
  bankSync?: BankSyncRuntimeConfig;
}

function parseBooleanFlag(raw: string | undefined, defaultValue: boolean): boolean {
  if (!raw || raw.trim() === '') return defaultValue;
  return raw.trim().toLowerCase() === 'true' || raw.trim() === '1';
}

function parsePositiveInt(raw: string | undefined, defaultValue: number, min: number, max: number): number {
  if (!raw || raw.trim() === '') return defaultValue;
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(n) || n < min || n > max) return defaultValue;
  return n;
}

export function loadConfig(): AppConfig {
  const env = (process.env.NODE_ENV as AppConfig['env']) || 'development';
  const rawPort = process.env.PORT || '3001';
  const port = parseInt(rawPort, 10);
  const host = process.env.HOST || '0.0.0.0';
  const rawCors = process.env.CORS_ORIGIN || 'http://localhost:3000,http://localhost:3002';
  const corsOrigin = rawCors.includes(',')
    ? rawCors.split(',').map((o) => o.trim())
    : rawCors;
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const supabaseJwtSecret = process.env.SUPABASE_JWT_SECRET;
  const jwtAudience = process.env.JWT_AUDIENCE || 'authenticated';
  const jwtIssuer =
    process.env.JWT_ISSUER ||
    (supabaseUrl ? `${supabaseUrl.replace(/\/$/, '')}/auth/v1` : undefined);

  const bankSyncEnabled = parseBooleanFlag(process.env.BANKSYNC_ENABLED, false);
  const bankSimProviderEnabled = parseBooleanFlag(process.env.BANKSYNC_BANKSIM_ENABLED, bankSyncEnabled);
  const rawDemoUsers = process.env.BANKSYNC_DEMO_USER_IDS?.trim() || '';
  const allowedUserIds = rawDemoUsers
    ? rawDemoUsers.split(',').map((u) => u.trim()).filter(Boolean)
    : [];

  return {
    env,
    port: isNaN(port) ? 3001 : port,
    host,
    corsOrigin,
    supabaseUrl,
    supabaseAnonKey,
    supabaseJwtSecret,
    jwtAudience,
    jwtIssuer,
    bankSync: {
      enabled: bankSyncEnabled,
      bankSimProviderEnabled,
      allowedUserIds,
      tokenEncryptionKey: process.env.BANKSYNC_TOKEN_ENCRYPTION_KEY?.trim() || undefined,
      bankSimBaseUrl: process.env.BANKSIM_BASE_URL?.trim() || undefined,
      bankSimClientId: process.env.BANKSIM_CLIENT_ID?.trim() || undefined,
      bankSimClientSecret: process.env.BANKSIM_CLIENT_SECRET?.trim() || undefined,
      defaultBackfillDays: parsePositiveInt(process.env.BANKSYNC_DEFAULT_BACKFILL_DAYS, 90, 1, 365),
      defaultPollIntervalSeconds: parsePositiveInt(process.env.BANKSYNC_POLL_INTERVAL_SECONDS, 900, 60, 86400),
      schedulerSecret: process.env.BANKSYNC_SCHEDULER_TOKEN?.trim() || undefined,
      databaseUrl: process.env.BANKSYNC_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim() || undefined,
      webhookReceiverUrl: process.env.BANKSYNC_WEBHOOK_RECEIVER_URL?.trim() || undefined,
      webhookRateLimitMax: parsePositiveInt(process.env.BANKSYNC_WEBHOOK_RATE_LIMIT_MAX, 120, 5, 10_000),
      webhookRateLimitWindowMs: parsePositiveInt(process.env.BANKSYNC_WEBHOOK_RATE_LIMIT_WINDOW_MS, 60_000, 1000, 3_600_000),
    },
  };
}
