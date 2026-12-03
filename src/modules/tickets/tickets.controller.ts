import type { NextFunction, Request, Response } from 'express';
import { buildPaginationMeta, sendSuccess } from '../../shared/responses/api.response.js';
import type {
  ClaimTicketBody,
  CreateTicketInput,
  ListTicketsQuery,
  SyncTicketsBatchInput,
  ValidateTicketInput,
  VoidTicketBody,
} from './tickets.schema.js';
import { ticketsService } from './tickets.service.js';

export class TicketsController {
  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as CreateTicketInput;
      const { ticket, idempotentHit } = await ticketsService.createTicket(req.user!, body, {
        deviceId: req.device?.deviceId,
      });
      sendSuccess(
        res,
        idempotentHit ? 'Ticket ya registrado (idempotente).' : 'Ticket emitido correctamente.',
        ticket,
        { idempotentHit },
        idempotentHit ? 200 : 201,
      );
    } catch (err) {
      next(err);
    }
  }

  async syncBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as SyncTicketsBatchInput;
      const result = await ticketsService.syncTicketsBatch(
        req.user!,
        body.tickets,
        req.device?.deviceId,
      );
      sendSuccess(res, 'Sincronización de tickets completada.', result);
    } catch (err) {
      next(err);
    }
  }

  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as ListTicketsQuery;
      const { items, totalItems, page, limit } = await ticketsService.listTickets(req.user!, query);
      sendSuccess(
        res,
        'Tickets obtenidos correctamente.',
        items,
        buildPaginationMeta(page, limit, totalItems),
      );
    } catch (err) {
      next(err);
    }
  }

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ticket = await ticketsService.getTicketById(req.user!, req.params.id);
      sendSuccess(res, 'Detalle del ticket obtenido.', ticket);
    } catch (err) {
      next(err);
    }
  }

  async validate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as ValidateTicketInput;
      const result = await ticketsService.validateTicket(req.user!, body);
      sendSuccess(res, 'Ticket validado correctamente.', result);
    } catch (err) {
      next(err);
    }
  }

  async claim(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as ClaimTicketBody;
      const result = await ticketsService.claimTicketByActor(req.user!, req.params.id, body);
      sendSuccess(res, 'Premio pagado correctamente.', {
        ticket: result.ticket,
        cashPayout: result.cashPayout.toFixed(2),
        creditOffsetAmount: result.creditOffsetAmount.toFixed(2),
        bancaCurrentCapital: result.bancaCurrentCapital.toFixed(2),
      });
    } catch (err) {
      next(err);
    }
  }

  async voidTicket(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as VoidTicketBody;
      const ticket = await ticketsService.voidTicket(req.user!, req.params.id, body.reason);
      sendSuccess(res, 'Ticket anulado correctamente.', ticket);
    } catch (err) {
      next(err);
    }
  }
}

export const ticketsController = new TicketsController();
