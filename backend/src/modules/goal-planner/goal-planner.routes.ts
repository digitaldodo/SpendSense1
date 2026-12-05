import type { FastifyInstance, FastifyPluginAsync, FastifyReply } from 'fastify';
import type { AppConfig } from '../../config/index.js';
import {
  GoalConflictError,
  GoalNotFoundError,
  GoalValidationError,
  validateCreateGoalRequest,
  validateGoalParamId,
  validateListGoalsQuery,
  validateRecordContributionRequest,
  validateUpdateGoalRequest,
} from './goal-planner.validation.js';
import {
  SupabaseGoalPlannerService,
  type IGoalPlannerService,
} from './goal-planner.service.js';

export interface GoalPlannerRoutesOptions {
  config: AppConfig;
  service?: IGoalPlannerService;
}

function handleGoalError(err: unknown, reply: FastifyReply, fallbackMessage: string) {
  if (err instanceof GoalValidationError) {
    return reply.status(400).send({
      statusCode: 400,
      error: 'Bad Request',
      message: err.message,
    });
  }
  if (err instanceof GoalNotFoundError) {
    return reply.status(404).send({
      statusCode: 404,
      error: 'Not Found',
      message: err.message,
    });
  }
  if (err instanceof GoalConflictError) {
    return reply.status(409).send({
      statusCode: 409,
      error: 'Conflict',
      message: err.message,
    });
  }
  return reply.status(500).send({
    statusCode: 500,
    error: 'Internal Server Error',
    message: fallbackMessage,
  });
}

export const goalPlannerRoutes: FastifyPluginAsync<GoalPlannerRoutesOptions> = async (
  app: FastifyInstance,
  options: GoalPlannerRoutesOptions,
) => {
  const service = options.service || new SupabaseGoalPlannerService(options.config);

  // 1. GET /api/v1/planning/goals
  app.get(
    '/api/v1/planning/goals',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        });
      }

      try {
        const query = validateListGoalsQuery(
          (request.query || {}) as Record<string, unknown>,
        );
        const result = await service.listGoals(
          request.user.userId,
          query,
          request.token,
        );
        return reply.status(200).send(result);
      } catch (err: unknown) {
        if (!(err instanceof GoalValidationError)) {
          request.log.error(err, 'Failed to list financial goals');
        }
        return handleGoalError(err, reply, 'Failed to list financial goals');
      }
    },
  );

  // 2. POST /api/v1/planning/goals
  app.post(
    '/api/v1/planning/goals',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        });
      }

      try {
        const input = validateCreateGoalRequest(request.body);
        const goal = await service.createGoal(
          request.user.userId,
          input,
          request.token,
        );
        return reply.status(201).send({ goal });
      } catch (err: unknown) {
        if (
          !(err instanceof GoalValidationError) &&
          !(err instanceof GoalConflictError)
        ) {
          request.log.error(err, 'Failed to create financial goal');
        }
        return handleGoalError(err, reply, 'Failed to create financial goal');
      }
    },
  );

  // 3. GET /api/v1/planning/goals/:id
  app.get(
    '/api/v1/planning/goals/:id',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        });
      }

      try {
        const goalId = validateGoalParamId((request.params as { id: string }).id);
        const detail = await service.getGoal(
          request.user.userId,
          goalId,
          request.token,
        );
        return reply.status(200).send(detail);
      } catch (err: unknown) {
        if (
          !(err instanceof GoalValidationError) &&
          !(err instanceof GoalNotFoundError)
        ) {
          request.log.error(err, 'Failed to fetch financial goal');
        }
        return handleGoalError(err, reply, 'Failed to retrieve financial goal');
      }
    },
  );

  // 4. PATCH /api/v1/planning/goals/:id
  app.patch(
    '/api/v1/planning/goals/:id',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        });
      }

      try {
        const goalId = validateGoalParamId((request.params as { id: string }).id);
        const input = validateUpdateGoalRequest(request.body);
        const goal = await service.updateGoal(
          request.user.userId,
          goalId,
          input,
          request.token,
        );
        return reply.status(200).send({ goal });
      } catch (err: unknown) {
        if (
          !(err instanceof GoalValidationError) &&
          !(err instanceof GoalNotFoundError) &&
          !(err instanceof GoalConflictError)
        ) {
          request.log.error(err, 'Failed to update financial goal');
        }
        return handleGoalError(err, reply, 'Failed to update financial goal');
      }
    },
  );

  // 5. DELETE /api/v1/planning/goals/:id (soft delete)
  app.delete(
    '/api/v1/planning/goals/:id',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        });
      }

      try {
        const goalId = validateGoalParamId((request.params as { id: string }).id);
        const result = await service.softDeleteGoal(
          request.user.userId,
          goalId,
          request.token,
        );
        return reply.status(200).send(result);
      } catch (err: unknown) {
        if (
          !(err instanceof GoalValidationError) &&
          !(err instanceof GoalNotFoundError)
        ) {
          request.log.error(err, 'Failed to delete financial goal');
        }
        return handleGoalError(err, reply, 'Failed to delete financial goal');
      }
    },
  );

  // 6. POST /api/v1/planning/goals/:id/contributions
  app.post(
    '/api/v1/planning/goals/:id/contributions',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        });
      }

      try {
        const goalId = validateGoalParamId((request.params as { id: string }).id);
        const rawHeaderKey = request.headers['idempotency-key'];
        const headerKey =
          typeof rawHeaderKey === 'string'
            ? rawHeaderKey
            : Array.isArray(rawHeaderKey)
              ? rawHeaderKey[0]
              : undefined;

        const input = validateRecordContributionRequest(request.body, headerKey);
        const result = await service.recordContribution(
          request.user.userId,
          goalId,
          input,
          request.token,
        );

        const statusCode = result.replayed ? 200 : 201;
        return reply.status(statusCode).send(result);
      } catch (err: unknown) {
        if (
          !(err instanceof GoalValidationError) &&
          !(err instanceof GoalNotFoundError) &&
          !(err instanceof GoalConflictError)
        ) {
          request.log.error(err, 'Failed to record goal contribution');
        }
        return handleGoalError(err, reply, 'Failed to record goal contribution');
      }
    },
  );

  // 7. GET /api/v1/planning/goals/:id/contributions
  app.get(
    '/api/v1/planning/goals/:id/contributions',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Authentication required',
        });
      }

      try {
        const goalId = validateGoalParamId((request.params as { id: string }).id);
        const result = await service.listContributions(
          request.user.userId,
          goalId,
          request.token,
        );
        return reply.status(200).send(result);
      } catch (err: unknown) {
        if (
          !(err instanceof GoalValidationError) &&
          !(err instanceof GoalNotFoundError)
        ) {
          request.log.error(err, 'Failed to list goal contributions');
        }
        return handleGoalError(err, reply, 'Failed to retrieve goal contributions');
      }
    },
  );
};
