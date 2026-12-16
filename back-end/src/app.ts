import 'reflect-metadata';
import 'express-async-errors';
import express, { Express } from 'express';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';

import { loadEnv, connectDb, disconnectDB } from '@/config';
import { swaggerSpecs } from '@/config/swagger';

loadEnv();

import { authenticateToken, handleApplicationErrors, validateQuery } from '@/middlewares';
import { usersRouter, authenticationRouter, rideRouter } from '@/routers';
import { queryLimitSchema } from '@/schemas';

const app = express();
app
  .get('/docs.json', (_req: express.Request, res: express.Response) => res.json(swaggerSpecs))
  .use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpecs))
  .use(cors())
  .use(express.json())
  .get('/health', validateQuery(queryLimitSchema), (req: express.Request, res: express.Response) => res.send('OK!'))
  .use('/users', validateQuery(queryLimitSchema), usersRouter)
  .use('/auth', validateQuery(queryLimitSchema), authenticationRouter)
  .use('/ride', authenticateToken, validateQuery(queryLimitSchema), rideRouter)
  .use(handleApplicationErrors);

export function init(): Promise<Express> {
  connectDb();
  return Promise.resolve(app);
}

export async function close(): Promise<void> {
  await disconnectDB();
}

export default app;
