import { Router } from 'express';
import {
  adminResultsRouter,
  lotteriesRouter,
  resultsRouter,
} from '../modules/lotteries/lotteries.routes.js';
import { syncRouter } from '../modules/sync/sync.routes.js';
import { ticketsRouter } from '../modules/tickets/tickets.routes.js';

/**
 * Router consolidado del motor de loterías, resultados, tickets y sync incremental (Wave 2B).
 * Montado bajo `/api/v1`.
 */
export const lotteryTicketsRouter = Router();

lotteryTicketsRouter.use('/lotteries', lotteriesRouter);
lotteryTicketsRouter.use('/results', resultsRouter);
lotteryTicketsRouter.use('/admin/results', adminResultsRouter);
lotteryTicketsRouter.use('/tickets', ticketsRouter);
lotteryTicketsRouter.use('/sync', syncRouter);
