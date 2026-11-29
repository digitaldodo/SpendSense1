import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { AppConfig } from '../../config/index.js';
import { NotFoundError, ValidationError } from '../categories/category.validation.js';
import {
  SupabaseMerchantRulesService,
  type IMerchantRulesService,
  validateUpdateMerchantRule,
  validateUpsertMerchantRule,
} from './merchant-rules.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MerchantRulesRoutesOptions {
  config: AppConfig;
  service?: IMerchantRulesService;
}

export const merchantRulesRoutes: FastifyPluginAsync<MerchantRulesRoutesOptions> = async (
  app: FastifyInstance,
  options: MerchantRulesRoutesOptions,
) => {
  const service = options.service || new SupabaseMerchantRulesService(options.config);

  app.get('/api/v1/merchant-rules', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    try {
      const result = await service.listRules(request.user.userId, request.token);
      return reply.status(200).send(result);
    } catch (err: unknown) {
      request.log.error(err, 'Failed to list merchant rules');
      return reply.status(500).send({ statusCode: 500, error: 'Internal Server Error', message: 'Failed to load merchant rules' });
    }
  });

  app.post('/api/v1/merchant-rules', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    try {
      const input = validateUpsertMerchantRule(request.body);
      const rule = await service.upsertRule(request.user.userId, input, request.token);
      return reply.status(201).send({ rule });
    } catch (err: unknown) {
      if (err instanceof ValidationError) {
        return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: err.message });
      }
      request.log.error(err, 'Failed to save merchant rule');
      return reply.status(500).send({ statusCode: 500, error: 'Internal Server Error', message: 'Failed to save merchant rule' });
    }
  });

  app.patch('/api/v1/merchant-rules/:id', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    const { id } = request.params as { id: string };
    if (!id || !UUID_REGEX.test(id)) {
      return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: 'Invalid merchant rule UUID' });
    }
    try {
      const input = validateUpdateMerchantRule(request.body);
      const rule = await service.updateRule(request.user.userId, id.toLowerCase(), input, request.token);
      return reply.status(200).send({ rule });
    } catch (err: unknown) {
      if (err instanceof ValidationError) {
        return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: err.message });
      }
      if (err instanceof NotFoundError) {
        return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: err.message });
      }
      request.log.error(err, 'Failed to update merchant rule');
      return reply.status(500).send({ statusCode: 500, error: 'Internal Server Error', message: 'Failed to update merchant rule' });
    }
  });

  app.delete('/api/v1/merchant-rules/:id', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    const { id } = request.params as { id: string };
    if (!id || !UUID_REGEX.test(id)) {
      return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: 'Invalid merchant rule UUID' });
    }
    try {
      await service.deleteRule(request.user.userId, id.toLowerCase(), request.token);
      return reply.status(200).send({ success: true, id: id.toLowerCase() });
    } catch (err: unknown) {
      if (err instanceof NotFoundError) {
        return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: err.message });
      }
      request.log.error(err, 'Failed to delete merchant rule');
      return reply.status(500).send({ statusCode: 500, error: 'Internal Server Error', message: 'Failed to delete merchant rule' });
    }
  });
};
