export interface BankSimConfig {
  env: 'development' | 'production' | 'test';
  port: number;
  host: string;
  corsOrigin: string | string[];
  databaseUrl?: string;
  jwtSecret?: string;
  webhookSigningSecret?: string;
  simulatorAdminToken?: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  rateLimitMaxRequests: number;
  rateLimitWindowMs: number;
  webhookAllowlist: string[];
  webhookWorkerEnabled: boolean;
  webhookWorkerPollMs: number;
  webhookWorkerConcurrency: number;
  webhookRequestTimeoutMs: number;
  webhookLeaseDurationMs: number;
  webhookMaxAttempts: number;
  webhookBaseBackoffMs: number;
  timezone: 'Asia/Kolkata';
  currency: 'INR';
}

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigValidationError';
  }
}

const VALID_ENVS = new Set<BankSimConfig['env']>(['development', 'production', 'test']);
const SPENDSENSE_PROD_DB_PATTERNS = [/supabase\.co/i, /supabase\.com/i];

function parsePort(rawPort: string | undefined): number {
  if (rawPort === undefined || rawPort.trim() === '') {
    return 3003;
  }
  if (!/^\d+$/.test(rawPort.trim())) {
    throw new ConfigValidationError(`Invalid PORT value "${rawPort}". Must be an integer between 1 and 65535.`);
  }
  const parsed = Number.parseInt(rawPort.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new ConfigValidationError(`Invalid PORT value "${rawPort}". Must be between 1 and 65535.`);
  }
  return parsed;
}

function validateDatabaseUrl(rawUrl: string | undefined, env: BankSimConfig['env']): string | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    if (env === 'production') {
      throw new ConfigValidationError('BANKSIM_DATABASE_URL is required when NODE_ENV=production.');
    }
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConfigValidationError('BANKSIM_DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new ConfigValidationError('BANKSIM_DATABASE_URL must use postgres:// or postgresql:// scheme.');
  }

  if (SPENDSENSE_PROD_DB_PATTERNS.some((pattern) => pattern.test(parsed.hostname))) {
    throw new ConfigValidationError(
      'BANKSIM_DATABASE_URL must target an isolated BankSim PostgreSQL database, not a SpendSense Supabase host.',
    );
  }

  return trimmed;
}

function parsePositiveInt(
  rawValue: string | undefined,
  defaultValue: number,
  fieldName: string,
  minValue: number = 1,
): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    return defaultValue;
  }
  if (!/^\d+$/.test(rawValue.trim())) {
    throw new ConfigValidationError(`Invalid ${fieldName} "${rawValue}". Must be a positive integer.`);
  }
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < minValue) {
    throw new ConfigValidationError(`Invalid ${fieldName} "${rawValue}". Must be >= ${minValue}.`);
  }
  return parsed;
}

