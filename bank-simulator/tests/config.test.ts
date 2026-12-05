import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigValidationError, loadConfig } from '../src/config/index.js';

describe('BankSim Configuration Validation', () => {
  test('defaults to port 3003, Asia/Kolkata timezone, and INR currency without reading SUPABASE_* env', () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      SUPABASE_URL: 'https://example-prod.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'should-never-be-read',
    });

    assert.equal(config.port, 3003);
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.timezone, 'Asia/Kolkata');
    assert.equal(config.currency, 'INR');
    assert.equal(config.databaseUrl, undefined);
  });

  test('rejects invalid PORT values', () => {
    assert.throws(
      () => loadConfig({ NODE_ENV: 'test', PORT: '0' }),
      ConfigValidationError,
    );
    assert.throws(
      () => loadConfig({ NODE_ENV: 'test', PORT: '70000' }),
      ConfigValidationError,
    );
    assert.throws(
      () => loadConfig({ NODE_ENV: 'test', PORT: 'abc' }),
      ConfigValidationError,
    );
  });

  test('rejects SpendSense Supabase hosts in BANKSIM_DATABASE_URL', () => {
    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: 'development',
          BANKSIM_DATABASE_URL: 'postgresql://postgres:pw@db.fbmmkqdwkayrrsodueqd.supabase.co:5432/postgres',
        }),
      ConfigValidationError,
    );
  });

  test('requires isolated DB and 32+ char secrets in production', () => {
    assert.throws(
      () => loadConfig({ NODE_ENV: 'production' }),
      /BANKSIM_DATABASE_URL is required/,
    );

    const prodConfig = loadConfig({
      NODE_ENV: 'production',
      PORT: '3013',
      BANKSIM_DATABASE_URL: 'postgresql://banksim:secret@127.0.0.1:5433/banksim',
      BANKSIM_JWT_SECRET: 'b'.repeat(32),
      BANKSIM_WEBHOOK_SIGNING_SECRET: 'w'.repeat(32),
    });

    assert.equal(prodConfig.port, 3013);
    assert.equal(prodConfig.env, 'production');
  });

  test('enforces Asia/Kolkata timezone and INR currency invariants', () => {
    assert.throws(
      () => loadConfig({ NODE_ENV: 'test', BANKSIM_DEFAULT_TIMEZONE: 'UTC' }),
      ConfigValidationError,
    );
    assert.throws(
      () => loadConfig({ NODE_ENV: 'test', BANKSIM_DEFAULT_CURRENCY: 'USD' }),
      ConfigValidationError,
    );
  });
});
