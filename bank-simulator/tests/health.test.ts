import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { listMigrationFiles } from '../src/database/migrate.js';
import { checkDatabaseReadiness } from '../src/database/pool.js';

describe('BankSim Health, Readiness & Shutdown', () => {
  const testConfig = loadConfig({ NODE_ENV: 'test', PORT: '3003' });

  test('GET / returns service status and registered scaffold modules', async () => {
    const app = await buildApp({ config: testConfig, pool: null });

    const res = await app.inject({ method: 'GET', url: '/' });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.success, true);
    assert.equal(body.simulated, true);
    assert.equal(body.service, 'bank-simulator');
    assert.equal(body.port, 3003);
    assert.equal(body.currency, 'INR');
    assert.equal(body.timezone, 'Asia/Kolkata');
    assert.equal(body.modules.length, 7);
    assert.equal(res.headers['x-banksim-environment'], 'sandbox');
    assert.equal(res.headers['x-banksim-simulated-data'], 'true');
    assert.ok(res.headers['x-request-id']);

    await app.close();
  });

  test('GET /v1/openapi.json serves OpenAPI 3.1.0 specification', async () => {
    const app = await buildApp({ config: testConfig, pool: null });

    const res = await app.inject({ method: 'GET', url: '/v1/openapi.json' });
    assert.equal(res.statusCode, 200);
    const spec = JSON.parse(res.body);
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.paths['/v1/accounts']);
    assert.ok(spec.paths['/v1/consents']);

    await app.close();
  });

  test('GET /health returns 200 ok liveness payload without requiring database connection', async () => {
    const app = await buildApp({ config: testConfig, pool: null });

    const res = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'bank-simulator');
    assert.equal(body.port, 3003);
    assert.equal(typeof body.uptimeSeconds, 'number');

    await app.close();
  });

  test('GET /ready fails closed (503) when database is unconfigured (never fabricates ready)', async () => {
    const app = await buildApp({ config: testConfig, pool: null });

    const res = await app.inject({ method: 'GET', url: '/ready' });
    assert.equal(res.statusCode, 503);
    const body = JSON.parse(res.body);
    assert.equal(body.status, 'not_ready');
    assert.equal(body.ready, false);
    assert.equal(body.checks.database.status, 'unconfigured');

    await app.close();
  });

  test('GET /ready fails closed (503) when database check fails', async () => {
    const app = await buildApp({
      config: testConfig,
      pool: null,
      readinessChecker: async () => ({
        status: 'error',
        detail: 'connection refused',
      }),
    });

    const res = await app.inject({ method: 'GET', url: '/ready' });
    assert.equal(res.statusCode, 503);
    const body = JSON.parse(res.body);
    assert.equal(body.status, 'not_ready');
    assert.equal(body.ready, false);
    assert.equal(body.checks.database.status, 'error');

    await app.close();
  });

  test('GET /ready returns 200 ready when database SELECT 1 succeeds', async () => {
    const app = await buildApp({
      config: testConfig,
      pool: null,
      readinessChecker: async () => ({
        status: 'ok',
        latencyMs: 1.25,
      }),
    });

    const res = await app.inject({ method: 'GET', url: '/ready' });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.status, 'ready');
    assert.equal(body.ready, true);
    assert.equal(body.checks.database.status, 'ok');
    assert.equal(body.checks.database.latencyMs, 1.25);

    await app.close();
  });

  test('checkDatabaseReadiness redacts PostgreSQL credentials on query errors', async () => {
    const fakePool = {
      query: async () => {
        throw new Error('Failed connecting to postgres://admin:supersecret@127.0.0.1:5433/banksim');
      },
    } as never;

    const result = await checkDatabaseReadiness(fakePool);
    assert.equal(result.status, 'error');
    assert.ok(result.detail);
    assert.equal(result.detail.includes('supersecret'), false);
    assert.equal(result.detail.includes('[REDACTED_POSTGRES_URI]'), true);
  });

  test('migration list includes all sequential BankSim SQL migrations', () => {
    const files = listMigrationFiles();
    assert.deepEqual(files, [
      '0001_init_banksim_meta.sql',
      '0002_core_banking_schema.sql',
      '0003_seed_system_clearing_accounts.sql',
      '0004_simulation_clock_and_runs.sql',
      '0005_consent_oauth_and_change_feed.sql',
      '0006_webhooks_and_domain_outbox.sql',
    ]);
  });

  test('banking API endpoints fail closed with 503 when database is unconfigured', async () => {
    const app = await buildApp({ config: testConfig, pool: null });

    const res = await app.inject({
      method: 'POST',
      url: '/api/banksim/v1/customers',
      payload: {},
    });
    assert.equal(res.statusCode, 503);
    assert.equal(JSON.parse(res.body).error, 'DATABASE_NOT_CONFIGURED');

    const extRes = await app.inject({
      method: 'GET',
      url: '/v1/accounts',
    });
    assert.equal(extRes.statusCode, 503);
    assert.equal(JSON.parse(extRes.body).error, 'DATABASE_NOT_CONFIGURED');

    await app.close();
  });
});
