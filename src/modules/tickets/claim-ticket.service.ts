import {
  CapitalMovementType,
  CapitalReferenceType,
  CreditPrizeOffsetPolicy,
  CustomerPaymentMethod,
  MovementDirection,
  PaymentType,
  Prisma,
  type PrismaClient,
  TicketStatus,
} from '@prisma/client';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  UnprocessableEntityError,
} from '../../shared/errors/custom.error.js';
import { getAstBusinessDate } from '../../workers/time-utils.js';
import { verifyTicketQr } from './ticket-evaluator.js';

export type CreditOffsetChoice = 'PAY_CASH' | 'OFFSET_DEBT_FIRST';

export interface ClaimTicketInput {
  organizationId: string;
  ticketId: string;
  actorUserId: string;
  qrPayload?: string;
  qrSecret: string;
  offsetChoice?: CreditOffsetChoice;
}

export interface ClaimTicketResult {
  ticket: {
    id: string;
    ticketCode: string;
    bancaId: string;
    status: TicketStatus;
    paidAmount: Prisma.Decimal;
    creditOffsetAmount: Prisma.Decimal;
    paidAt: Date | null;
    paidByUserId: string | null;
  };
  cashPayout: Prisma.Decimal;
  creditOffsetAmount: Prisma.Decimal;
  bancaCurrentCapital: Prisma.Decimal;
}

/**
 * Reclamo / Pago atómico de premio con `SELECT ... FOR UPDATE` en orden fijo:
 * `tickets` -> `bancas` -> `customers` (cero deadlocks).
 * - Exige estrictamente `TicketStatus.WINNER` (rechaza `PARTIAL` con `409 TICKET_HAS_PENDING_DRAWS`).
 * - Aplica `Banca.creditPrizeOffsetPolicy` usando `offsetChoice?: 'PAY_CASH' | 'OFFSET_DEBT_FIRST'`.
 * - Garantiza único desembolso con `CapitalMovement.idempotencyKey = "PRIZE_PAYOUT:<ticketId>"`.
 */
