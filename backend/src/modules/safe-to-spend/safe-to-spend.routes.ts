import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { AppConfig } from '../../config/index.js';
import { NotFoundError, ValidationError } from '../categories/category.validation.js';
import {
  SupabaseSafeToSpendService,
  type ISafeToSpendService,
} from './safe-to-spend.service.js';
import {
  validateCreateCommitment,
  validateListCommitmentsQuery,
  validateSafeToSpendQuery,
  validateUpdateCommitment,
} from './safe-to-spend.validation.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SafeToSpendRoutesOptions {
  config: AppConfig;
  service?: ISafeToSpendService;
}

export const safeToSpendRoutes: FastifyPluginAsync<SafeToSpendRoutesOptions> = async (
  app: FastifyInstance,
  options: SafeToSpendRoutesOptions,
) => {
  const service = options.service || new SupabaseSafeToSpendService(options.config);

  app.get('/api/v1/planning/safe-to-spend', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    try {
      const query = validateSafeToSpendQuery((request.query ?? {}) as Record<string, unknown>);
      const result = await service.evaluate(request.user.userId, query, request.token);
      if (result.status === 'unavailable') {
        return reply.status(422).send(result);
      }
      return reply.status(200).send(result);
    } catch (err: unknown) {
      if (err instanceof ValidationError) {
        return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: err.message });
      }
      request.log.error(err, 'Failed to evaluate Safe-to-Spend');
      return reply.status(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Failed to calculate Safe-to-Spend',
      });
    }
  });

  app.get('/api/v1/planning/safe-to-spend/commitments', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    try {
      const query = validateListCommitmentsQuery((request.query ?? {}) as Record<string, unknown>);
      const commitments = await service.listCommitments(request.user.userId, query, request.token);
      return reply.status(200).send({ commitments });
    } catch (err: unknown) {
      if (err instanceof ValidationError) {
        return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: err.message });
      }
      request.log.error(err, 'Failed to list cash-flow commitments');
      return reply.status(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Failed to load cash-flow commitments',
      });
    }
  });

  app.post('/api/v1/planning/safe-to-spend/commitments', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    try {
      const input = validateCreateCommitment(request.body);
      const commitment = await service.createCommitment(request.user.userId, input, request.token);
      return reply.status(201).send({ commitment });
    } catch (err: unknown) {
      if (err instanceof ValidationError) {
        return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: err.message });
      }
      request.log.error(err, 'Failed to create cash-flow commitment');
      return reply.status(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Failed to save cash-flow commitment',
      });
    }
  });

  app.patch('/api/v1/planning/safe-to-spend/commitments/:id', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    const { id } = request.params as { id: string };
    if (!id || !UUID_REGEX.test(id)) {
      return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: 'Invalid commitment UUID' });
    }
    try {
      const input = validateUpdateCommitment(request.body);
      const commitment = await service.updateCommitment(request.user.userId, id.toLowerCase(), input, request.token);
      return reply.status(200).send({ commitment });
    } catch (err: unknown) {
      if (err instanceof ValidationError) {
        return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: err.message });
      }
      if (err instanceof NotFoundError) {
        return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: err.message });
      }
      request.log.error(err, 'Failed to update cash-flow commitment');
      return reply.status(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Failed to update cash-flow commitment',
      });
    }
  });

  app.delete('/api/v1/planning/safe-to-spend/commitments/:id', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    const { id } = request.params as { id: string };
    if (!id || !UUID_REGEX.test(id)) {
      return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: 'Invalid commitment UUID' });
    }
    try {
      await service.deleteCommitment(request.user.userId, id.toLowerCase(), request.token);
      return reply.status(200).send({ success: true, id: id.toLowerCase() });
    } catch (err: unknown) {
      if (err instanceof NotFoundError) {
        return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: err.message });
      }
      request.log.error(err, 'Failed to delete cash-flow commitment');
      return reply.status(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Failed to delete cash-flow commitment',
      });
    }
  });
};
