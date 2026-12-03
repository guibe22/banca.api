import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { FULL_ACCESS_ROLES } from '../../shared/constants/permissions.constants.js';
import { ForbiddenError } from '../../shared/errors/custom.error.js';
import { sendSuccess } from '../../shared/responses/api.response.js';
import type { AuthenticatedUser } from '../../shared/types/express.js';

export const syncPullQuerySchema = z.object({
  since: z.string().datetime().optional(),
  bancaId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(10).max(500).default(250),
});

export type SyncPullQuery = z.infer<typeof syncPullQuerySchema>;

const INITIAL_RESULTS_WINDOW_DAYS = 14;

async function resolveUserBancaIds(user: AuthenticatedUser): Promise<string[]> {
  if (!user.organizationId) return [];
  if (FULL_ACCESS_ROLES.has(user.role)) {
    const bancas = await prisma.banca.findMany({
      where: { organizationId: user.organizationId },
      select: { id: true },
    });
    return bancas.map((b) => b.id);
  }

  const assignments = await prisma.userBanca.findMany({
    where: {
      userId: user.id,
      deletedAt: null,
      banca: { organizationId: user.organizationId },
    },
    select: { bancaId: true },
  });
  const set = new Set<string>(assignments.map((a) => a.bancaId));
  if (user.defaultBancaId) set.add(user.defaultBancaId);
  return Array.from(set);
}

export class SyncController {
  async pull(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = req.user!;
      const organizationId = user.organizationId;
      if (!organizationId) {
        throw new ForbiddenError('Contexto de organización requerido para sincronización.');
      }

      const query = req.query as unknown as SyncPullQuery;
      const serverNow = new Date();
      const sinceDate = query.since ? new Date(query.since) : undefined;
      const updatedFilter = sinceDate ? { gt: sinceDate } : undefined;

      const authorizedBancaIds = await resolveUserBancaIds(user);
      if (query.bancaId && !authorizedBancaIds.includes(query.bancaId)) {
        throw new ForbiddenError('No tienes acceso a la banca solicitada para sincronizar.', {
          details: { bancaId: query.bancaId },
        });
      }

      const targetBancaIds = query.bancaId ? [query.bancaId] : authorizedBancaIds;
      const initialCutoffDate = new Date(
        serverNow.getTime() - INITIAL_RESULTS_WINDOW_DAYS * 86_400_000,
      );

      const [
        lotteryCompanies,
        lotteryDraws,
        drawResults,
        bancas,
        payoutConfigs,
        betLimitConfigs,
        tickets,
        ticketItems,
        customers,
        customerPayments,
        dailyCashCloses,
      ] = await Promise.all([
        prisma.lotteryCompany.findMany({
          where: updatedFilter ? { updatedAt: updatedFilter } : { isActive: true, deletedAt: null },
          orderBy: { sortOrder: 'asc' },
        }),
        prisma.lotteryDraw.findMany({
          where: updatedFilter ? { updatedAt: updatedFilter } : { isActive: true, deletedAt: null },
          orderBy: { sortOrder: 'asc' },
        }),
        prisma.drawResult.findMany({
          where: updatedFilter
            ? { updatedAt: updatedFilter }
            : { drawDate: { gte: initialCutoffDate } },
          orderBy: { updatedAt: 'asc' },
          take: query.limit,
        }),
        targetBancaIds.length > 0
          ? prisma.banca.findMany({
              where: {
                organizationId,
                id: { in: targetBancaIds },
                ...(updatedFilter ? { updatedAt: updatedFilter } : {}),
              },
              orderBy: { updatedAt: 'asc' },
            })
          : [],
        targetBancaIds.length > 0
          ? prisma.payoutConfig.findMany({
              where: {
                bancaId: { in: targetBancaIds },
                ...(updatedFilter ? { updatedAt: updatedFilter } : {}),
              },
              orderBy: { updatedAt: 'asc' },
            })
          : [],
        targetBancaIds.length > 0
          ? prisma.betLimitConfig.findMany({
              where: {
                bancaId: { in: targetBancaIds },
                ...(updatedFilter ? { updatedAt: updatedFilter } : {}),
              },
              orderBy: { updatedAt: 'asc' },
            })
          : [],
        targetBancaIds.length > 0
          ? prisma.ticket.findMany({
              where: {
                organizationId,
                bancaId: { in: targetBancaIds },
                ...(updatedFilter
                  ? { updatedAt: updatedFilter }
                  : { createdAt: { gte: initialCutoffDate } }),
              },
              orderBy: { updatedAt: 'asc' },
              take: query.limit,
            })
          : [],
        targetBancaIds.length > 0
          ? prisma.ticketItem.findMany({
              where: {
                bancaId: { in: targetBancaIds },
                ticket: { organizationId },
                ...(updatedFilter
                  ? { updatedAt: updatedFilter }
                  : { createdAt: { gte: initialCutoffDate } }),
              },
              orderBy: { updatedAt: 'asc' },
              take: query.limit * 2,
            })
          : [],
        prisma.customer.findMany({
          where: {
            organizationId,
            ...(query.bancaId ? { OR: [{ bancaId: null }, { bancaId: query.bancaId }] } : {}),
            ...(updatedFilter ? { updatedAt: updatedFilter } : {}),
          },
          orderBy: { updatedAt: 'asc' },
          take: query.limit,
        }),
        targetBancaIds.length > 0
          ? prisma.customerPayment.findMany({
              where: {
                organizationId,
                bancaId: { in: targetBancaIds },
                ...(updatedFilter
                  ? { updatedAt: updatedFilter }
                  : { createdAt: { gte: initialCutoffDate } }),
              },
              orderBy: { updatedAt: 'asc' },
              take: query.limit,
            })
          : [],
        targetBancaIds.length > 0
          ? prisma.dailyCashClose.findMany({
              where: {
                organizationId,
                bancaId: { in: targetBancaIds },
                ...(updatedFilter
                  ? { updatedAt: updatedFilter }
                  : { closeDate: { gte: initialCutoffDate } }),
              },
              orderBy: { updatedAt: 'asc' },
              take: query.limit,
            })
          : [],
      ]);

      sendSuccess(res, 'Sincronización incremental completada.', {
        changes: {
          lotteryCompanies,
          lotteryDraws,
          drawResults,
          bancas,
          payoutConfigs,
          betLimitConfigs,
          tickets,
          ticketItems,
          customers,
          customerPayments,
          dailyCashCloses,
        },
        serverNowUtc: serverNow.toISOString(),
      });
    } catch (err) {
      next(err);
    }
  }
}

export const syncController = new SyncController();
