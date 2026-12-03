import './config/zona-horaria.js';

import http from 'node:http';
import { app } from './app.js';
import { disconnectDatabase, prisma } from './config/database.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { initSocketServer } from './config/socket.js';
import { sendExpoPush } from './workers/push.service.js';
import {
  pollActiveDraws,
  startResultsScheduler,
  type ResultsSchedulerHandle,
} from './workers/results-worker.js';

const server = http.createServer(app);
const io = initSocketServer(server);

let scheduler: ResultsSchedulerHandle | null = null;
const shouldStartWorker =
  env.NODE_ENV !== 'test' && process.env.RESULTS_WORKER_ENABLED !== 'false';

if (shouldStartWorker) {
  scheduler = startResultsScheduler(
    async () => {
      await pollActiveDraws(prisma, io, sendExpoPush, { includeLagging: false });
    },
    async () => {
      await pollActiveDraws(prisma, io, sendExpoPush, { includeLagging: true });
    },
  );
  logger.info('Worker de resultados en tiempo real iniciado (15s activo + 10m rezagados)');
}

server.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, env: env.NODE_ENV, tz: process.env.TZ },
    `Banca RD API escuchando en puerto ${env.PORT}`,
  );
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Iniciando apagado ordenado del servidor...');

  try {
    scheduler?.stop();
  } catch (err) {
    logger.warn({ err }, 'Error deteniendo scheduler de resultados');
  }

  await new Promise<void>((resolve) => {
    io.close(() => resolve());
  });

  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });

  try {
    await disconnectDatabase();
  } catch (err) {
    logger.error({ err }, 'Error cerrando conexión con PostgreSQL');
  }

  logger.info('Apagado ordenado completado.');
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
