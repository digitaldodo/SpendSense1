import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { BankSimConfig } from '../../config/index.js';
import { BankSimDomainError } from '../../shared/errors.js';
import type { BankConsentService } from '../consent/consent.service.js';
import type { ClockMode } from './clock.service.js';
import { BankSimulationService } from './simulation.service.js';

export interface SimulationRoutesOptions {
  config: BankSimConfig;
  service: BankSimulationService;
  consentService?: BankConsentService;
}

function constantTimeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Simulator control boundary:
 * - In production: requires explicit BANKSIM_SIMULATOR_ADMIN_TOKEN (`x-banksim-simulator-token`).
 *   If unset in production, simulator routes fail closed (403).
 * - In development/test: enforces BANKSIM_SIMULATOR_ADMIN_TOKEN if configured; open to local dev otherwise.
 */
function verifySimulatorControlAccess(
  config: BankSimConfig,
  request: FastifyRequest,
  reply: FastifyReply,
): boolean {
  const configuredToken = config.simulatorAdminToken;

  if (config.env === 'production' && !configuredToken) {
    void reply.status(403).send({
      error: 'SIMULATOR_DISABLED_IN_PRODUCTION',
      message: 'Simulator controls are disabled in production unless BANKSIM_SIMULATOR_ADMIN_TOKEN is configured.',
    });
    return false;
  }

  if (configuredToken) {
    const rawHeader = request.headers['x-banksim-simulator-token'];
    const provided = typeof rawHeader === 'string' ? rawHeader.trim() : '';
    if (!provided || !constantTimeMatch(provided, configuredToken)) {
      void reply.status(401).send({
        error: 'SIMULATOR_UNAUTHORIZED',
        message: 'Valid x-banksim-simulator-token header is required for simulator controls.',
      });
      return false;
    }
  }

  return true;
}

export const simulationRoutes: FastifyPluginAsync<SimulationRoutesOptions> = async (
  app: FastifyInstance,
  { config, service, consentService },
) => {
  app.addHook('preHandler', async (request, reply) => {
    if (!verifySimulatorControlAccess(config, request, reply)) {
      return reply;
    }
  });

  app.post('/api/banksim/v1/simulator/clients', async (request, reply) => {
    try {
      if (!consentService) {
        return reply.status(503).send({ error: 'SERVICE_UNAVAILABLE', message: 'Consent service unavailable.' });
      }
      const res = await consentService.registerClient(request.body as never);
      return reply.status(201).send(res);
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/banksim/v1/simulator/catalog', async (_request, reply) => {
    return reply.status(200).send(service.getCatalog());
  });

  app.get('/api/banksim/v1/simulator/clock', async (_request, reply) => {
    const clock = await service.clockService.getClockState();
    return reply.status(200).send({ clock });
  });

  app.post('/api/banksim/v1/simulator/clock/pause', async (_request, reply) => {
    const clock = await service.clockService.pauseClock();
    return reply.status(200).send({ clock });
  });

  app.post('/api/banksim/v1/simulator/clock/resume', async (_request, reply) => {
    const clock = await service.clockService.resumeClock();
    return reply.status(200).send({ clock });
  });

  app.post<{ Body: { mode: ClockMode } }>(
    '/api/banksim/v1/simulator/clock/mode',
    async (request, reply) => {
      try {
        const clock = await service.clockService.setMode(request.body?.mode);
        return reply.status(200).send({ clock });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Body: { days?: number; weeks?: number; months?: number; to_date?: string } }>(
    '/api/banksim/v1/simulator/clock/advance',
    async (request, reply) => {
      try {
        const res = await service.advanceClock(request.body ?? {});
        return reply.status(200).send(res);
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post('/api/banksim/v1/simulator/seed-persona', async (request, reply) => {
    try {
      const res = await service.seedPersona(request.body as never);
      return reply.status(res.idempotent_replay ? 200 : 201).send(res);
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/banksim/v1/simulator/scenarios/run', async (request, reply) => {
    try {
      const res = await service.runScenario(request.body as never);
      return reply.status(200).send(res);
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/banksim/v1/simulator/transactions/trigger', async (request, reply) => {
    try {
      const res = await service.triggerIndividualTransaction(request.body as never);
      return reply.status(201).send(res);
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get<{ Params: { runId: string } }>(
    '/api/banksim/v1/simulator/runs/:runId/events',
    async (request, reply) => {
      try {
        const events = await service.listRunEvents(request.params.runId);
        return reply.status(200).send({ events });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );
};
