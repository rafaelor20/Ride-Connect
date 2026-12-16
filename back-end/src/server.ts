import dotenv from 'dotenv';
import app, { init, close } from '@/app';
import { logMapsProviderMode } from '@/services/ride-service/maps-provider';

dotenv.config();

const port = Number(process.env.PORT) || 5000;

init()
  .then(() => {
    const server = app.listen(port, '0.0.0.0', () => {
      /* eslint-disable-next-line no-console */
      console.log(`Server is listening on port ${port}.`);
      logMapsProviderMode();
    });

    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;

    const gracefulShutdown = (signal: string) => {
      /* eslint-disable-next-line no-console */
      console.log(`Received ${signal}. Starting graceful shutdown...`);
      server.close(async () => {
        await close();
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10000).unref();
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  })
  .catch((err) => {
    /* eslint-disable-next-line no-console */
    console.error('Failed to start server:', err);
    process.exit(1);
  });

