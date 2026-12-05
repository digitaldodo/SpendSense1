import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { type BankSimConfig, loadConfig } from './config/index.js';
import {
  checkDatabaseReadiness,
  createDatabasePool,
  type ReadinessChecker,
} from './database/pool.js';
import { accountRoutes } from './modules/accounts/account.routes.js';
import { BankAccountService } from './modules/accounts/account.service.js';
import { customerRoutes } from './modules/customers/customer.routes.js';
import { BankCustomerService } from './modules/customers/customer.service.js';
import { BANK_SIMULATOR_MODULES } from './modules/index.js';
import { BankSimulationService } from './modules/simulation/simulation.service.js';
import { simulationRoutes } from './modules/simulation/simulation.routes.js';
import { statementRoutes } from './modules/statements/statement.routes.js';
import { BankStatementService } from './modules/statements/statement.service.js';
import { BankLedgerService } from './modules/transactions/ledger.service.js';
import { transactionRoutes } from './modules/transactions/transaction.routes.js';

export interface BuildAppOptions {
  config?: BankSimConfig;
  pool?: Pool | null;
  readinessChecker?: ReadinessChecker;
}

/**
 * Fastify application factory for the isolated BankSim service.
 * Separates live health (/health) from dependency-verified readiness (/ready),
 * and registers database-backed banking routes when a PostgreSQL pool is available.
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
    logger: config.env !== 'test',
  });

  await app.register(cors, {
    origin: config.corsOrigin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  });

  const startedAtMs = Date.now();

  app.get('/', async (_request, reply) => {
    return reply.status(200).send({
      success: true,
      service: 'bank-simulator',
      version: '0.2.0',
      port: config.port,
      timezone: config.timezone,
      currency: config.currency,
      modules: BANK_SIMULATOR_MODULES.map((mod) => ({
        name: mod.name,
        status: mod.status,
      })),
      endpoints: [
        '/health',
        '/ready',
        '/api/banksim/v1/customers',
        '/api/banksim/v1/accounts',
        '/api/banksim/v1/transactions',
        '/api/banksim/v1/transfers/internal',
        '/api/banksim/v1/accounts/:accountId/statements',
        '/api/banksim/v1/simulator/catalog',
        '/api/banksim/v1/simulator/scenarios/run',
      ],
    });
  });

  app.get('/health', async (_request, reply) => {
    return reply.status(200).send({
      status: 'ok',
      service: 'bank-simulator',
      version: '0.2.0',
      port: config.port,
      timezone: config.timezone,
      currency: config.currency,
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/ready', async (_request, reply) => {
    const dbCheck = await readinessChecker();
    const ready = dbCheck.status === 'ok';
    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      ready,
      service: 'bank-simulator',
      version: '0.2.0',
      checks: {
        database: dbCheck,
      },
      timestamp: new Date().toISOString(),
    });
  });

  if (pool) {
    const customerService = new BankCustomerService(pool);
    const accountService = new BankAccountService(pool);
    const ledgerService = new BankLedgerService(pool);
    const statementService = new BankStatementService(pool);
    const simulationService = new BankSimulationService(
      pool,
      customerService,
      accountService,
      ledgerService,
    );

    await app.register(customerRoutes, { service: customerService });
    await app.register(accountRoutes, { service: accountService });
    await app.register(transactionRoutes, { service: ledgerService });
    await app.register(statementRoutes, { service: statementService });
    await app.register(simulationRoutes, { config, service: simulationService });

    app.addHook('onClose', async () => {
      await pool.end();
    });
  } else {
    // Fail closed cleanly (503) rather than 404 or mocked success if BANK_SIM DB is absent.
    app.all('/api/banksim/v1/*', async (_request, reply) => {
      return reply.status(503).send({
        error: 'DATABASE_NOT_CONFIGURED',
        message: 'BankSim PostgreSQL database is not configured; cannot serve banking endpoints.',
      });
    });
  }

  return app;
}
