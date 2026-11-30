import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { AppConfig } from '../../config/index.js';
import { ValidationError } from '../categories/category.validation.js';
import {
  SupabaseSpendingForecastService,
  type ISpendingForecastService,
  validateSpendingForecastQuery,
} from './spending-forecast.service.js';

export interface SpendingForecastRoutesOptions {
  config: AppConfig;
  service?: ISpendingForecastService;
}

export const spendingForecastRoutes: FastifyPluginAsync<SpendingForecastRoutesOptions> = async (
  app: FastifyInstance,
  options: SpendingForecastRoutesOptions,
) => {
  const service = options.service || new SupabaseSpendingForecastService(options.config);

  app.get('/api/v1/planning/spending-forecast', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: 'Authentication required' });
    }
    try {
      const query = validateSpendingForecastQuery((request.query ?? {}) as Record<string, unknown>);
      const result = await service.getForecast(request.user.userId, query, request.token);
      if (result.status === 'unavailable') {
        return reply.status(422).send(result);
      }
      return reply.status(200).send(result);
    } catch (err: unknown) {
      if (err instanceof ValidationError) {
        return reply.status(400).send({ statusCode: 400, error: 'Bad Request', message: err.message });
      }
      request.log.error(err, 'Failed to compute spending forecast');
      return reply.status(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Failed to compute spending forecast',
      });
    }
  });
};