export async function claimTicket(
  prisma: PrismaClient,
  input: ClaimTicketInput,
): Promise<ClaimTicketResult> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();

    // 1) Row-lock en Ticket
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "tickets" WHERE "id" = ${input.ticketId} FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new NotFoundError('Ticket no encontrado', { code: 'TICKET_NOT_FOUND' });
    }

    const ticket = await tx.ticket.findFirst({
      where: { id: input.ticketId, organizationId: input.organizationId, deletedAt: null },
    });
    if (!ticket) {
      throw new NotFoundError('Ticket no encontrado', { code: 'TICKET_NOT_FOUND' });
    }

    if (ticket.status === TicketStatus.PAID || ticket.paidAt) {
      throw new ConflictError('Este ticket ya fue pagado', {
        code: 'TICKET_ALREADY_PAID',
        details: {
          ticketCode: ticket.ticketCode,
          paidAt: ticket.paidAt,
          paidAmount: new Prisma.Decimal(ticket.paidAmount).toString(),
          paidByUserId: ticket.paidByUserId,
        },
      });
    }

    if (ticket.status === TicketStatus.CANCELLED) {
      throw new ConflictError('El ticket fue anulado', {
        code: 'TICKET_CANCELLED',
        details: {
          ticketCode: ticket.ticketCode,
          cancelledAt: ticket.cancelledAt,
          cancelledReason: ticket.cancelledReason,
        },
      });
    }

    if (ticket.status === TicketStatus.EXPIRED || (ticket.expiresAt && ticket.expiresAt < now)) {
      throw new ConflictError('El ticket ha expirado', {
        code: 'TICKET_EXPIRED',
        details: { ticketCode: ticket.ticketCode, expiresAt: ticket.expiresAt },
      });
    }

    if (ticket.status === TicketStatus.PARTIAL) {
      throw new ConflictError('El ticket aún tiene sorteos pendientes por liquidar', {
        code: 'TICKET_HAS_PENDING_DRAWS',
        details: {
          ticketCode: ticket.ticketCode,
          status: ticket.status,
          currentWonAmount: new Prisma.Decimal(ticket.totalWonAmount).toString(),
        },
      });
    }

    if (ticket.status !== TicketStatus.WINNER) {
      throw new ConflictError('El ticket no es ganador', {
        code: 'TICKET_NOT_WINNER',
        details: { ticketCode: ticket.ticketCode, status: ticket.status },
      });
    }

    if (input.qrPayload) {
      const check = verifyTicketQr(input.qrPayload, input.qrSecret);
      if (!check.valid || input.qrPayload !== ticket.qrPayload) {
        throw new BadRequestError('Firma QR inválida o alterada', {
          code: 'INVALID_QR_SIGNATURE',
          details: { ticketCode: check.ticketCode ?? ticket.ticketCode },
        });
      }
    }

    const totalWon = new Prisma.Decimal(ticket.totalWonAmount);
    if (totalWon.lte(0)) {
      throw new ConflictError('El ticket no tiene premio pagable', {
        code: 'TICKET_ZERO_PRIZE',
        details: {
          ticketCode: ticket.ticketCode,
          status: ticket.status,
          totalWonAmount: totalWon.toString(),
        },
      });
    }

    // 2) Row-lock en Banca
    await tx.$queryRaw`SELECT "id" FROM "bancas" WHERE "id" = ${ticket.bancaId} FOR UPDATE`;
    const banca = await tx.banca.findUniqueOrThrow({ where: { id: ticket.bancaId } });

    // 3) Manejo de ticket CREDIT (orden de lock tickets -> bancas -> customers)
    let creditOffsetAmount = new Prisma.Decimal(0);
    if (ticket.paymentType === PaymentType.CREDIT && ticket.customerId) {
      const policy = banca.creditPrizeOffsetPolicy;

      if (policy === CreditPrizeOffsetPolicy.ASK_CASHIER && input.offsetChoice === undefined) {
        await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${ticket.customerId} FOR UPDATE`;
        const customer = await tx.customer.findUniqueOrThrow({ where: { id: ticket.customerId } });
        const currentBalance = new Prisma.Decimal(customer.currentBalance);
        if (currentBalance.gt(0)) {
          throw new UnprocessableEntityError(
            'Debe indicar si compensar la deuda del cliente o pagar en efectivo',
            {
              code: 'CREDIT_OFFSET_DECISION_REQUIRED',
              details: {
                ticketCode: ticket.ticketCode,
                customerId: ticket.customerId,
                currentBalance: currentBalance.toString(),
                totalWonAmount: totalWon.toString(),
                allowedChoices: ['PAY_CASH', 'OFFSET_DEBT_FIRST'],
              },
            },
          );
        }
      }

      const shouldOffset =
        policy === CreditPrizeOffsetPolicy.OFFSET_DEBT_FIRST ||
        (policy === CreditPrizeOffsetPolicy.ASK_CASHIER &&
          input.offsetChoice === 'OFFSET_DEBT_FIRST');

      if (shouldOffset) {
        await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${ticket.customerId} FOR UPDATE`;
        const customer = await tx.customer.findUniqueOrThrow({ where: { id: ticket.customerId } });
        const customerBefore = new Prisma.Decimal(customer.currentBalance);
        if (customerBefore.gt(0)) {
          creditOffsetAmount = Prisma.Decimal.min(totalWon, customerBefore).toDecimalPlaces(2);
          const customerAfter = customerBefore.sub(creditOffsetAmount).toDecimalPlaces(2);
          await tx.customer.update({
            where: { id: customer.id },
            data: { currentBalance: customerAfter },
          });
          await tx.customerPayment.create({
            data: {
              organizationId: input.organizationId,
              bancaId: ticket.bancaId,
              customerId: customer.id,
              ticketId: ticket.id,
              amount: creditOffsetAmount,
              method: CustomerPaymentMethod.PRIZE_OFFSET,
              balanceBefore: customerBefore,
              balanceAfter: customerAfter,
              receivedByUserId: input.actorUserId,
              clientLocalId: `PRIZE_OFFSET:${ticket.id}`,
              notes: `Compensación premio ticket ${ticket.ticketCode}`,
            },
          });
        }
      }
    }

    const cashPayout = totalWon.sub(creditOffsetAmount).toDecimalPlaces(2);
    const balanceBefore = new Prisma.Decimal(banca.currentCapital);
    if (cashPayout.gt(0) && !banca.allowNegativeCapital && balanceBefore.lt(cashPayout)) {
      throw new ConflictError('Capital insuficiente en banca para pagar el premio', {
        code: 'INSUFFICIENT_CAPITAL',
        details: {
          bancaId: banca.id,
          currentCapital: balanceBefore.toString(),
          requiredAmount: cashPayout.toString(),
          shortfall: cashPayout.sub(balanceBefore).toString(),
        },
      });
    }

    const updatedTicket = await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        status: TicketStatus.PAID,
        paidAmount: cashPayout,
        creditOffsetAmount,
        paidAt: now,
        paidByUserId: input.actorUserId,
      },
    });

    let balanceAfter = balanceBefore;
    if (cashPayout.gt(0)) {
      balanceAfter = balanceBefore.sub(cashPayout).toDecimalPlaces(2);
      await tx.banca.update({
        where: { id: banca.id },
        data: { currentCapital: balanceAfter },
      });
      await tx.capitalMovement.create({
        data: {
          organizationId: input.organizationId,
          bancaId: banca.id,
          type: CapitalMovementType.PRIZE_PAYOUT,
          direction: MovementDirection.DEBIT,
          amount: cashPayout,
          signedDelta: cashPayout.neg(),
          balanceBefore,
          balanceAfter,
          referenceType: CapitalReferenceType.TICKET,
          referenceId: ticket.id,
          idempotencyKey: `PRIZE_PAYOUT:${ticket.id}`,
          businessDate: getAstBusinessDate(now),
          description: `Pago premio ticket ${ticket.ticketCode}`,
          createdByUserId: input.actorUserId,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        organizationId: input.organizationId,
        userId: input.actorUserId,
        action: 'TICKET_CLAIMED',
        entity: 'Ticket',
        entityId: ticket.id,
        newValues: {
          cashPayout: cashPayout.toString(),
          creditOffsetAmount: creditOffsetAmount.toString(),
          offsetChoice: input.offsetChoice ?? null,
        },
      },
    });

    return {
      ticket: updatedTicket,
      cashPayout,
      creditOffsetAmount,
      bancaCurrentCapital: balanceAfter,
    };
  });
}
