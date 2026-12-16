import 'reflect-metadata';
import 'express-async-errors';
import express, { Express } from 'express';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';

import { loadEnv, connectDb, disconnectDB, prisma } from '@/config';
import { swaggerSpecs } from '@/config/swagger';
import {
  getRuntimeMetrics,
  resetRuntimeMonitor,
  startRuntimeMonitor,
  stopRuntimeMonitor,
} from '@/utils/runtime-metrics';
import cacheService from '@/services/cache-service';
import { getMapsResilienceMetrics, resetMapsCircuitBreakers } from '@/services/ride-service/maps-provider';

loadEnv();

import { authenticateToken, handleApplicationErrors, validateQuery } from '@/middlewares';
import { usersRouter, authenticationRouter, rideRouter } from '@/routers';
import { queryLimitSchema } from '@/schemas';

const app = express();
app.disable('x-powered-by');
app.set('etag', false);

app
  .get('/docs.json', (_req: express.Request, res: express.Response) => res.json(swaggerSpecs))
  .use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpecs))
  .use(cors())
  .use(express.json({ limit: '1mb' }))
  .get('/health', validateQuery(queryLimitSchema), (_req: express.Request, res: express.Response) => res.send('OK!'))
  .get('/health/ready', validateQuery(queryLimitSchema), async (_req: express.Request, res: express.Response) => {
    let dbHealthy = false;
    try {
      await Promise.race([
        prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) => setTimeout(() => reject(new Error('DB healthcheck timeout')), 1500)),
      ]);
      dbHealthy = true;
    } catch {
      dbHealthy = false;
    }

    const redisEnabled = cacheService.isCacheEnabled();
    const redisHealthy = cacheService.isCacheReady();
    const circuitBreakers = getMapsResilienceMetrics();

    if (!dbHealthy) {
      res.setHeader('Retry-After', '5');
      return res.status(503).json({
        status: 'unhealthy',
        dependencies: {
          postgres: 'down',
          redis: !redisEnabled ? 'disabled' : redisHealthy ? 'up' : 'down',
        },
        circuitBreakers,
      });
    }

    const status = redisEnabled && !redisHealthy ? 'degraded' : 'healthy';
    return res.status(200).json({
      status,
      dependencies: {
        postgres: 'up',
        redis: !redisEnabled ? 'disabled' : redisHealthy ? 'up' : 'down',
      },
      circuitBreakers,
    });
  })
  .get('/metrics/runtime', validateQuery(queryLimitSchema), (req: express.Request, res: express.Response) => {
    const snapshot = getRuntimeMetrics();
    if (req.query.reset === 'true') {
      resetRuntimeMonitor();
    }
    return res.json(snapshot);
  })
  .get('/metrics/cache', validateQuery(queryLimitSchema), (req: express.Request, res: express.Response) => {
    const snapshot = cacheService.getCacheMetrics();
    if (req.query.reset === 'true') {
      cacheService.resetCacheStats();
    }
    return res.json(snapshot);
  })
  .get('/metrics/resilience', validateQuery(queryLimitSchema), (req: express.Request, res: express.Response) => {
    const snapshot = getMapsResilienceMetrics();
    if (req.query.reset === 'true') {
      resetMapsCircuitBreakers();
    }
    return res.json(snapshot);
  })
  .use('/users', validateQuery(queryLimitSchema), usersRouter)
  .use('/auth', validateQuery(queryLimitSchema), authenticationRouter)
  .use('/ride', authenticateToken, validateQuery(queryLimitSchema), rideRouter)
  .use(handleApplicationErrors);

export async function init(): Promise<Express> {
  connectDb();
  startRuntimeMonitor();
  await cacheService.connectCache();
  return app;
}

export async function close(): Promise<void> {
  stopRuntimeMonitor();
  await cacheService.disconnectCache();
  await disconnectDB();
}

export default app;
