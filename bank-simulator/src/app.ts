import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { type BankSimConfig, loadConfig } from './config/index.js';
import {
  checkDatabaseReadiness,
  createDatabasePool,
  type ReadinessChecker,
} from './database/pool.js';
import { BANK_SIMULATOR_MODULES } from './modules/index.js';

export interface BuildAppOptions {
  config?: BankSimConfig;
  pool?: Pool | null;
  readinessChecker?: ReadinessChecker;
}

/**
 * Fastify application factory for the isolated BankSim service.
 * Separates live health (/health) from dependency-verified readiness (/ready).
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
      version: '0.1.0',
      port: config.port,
      timezone: config.timezone,
      currency: config.currency,
      modules: BANK_SIMULATOR_MODULES.map((mod) => ({
        name: mod.name,
        status: mod.status,
      })),
      endpoints: ['/health', '/ready'],
    });
  });

  app.get('/health', async (_request, reply) => {
    return reply.status(200).send({
      status: 'ok',
      service: 'bank-simulator',
      version: '0.1.0',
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
      version: '0.1.0',
      checks: {
        database: dbCheck,
      },
      timestamp: new Date().toISOString(),
    });
  });

  if (pool) {
    app.addHook('onClose', async () => {
      await pool.end();
    });
  }

  return app;
}
