import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { type BankSimConfig, loadConfig } from './config/index.js';
import {
  checkDatabaseReadiness,
  createDatabasePool,
  type ReadinessChecker,
} from './database/pool.js';
import { accountRoutes } from './modules/accounts/account.routes.js';
import { BankAccountService } from './modules/accounts/account.service.js';
import { consentRoutes } from './modules/consent/consent.routes.js';
import { BankConsentService } from './modules/consent/consent.service.js';
import { customerRoutes } from './modules/customers/customer.routes.js';
import { BankCustomerService } from './modules/customers/customer.service.js';
import { externalBankingApiRoutes } from './modules/external/external-api.routes.js';
import { BANK_SIMULATOR_MODULES } from './modules/index.js';
import { buildBankSimOpenApiSpec } from './modules/openapi/banksim-v1.openapi.js';
import { simulationRoutes } from './modules/simulation/simulation.routes.js';
import { BankSimulationService } from './modules/simulation/simulation.service.js';
import { statementRoutes } from './modules/statements/statement.routes.js';
import { BankStatementService } from './modules/statements/statement.service.js';
import { BankLedgerService } from './modules/transactions/ledger.service.js';
import { transactionRoutes } from './modules/transactions/transaction.routes.js';
import { BankWebhookService } from './modules/webhooks/webhook.service.js';
import { webhookRoutes } from './modules/webhooks/webhook.routes.js';
import { WebhookDeliveryWorker, type WebhookWorkerOptions } from './modules/webhooks/webhook.worker.js';
import { SlidingWindowRateLimiter } from './shared/rate-limiter.js';

export interface BuildAppOptions {
  config?: BankSimConfig;
  pool?: Pool | null;
  readinessChecker?: ReadinessChecker;
  startWebhookWorker?: boolean;
  webhookWorkerOptions?: WebhookWorkerOptions;
}

