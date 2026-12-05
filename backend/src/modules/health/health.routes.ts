import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { type AppConfig, loadConfig } from '../../config/index.js';
import { getHealthStatus } from './health.controller.js';

export interface RootRoutesOptions {
  config?: AppConfig;
}

/**
 * Registers the public / root status endpoint with Fastify.
 */
export const root: FastifyPluginAsync<RootRoutesOptions> = async (
  app: FastifyInstance,
  options: RootRoutesOptions
): Promise<void> => {
  const config = options.config ?? loadConfig();

  app.get('/', async (_request, reply) => {
    return reply.status(200).send({
      success: true,
      message: `Server is running on port ${config.port}`,
    });
  });
};

/**
 * Registers the /health endpoint with Fastify.
 */
export const healthRoutes: FastifyPluginAsync = async (app: FastifyInstance): Promise<void> => {
  app.get('/health', async (_request, reply) => {
    const health = getHealthStatus();
    return reply.status(200).send(health);
  });
};
