import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { AppConfig } from '../../config/index.js';
import type { EmiSimulatorPort } from '@spendsense/financial-modules/purchase-simulator';
import {
  GoalNotFoundError,
  GoalValidationError,
} from '../goal-planner/goal-planner.validation.js';
import {
  SupabaseGoalPlannerService,
  type IGoalPlannerService,
} from '../goal-planner/goal-planner.service.js';
import {
  DependencyUnavailableError,
  validatePurchaseSimulateRequest,
} from './purchase-simulator.validation.js';
import {
  PurchaseSimulatorService,
  type ICashFlowBaselineProvider,
  type IPurchaseSimulatorService,
} from './purchase-simulator.service.js';

export interface PurchaseSimulatorRoutesOptions {
  config: AppConfig;
  service?: IPurchaseSimulatorService;
  goalService?: IGoalPlannerService;
  baselineProvider?: ICashFlowBaselineProvider;
  emiPort?: EmiSimulatorPort;
}

export const purchaseSimulatorRoutes: FastifyPluginAsync<PurchaseSimulatorRoutesOptions> = async (
  app: FastifyInstance,
  options: PurchaseSimulatorRoutesOptions,
) => {
  const goalService = options.goalService || new SupabaseGoalPlannerService(options.config);
  const service =
    options.service ||
    new PurchaseSimulatorService(goalService, options.baselineProvider, options.emiPort);

  app.post(
    '/api/v1/planning/purchase-simulate',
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
        const input = validatePurchaseSimulateRequest(request.body);
        const value = await service.simulate(
          request.user.userId,
          input,
          request.token,
        );
        return reply.status(200).send({ status: 'ready', value });
      } catch (err: unknown) {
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
        if (err instanceof DependencyUnavailableError) {
          return reply.status(422).send({
            statusCode: 422,
            error: 'Unprocessable Entity',
            status: 'unavailable',
            reason: err.reason,
            message: err.message,
          });
        }
        request.log.error(err, 'Failed to evaluate purchase simulation');
        return reply.status(500).send({
          statusCode: 500,
          error: 'Internal Server Error',
          message: 'Failed to evaluate purchase simulation',
        });
      }
    },
  );
};