/**
 * Fastify application factory for the isolated BankSim service.
 * Enforces request size bounds, sanitized logging, sandbox headers, rate limiting on /v1/*,
 * consent-scoped external APIs (/v1/*), and internal simulator controls (/api/banksim/v1/*).
 */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  const pool =
    options.pool !== undefined
      ? options.pool
      : config.databaseUrl
        ? createDatabasePool(config.databaseUrl)
        : null;

  const readinessChecker: ReadinessChecker =
    options.readinessChecker ?? (() => checkDatabaseReadiness(pool));

  const app = Fastify({
    bodyLimit: 65_536, // 64 KiB strict JSON payload ceiling
    genReqId: () => uuidv7(),
    logger:
      config.env === 'test'
        ? false
        : {
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers["x-banksim-client-secret"]',
                'req.headers["x-banksim-simulator-token"]',
                '*.client_secret',
                '*.refresh_token',
                '*.access_token',
                '*.code_verifier',
                '*.signing_secret',
              ],
              censor: '[REDACTED]',
            },
          },
  });

  await app.register(cors, {
    origin: config.corsOrigin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  });

  // Always identify every response as synthetic sandbox banking data with a request correlation ID.
  app.addHook('onSend', async (request, reply, payload) => {
    void reply.header('X-Request-Id', request.id);
    void reply.header('X-BankSim-Environment', 'sandbox');
    void reply.header('X-BankSim-Simulated-Data', 'true');
    return payload;
  });

  const startedAtMs = Date.now();
  const openApiSpec = buildBankSimOpenApiSpec();
  const externalRateLimiter = new SlidingWindowRateLimiter(
    config.rateLimitMaxRequests,
    config.rateLimitWindowMs,
  );

  app.get('/', async (request, reply) => {
    return reply.status(200).send({
      success: true,
      simulated: true,
      service: 'bank-simulator',
      version: '0.4.0',
      port: config.port,
      timezone: config.timezone,
      currency: config.currency,
      request_id: request.id,
      modules: BANK_SIMULATOR_MODULES.map((mod) => ({
        name: mod.name,
        status: mod.status,
      })),
      endpoints: [
        '/health',
        '/ready',
        '/v1/openapi.json',
        '/v1/consents',
        '/v1/oauth/token',
        '/v1/accounts',
        '/v1/webhooks/subscriptions',
        '/api/banksim/v1/simulator/catalog',
      ],
    });
  });

  app.get('/health', async (request, reply) => {
    return reply.status(200).send({
      status: 'ok',
      simulated: true,
      service: 'bank-simulator',
      version: '0.4.0',
      port: config.port,
      timezone: config.timezone,
      currency: config.currency,
      request_id: request.id,
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/ready', async (request, reply) => {
    const dbCheck = await readinessChecker();
    const ready = dbCheck.status === 'ok';
    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      ready,
      simulated: true,
      service: 'bank-simulator',
      version: '0.4.0',
      request_id: request.id,
      checks: {
        database: dbCheck,
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/v1/openapi.json', async (_request, reply) => {
    return reply.status(200).send(openApiSpec);
  });

  if (pool) {
    const customerService = new BankCustomerService(pool);
    const accountService = new BankAccountService(pool);
    const ledgerService = new BankLedgerService(pool);
    const statementService = new BankStatementService(pool);
    const consentService = new BankConsentService(pool, config);
    const webhookService = new BankWebhookService(pool, config);
    const webhookWorker = new WebhookDeliveryWorker(
      pool,
      config,
      webhookService,
      options.webhookWorkerOptions,
    );
    const simulationService = new BankSimulationService(
      pool,
      customerService,
      accountService,
      ledgerService,
      () => webhookWorker.nudge(),
    );

    // Rate-limited external /v1 API scope (consent, OAuth2/PKCE, accounts, balances, cursor txns, statements)
    await app.register(async (externalScope) => {
      externalScope.addHook('onRequest', async (request, reply) => {
        const clientHeader = request.headers['x-banksim-client-id'];
        const authPrefix = request.headers.authorization?.slice(0, 24) ?? '';
        const bucketKey = `${typeof clientHeader === 'string' ? clientHeader : request.ip}:${authPrefix}`;
        const rate = externalRateLimiter.consume(bucketKey);

        void reply.header('X-RateLimit-Limit', String(rate.limit));
        void reply.header('X-RateLimit-Remaining', String(rate.remaining));
        void reply.header('X-RateLimit-Reset', String(rate.resetEpochSeconds));

        if (!rate.allowed) {
          void reply.header('Retry-After', String(rate.retryAfterSeconds));
          return reply.status(429).send({
            simulated: true,
            service: 'bank-simulator',
            request_id: request.id,
            error: 'RATE_LIMIT_EXCEEDED',
            message: `Rate limit exceeded. Retry after ${rate.retryAfterSeconds} seconds.`,
          });
        }
      });

      await externalScope.register(consentRoutes, { service: consentService });
      await externalScope.register(externalBankingApiRoutes, {
        pool,
        consentService,
        accountService,
        statementService,
      });
      await externalScope.register(webhookRoutes, {
        consentService,
        webhookService,
        worker: webhookWorker,
      });
    });

    // Internal ledger & guarded simulator routes
    await app.register(customerRoutes, { service: customerService });
    await app.register(accountRoutes, { service: accountService });
    await app.register(transactionRoutes, { service: ledgerService });
    await app.register(statementRoutes, { service: statementService });
    await app.register(simulationRoutes, {
      config,
      service: simulationService,
      consentService,
    });

    const shouldStartWorker = options.startWebhookWorker ?? config.webhookWorkerEnabled;
    if (shouldStartWorker) {
      webhookWorker.start();
    }

    app.addHook('onClose', async () => {
      await webhookWorker.stop();
      await pool.end();
    });
  } else {
    // Fail closed cleanly (503) when database is unconfigured
    app.all('/v1/*', async (request, reply) => {
      return reply.status(503).send({
        simulated: true,
        request_id: request.id,
        error: 'DATABASE_NOT_CONFIGURED',
        message: 'BankSim PostgreSQL database is not configured; cannot serve external banking endpoints.',
      });
    });

    app.all('/api/banksim/v1/*', async (request, reply) => {
      return reply.status(503).send({
        simulated: true,
        request_id: request.id,
        error: 'DATABASE_NOT_CONFIGURED',
        message: 'BankSim PostgreSQL database is not configured; cannot serve banking endpoints.',
      });
    });
  }

  return app;
}
