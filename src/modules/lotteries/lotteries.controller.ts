import type { NextFunction, Request, Response } from 'express';
import { buildPaginationMeta, sendSuccess } from '../../shared/responses/api.response.js';
import type {
  CorrectResultBody,
  DrawsTodayQuery,
  ListResultsQuery,
  ManualResultInput,
} from './lotteries.schema.js';
import { lotteriesService } from './lotteries.service.js';

export class LotteriesController {
  async listCompanies(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const companies = await lotteriesService.listCompanies();
      sendSuccess(res, 'Catálogo de loterías obtenido correctamente.', companies);
    } catch (err) {
      next(err);
    }
  }

  async getDrawsToday(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as DrawsTodayQuery;
      const data = await lotteriesService.getDrawsToday(query);
      sendSuccess(res, 'Sorteos del día obtenidos correctamente.', data);
    } catch (err) {
      next(err);
    }
  }

  async listResults(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as ListResultsQuery;
      const { items, totalItems, page, limit } = await lotteriesService.listResults(query);
      sendSuccess(
        res,
        'Resultados obtenidos correctamente.',
        items,
        buildPaginationMeta(page, limit, totalItems),
      );
    } catch (err) {
      next(err);
    }
  }

  async createManualResult(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as ManualResultInput;
      const result = await lotteriesService.createManualResult(req.user!.id, body);
      sendSuccess(
        res,
        'Resultado manual registrado y liquidado correctamente.',
        result,
        undefined,
        201,
      );
    } catch (err) {
      next(err);
    }
  }

  async correctResult(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as CorrectResultBody;
      const result = await lotteriesService.correctResultById(req.user!.id, req.params.id, body);
      sendSuccess(res, 'Resultado rectificado y re-liquidado correctamente.', result);
    } catch (err) {
      next(err);
    }
  }
}

export const lotteriesController = new LotteriesController();