function parseCorsOrigin(rawCors: string | undefined): string | string[] {
  const value = (rawCors || 'http://localhost:3000,http://localhost:3001').trim();
  if (!value.includes(',')) {
    return value;
  }
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function parseWebhookAllowlist(
  rawAllowlist: string | undefined,
  env: BankSimConfig['env'],
): string[] {
  if (rawAllowlist === undefined || rawAllowlist.trim() === '') {
    return env === 'production' ? [] : ['http://127.0.0.1', 'http://localhost'];
  }
  return rawAllowlist
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseBooleanFlag(
  rawValue: string | undefined,
  defaultValue: boolean,
  fieldName: string,
): boolean {
  if (rawValue === undefined || rawValue.trim() === '') {
    return defaultValue;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  throw new ConfigValidationError(`Invalid ${fieldName} "${rawValue}". Expected true/false or 1/0.`);
}

/**
 * Loads and strictly validates isolated BankSim runtime configuration.
 * Reads exclusively BANKSIM_* variables (never SpendSense SUPABASE_* credentials).
 */
export function loadConfig(sourceEnv: NodeJS.ProcessEnv = process.env): BankSimConfig {
  const rawEnv = (sourceEnv.NODE_ENV || 'development').trim() as BankSimConfig['env'];
  if (!VALID_ENVS.has(rawEnv)) {
    throw new ConfigValidationError(`Invalid NODE_ENV "${rawEnv}". Expected development, production, or test.`);
  }

  const port = parsePort(sourceEnv.PORT);
  const host = (sourceEnv.HOST || '0.0.0.0').trim() || '0.0.0.0';
  const corsOrigin = parseCorsOrigin(sourceEnv.BANKSIM_CORS_ORIGIN);
  const databaseUrl = validateDatabaseUrl(sourceEnv.BANKSIM_DATABASE_URL, rawEnv);

  const jwtSecret = sourceEnv.BANKSIM_JWT_SECRET?.trim() || undefined;
  if (rawEnv === 'production' && (!jwtSecret || jwtSecret.length < 32)) {
    throw new ConfigValidationError('BANKSIM_JWT_SECRET must be at least 32 characters in production.');
  }

  const webhookSigningSecret = sourceEnv.BANKSIM_WEBHOOK_SIGNING_SECRET?.trim() || undefined;
  if (rawEnv === 'production' && (!webhookSigningSecret || webhookSigningSecret.length < 32)) {
    throw new ConfigValidationError('BANKSIM_WEBHOOK_SIGNING_SECRET must be at least 32 characters in production.');
  }

  const simulatorAdminToken = sourceEnv.BANKSIM_SIMULATOR_ADMIN_TOKEN?.trim() || undefined;
  const accessTokenTtlSeconds = parsePositiveInt(
    sourceEnv.BANKSIM_ACCESS_TOKEN_TTL_SECONDS,
    900,
    'BANKSIM_ACCESS_TOKEN_TTL_SECONDS',
    30,
  );
  const refreshTokenTtlSeconds = parsePositiveInt(
    sourceEnv.BANKSIM_REFRESH_TOKEN_TTL_SECONDS,
    604_800,
    'BANKSIM_REFRESH_TOKEN_TTL_SECONDS',
    60,
  );
  const rateLimitMaxRequests = parsePositiveInt(
    sourceEnv.BANKSIM_RATE_LIMIT_MAX,
    120,
    'BANKSIM_RATE_LIMIT_MAX',
    1,
  );
  const rateLimitWindowMs = parsePositiveInt(
    sourceEnv.BANKSIM_RATE_LIMIT_WINDOW_MS,
    60_000,
    'BANKSIM_RATE_LIMIT_WINDOW_MS',
    1000,
  );
  const webhookAllowlist = parseWebhookAllowlist(sourceEnv.BANKSIM_WEBHOOK_ALLOWLIST, rawEnv);
  const webhookWorkerEnabled = parseBooleanFlag(
    sourceEnv.BANKSIM_WEBHOOK_WORKER_ENABLED,
    rawEnv !== 'test',
    'BANKSIM_WEBHOOK_WORKER_ENABLED',
  );
  const webhookWorkerPollMs = parsePositiveInt(
    sourceEnv.BANKSIM_WEBHOOK_POLL_MS,
    500,
    'BANKSIM_WEBHOOK_POLL_MS',
    50,
  );
  const webhookWorkerConcurrency = parsePositiveInt(
    sourceEnv.BANKSIM_WEBHOOK_CONCURRENCY,
    4,
    'BANKSIM_WEBHOOK_CONCURRENCY',
    1,
  );
  const webhookRequestTimeoutMs = parsePositiveInt(
    sourceEnv.BANKSIM_WEBHOOK_TIMEOUT_MS,
    5000,
    'BANKSIM_WEBHOOK_TIMEOUT_MS',
    100,
  );
  const webhookLeaseDurationMs = parsePositiveInt(
    sourceEnv.BANKSIM_WEBHOOK_LEASE_MS,
    15_000,
    'BANKSIM_WEBHOOK_LEASE_MS',
    200,
  );
  const webhookMaxAttempts = parsePositiveInt(
    sourceEnv.BANKSIM_WEBHOOK_MAX_ATTEMPTS,
    5,
    'BANKSIM_WEBHOOK_MAX_ATTEMPTS',
    1,
  );
  const webhookBaseBackoffMs = parsePositiveInt(
    sourceEnv.BANKSIM_WEBHOOK_BACKOFF_MS,
    1000,
    'BANKSIM_WEBHOOK_BACKOFF_MS',
    10,
  );

  const rawTimezone = (sourceEnv.BANKSIM_DEFAULT_TIMEZONE || 'Asia/Kolkata').trim();
  if (rawTimezone !== 'Asia/Kolkata') {
    throw new ConfigValidationError(`Unsupported BANKSIM_DEFAULT_TIMEZONE "${rawTimezone}". Only Asia/Kolkata is allowed.`);
  }

  const rawCurrency = (sourceEnv.BANKSIM_DEFAULT_CURRENCY || 'INR').trim();
  if (rawCurrency !== 'INR') {
    throw new ConfigValidationError(`Unsupported BANKSIM_DEFAULT_CURRENCY "${rawCurrency}". Only INR is allowed.`);
  }

  return {
    env: rawEnv,
    port,
    host,
    corsOrigin,
    databaseUrl,
    jwtSecret,
    webhookSigningSecret,
    simulatorAdminToken,
    accessTokenTtlSeconds,
    refreshTokenTtlSeconds,
    rateLimitMaxRequests,
    rateLimitWindowMs,
    webhookAllowlist,
    webhookWorkerEnabled,
    webhookWorkerPollMs,
    webhookWorkerConcurrency,
    webhookRequestTimeoutMs,
    webhookLeaseDurationMs,
    webhookMaxAttempts,
    webhookBaseBackoffMs,
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  };
}
