import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { httpLogger } from './config/logger.js';
import { ZONA_HORARIA_NEGOCIO } from './config/zona-horaria.js';
import { errorMiddleware } from './middlewares/error.middleware.js';
import { requireMinAppVersion } from './middlewares/min-app-version.middleware.js';
import { apiRateLimit } from './middlewares/rate-limit.middleware.js';
import { coreRouter } from './routes/core.routes.js';
import { lotteryTicketsRouter } from './routes/lottery-tickets.routes.js';
import { sendError, sendSuccess } from './shared/responses/api.response.js';

export function createApp(): Express {
  const app = express();

  app.set('trust proxy', 1);

  const allowedOrigins = env.CORS_ORIGINS
    ? env.CORS_ORIGINS.split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    : true;

  app.use(helmet());
  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
    }),
  );
  app.use(httpLogger);
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  app.get('/health', (_req: Request, res: Response) => {
    sendSuccess(res, 'Servicio operativo.', {
      status: 'ok',
      service: 'banca-api',
      timezone: ZONA_HORARIA_NEGOCIO,
      serverNowUtc: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.use('/api/v1', apiRateLimit, requireMinAppVersion, lotteryTicketsRouter, coreRouter);

  app.use((req: Request, res: Response) => {
    sendError(res, `Ruta no encontrada: ${req.method} ${req.originalUrl}`, 404, {
      code: 'NOT_FOUND',
    });
  });

  app.use(errorMiddleware);

  return app;
}

export const app = createApp();
