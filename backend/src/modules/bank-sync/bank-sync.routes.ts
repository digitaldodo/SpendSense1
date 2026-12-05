import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { AppConfig } from '../../config/index.js';
import { BankSyncDomainError } from './bank-sync.provider.js';
import type { BankSyncService } from './bank-sync.service.js';
import type { BankSyncPollingWorker } from './bank-sync.worker.js';

export interface BankSyncRoutesOptions {
  config: AppConfig;
  service?: BankSyncService;
  worker?: BankSyncPollingWorker;
}

function safeEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendError(reply: import('fastify').FastifyReply, err: unknown) {
  if (err instanceof BankSyncDomainError) {
    return reply.status(err.statusCode).send({
      error: err.code,
      message: err.message,
    });
  }
  throw err;
}

export const bankSyncRoutes: FastifyPluginAsync<BankSyncRoutesOptions> = async (
  app: FastifyInstance,
  { config, service, worker },
) => {
  const requireService = (reply: import('fastify').FastifyReply): BankSyncService | null => {
    if (!config.bankSync?.enabled) {
      void reply.status(403).send({
        error: 'FEATURE_DISABLED',
        message: 'BankSync is disabled by default unless BANKSYNC_ENABLED=true.',
      });
      return null;
    }
    if (!service) {
      void reply.status(503).send({
        error: 'BANKSYNC_UNAVAILABLE',
        message: 'BankSync database or provider runtime is not configured.',
      });
      return null;
    }
    return service;
  };

  app.post('/api/v1/bank-sync/connections/initiate', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
    const svc = requireService(reply);
    if (!svc) return reply;
    try {
      const result = await svc.initiateConnection(request.user.userId, request.body as never);
      return reply.status(201).send(result);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post<{ Params: { connectionId: string } }>(
    '/api/v1/bank-sync/connections/:connectionId/authorize',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
      const svc = requireService(reply);
      if (!svc) return reply;
      try {
        const result = await svc.completeConnection(
          request.user.userId,
          request.params.connectionId,
          request.body as never,
        );
        return reply.status(200).send(result);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get('/api/v1/bank-sync/connections', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
    const svc = requireService(reply);
    if (!svc) return reply;
    try {
      const connections = await svc.listConnections(request.user.userId);
      return reply.status(200).send({ connections });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.delete<{ Params: { connectionId: string }; Body: { reason?: string } | undefined }>(
    '/api/v1/bank-sync/connections/:connectionId',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
      const svc = requireService(reply);
      if (!svc) return reply;
      try {
        const connection = await svc.revokeConnection(
          request.user.userId,
          request.params.connectionId,
          request.body?.reason,
        );
        return reply.status(200).send({ connection });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post<{ Params: { connectionId: string } }>(
    '/api/v1/bank-sync/connections/:connectionId/sync',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
      const svc = requireService(reply);
      if (!svc) return reply;
      try {
        const job = await svc.enqueueManualSync(request.user.userId, request.params.connectionId);
        return reply.status(202).send({ job });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get<{ Querystring: { connection_id?: string } }>(
    '/api/v1/bank-sync/accounts',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
      const svc = requireService(reply);
      if (!svc) return reply;
      try {
        const accounts = await svc.listAccounts(request.user.userId, request.query.connection_id);
        return reply.status(200).send({ accounts });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get<{ Querystring: { connection_id?: string } }>(
    '/api/v1/bank-sync/jobs',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
      const svc = requireService(reply);
      if (!svc) return reply;
      try {
        const jobs = await svc.listJobs(request.user.userId, request.query.connection_id);
        return reply.status(200).send({ jobs });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get<{ Querystring: { status?: string } }>(
    '/api/v1/bank-sync/reviews',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
      const svc = requireService(reply);
      if (!svc) return reply;
      try {
        const reviews = await svc.listReviews(request.user.userId, request.query.status);
        return reply.status(200).send({ reviews });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post<{
    Params: { reviewId: string };
    Body: { decision: 'CONFIRMED_MATCH' | 'MARKED_DISTINCT' | 'DISMISSED' };
  }>(
    '/api/v1/bank-sync/reviews/:reviewId/resolve',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send({ error: 'Unauthorized' });
      const svc = requireService(reply);
      if (!svc) return reply;
      try {
        const review = await svc.resolveReview(
          request.user.userId,
          request.params.reviewId,
          request.body?.decision,
        );
        return reply.status(200).send({ review });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // Protected scheduler trigger for autonomous cron/polling invocation
  app.post('/api/v1/bank-sync/scheduler/tick', async (request, reply) => {
    const expectedSecret = config.bankSync?.schedulerSecret;
    if (!config.bankSync?.enabled) {
      return reply.status(403).send({ error: 'FEATURE_DISABLED', message: 'BankSync is disabled.' });
    }
    if (!expectedSecret) {
      return reply.status(403).send({
        error: 'SCHEDULER_TOKEN_NOT_CONFIGURED',
        message: 'BANKSYNC_SCHEDULER_TOKEN must be configured for protected scheduler triggers.',
      });
    }
    const rawHeader = request.headers['x-banksync-scheduler-token'];
    const provided = typeof rawHeader === 'string' ? rawHeader.trim() : '';
    if (!provided || !safeEqual(provided, expectedSecret)) {
      return reply.status(401).send({
        error: 'SCHEDULER_UNAUTHORIZED',
        message: 'Invalid x-banksync-scheduler-token header.',
      });
    }
    if (!worker) {
      return reply.status(503).send({
        error: 'WORKER_UNAVAILABLE',
        message: 'BankSync polling worker is not configured.',
      });
    }

    const stats = await worker.tickOnce();
    return reply.status(200).send({ ok: true, worker_id: worker.workerId, stats });
  });
};
