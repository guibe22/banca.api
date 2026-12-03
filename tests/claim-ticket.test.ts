import { describe, expect, it, vi } from 'vitest';
import {
  CapitalMovementType,
  CreditPrizeOffsetPolicy,
  CustomerPaymentMethod,
  MovementDirection,
  PaymentType,
  Prisma,
  type PrismaClient,
  TicketStatus,
} from '@prisma/client';
import { claimTicket } from '../src/modules/tickets/claim-ticket.service.js';
import { signTicketQr } from '../src/modules/tickets/ticket-evaluator.js';
import { AppError } from '../src/shared/errors/custom.error.js';

const QR_SECRET = 'vitest-claim-ticket-qr-secret-32chars-long';

interface MockScenario {
  ticket: Record<string, unknown> | null;
  banca?: Record<string, unknown>;
  customer?: Record<string, unknown>;
}

function createMockPrisma(scenario: MockScenario) {
  const lockOrder: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('"tickets"')) {
        lockOrder.push('tickets');
        return scenario.ticket ? [{ id: scenario.ticket.id }] : [];
      }
      if (sql.includes('"bancas"')) {
        lockOrder.push('bancas');
        return scenario.banca ? [{ id: scenario.banca.id }] : [];
      }
      if (sql.includes('"customers"')) {
        lockOrder.push('customers');
        return scenario.customer ? [{ id: scenario.customer.id }] : [];
      }
      return [];
    }),
    ticket: {
      findFirst: vi.fn(async () => scenario.ticket),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...scenario.ticket,
        ...data,
      })),
    },
    banca: {
      findUniqueOrThrow: vi.fn(async () => scenario.banca),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...scenario.banca,
        ...data,
      })),
    },
    customer: {
      findUniqueOrThrow: vi.fn(async () => scenario.customer),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...scenario.customer,
        ...data,
      })),
    },
    customerPayment: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cp-1', ...data })),
    },
    capitalMovement: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cm-1', ...data })),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'al-1', ...data })),
    },
  };

  const prisma = {
    $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
  } as unknown as PrismaClient;

  return { prisma, tx, lockOrder };
}

function makeWinnerTicket(overrides: Record<string, unknown> = {}) {
  const signed = signTicketQr('BNK-7X4K-9M2P', 10000, 1764768000, QR_SECRET);
  return {
    id: 'ticket-1',
    organizationId: 'org-1',
    bancaId: 'banca-1',
    customerId: null,
    ticketCode: 'BNK-7X4K-9M2P',
    qrPayload: signed.qrPayload,
    qrSignature: signed.qrSignature,
    status: TicketStatus.WINNER,
    paymentType: PaymentType.CASH,
    totalWonAmount: new Prisma.Decimal('6000.00'),
    paidAmount: new Prisma.Decimal('0.00'),
    creditOffsetAmount: new Prisma.Decimal('0.00'),
    paidAt: null,
    paidByUserId: null,
    cancelledAt: null,
    cancelledReason: null,
    expiresAt: new Date(Date.now() + 86_400_000 * 30),
    ...overrides,
  };
}

function makeBanca(overrides: Record<string, unknown> = {}) {
  return {
    id: 'banca-1',
    organizationId: 'org-1',
    currentCapital: new Prisma.Decimal('20000.00'),
    allowNegativeCapital: false,
    creditPrizeOffsetPolicy: CreditPrizeOffsetPolicy.ASK_CASHIER,
    ...overrides,
  };
}

describe('claimTicket (reclamo atómico)', () => {
  it('rechaza con 409 TICKET_ALREADY_PAID si el ticket ya fue pagado', async () => {
    const { prisma } = createMockPrisma({
      ticket: makeWinnerTicket({
        status: TicketStatus.PAID,
        paidAt: new Date(),
        paidAmount: new Prisma.Decimal('6000.00'),
      }),
      banca: makeBanca(),
    });

    await expect(
      claimTicket(prisma, {
        organizationId: 'org-1',
        ticketId: 'ticket-1',
        actorUserId: 'user-1',
        qrSecret: QR_SECRET,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'TICKET_ALREADY_PAID',
    });
  });

  it('rechaza con 409 TICKET_HAS_PENDING_DRAWS si el ticket está en PARTIAL', async () => {
    const { prisma } = createMockPrisma({
      ticket: makeWinnerTicket({ status: TicketStatus.PARTIAL }),
      banca: makeBanca(),
    });

    await expect(
      claimTicket(prisma, {
        organizationId: 'org-1',
        ticketId: 'ticket-1',
        actorUserId: 'user-1',
        qrSecret: QR_SECRET,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'TICKET_HAS_PENDING_DRAWS',
    });
  });

  it('rechaza con 400 INVALID_QR_SIGNATURE si el QR fue alterado', async () => {
    const ticket = makeWinnerTicket();
    const { prisma } = createMockPrisma({ ticket, banca: makeBanca() });

    await expect(
      claimTicket(prisma, {
        organizationId: 'org-1',
        ticketId: 'ticket-1',
        actorUserId: 'user-1',
        qrPayload: String(ticket.qrPayload).replace('|10000|', '|99999|'),
        qrSecret: QR_SECRET,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_QR_SIGNATURE',
    });
  });

  it('rechaza con 422 CREDIT_OFFSET_DECISION_REQUIRED cuando es fiado + ASK_CASHIER + deuda > 0 sin offsetChoice', async () => {
    const { prisma, lockOrder } = createMockPrisma({
      ticket: makeWinnerTicket({ paymentType: PaymentType.CREDIT, customerId: 'cust-1' }),
      banca: makeBanca({ creditPrizeOffsetPolicy: CreditPrizeOffsetPolicy.ASK_CASHIER }),
      customer: { id: 'cust-1', currentBalance: new Prisma.Decimal('1500.00') },
    });

    try {
      await claimTicket(prisma, {
        organizationId: 'org-1',
        ticketId: 'ticket-1',
        actorUserId: 'user-1',
        qrSecret: QR_SECRET,
      });
      expect.unreachable('Debió lanzar CREDIT_OFFSET_DECISION_REQUIRED');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.statusCode).toBe(422);
      expect(appErr.code).toBe('CREDIT_OFFSET_DECISION_REQUIRED');
      expect(appErr.details?.allowedChoices).toEqual(['PAY_CASH', 'OFFSET_DEBT_FIRST']);
      expect(lockOrder).toEqual(['tickets', 'bancas', 'customers']);
    }
  });

  it('rechaza con 409 INSUFFICIENT_CAPITAL si la banca no tiene fondos y allowNegativeCapital=false', async () => {
    const { prisma } = createMockPrisma({
      ticket: makeWinnerTicket({ totalWonAmount: new Prisma.Decimal('6000.00') }),
      banca: makeBanca({ currentCapital: new Prisma.Decimal('1000.00'), allowNegativeCapital: false }),
    });

    await expect(
      claimTicket(prisma, {
        organizationId: 'org-1',
        ticketId: 'ticket-1',
        actorUserId: 'user-1',
        qrSecret: QR_SECRET,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INSUFFICIENT_CAPITAL',
    });
  });

  it('ejecuta pago feliz en efectivo con idempotencyKey PRIZE_PAYOUT:<ticketId> y orden de locks correcto', async () => {
    const ticket = makeWinnerTicket({ totalWonAmount: new Prisma.Decimal('6000.00') });
    const { prisma, tx, lockOrder } = createMockPrisma({
      ticket,
      banca: makeBanca({ currentCapital: new Prisma.Decimal('20000.00') }),
    });

    const res = await claimTicket(prisma, {
      organizationId: 'org-1',
      ticketId: 'ticket-1',
      actorUserId: 'cashier-1',
      qrPayload: String(ticket.qrPayload),
      qrSecret: QR_SECRET,
    });

    expect(lockOrder).toEqual(['tickets', 'bancas']);
    expect(res.ticket.status).toBe(TicketStatus.PAID);
    expect(res.cashPayout.toFixed(2)).toBe('6000.00');
    expect(res.creditOffsetAmount.toFixed(2)).toBe('0.00');
    expect(res.bancaCurrentCapital.toFixed(2)).toBe('14000.00');

    expect(tx.capitalMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: CapitalMovementType.PRIZE_PAYOUT,
          direction: MovementDirection.DEBIT,
          idempotencyKey: 'PRIZE_PAYOUT:ticket-1',
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('compensa deuda fiada primero con offsetChoice="OFFSET_DEBT_FIRST" y paga el remanente en efectivo', async () => {
    const ticket = makeWinnerTicket({
      paymentType: PaymentType.CREDIT,
      customerId: 'cust-1',
      totalWonAmount: new Prisma.Decimal('6000.00'),
    });
    const { prisma, tx, lockOrder } = createMockPrisma({
      ticket,
      banca: makeBanca({
        currentCapital: new Prisma.Decimal('20000.00'),
        creditPrizeOffsetPolicy: CreditPrizeOffsetPolicy.ASK_CASHIER,
      }),
      customer: { id: 'cust-1', currentBalance: new Prisma.Decimal('1500.00') },
    });

    const res = await claimTicket(prisma, {
      organizationId: 'org-1',
      ticketId: 'ticket-1',
      actorUserId: 'cashier-1',
      qrSecret: QR_SECRET,
      offsetChoice: 'OFFSET_DEBT_FIRST',
    });

    expect(lockOrder).toEqual(['tickets', 'bancas', 'customers']);
    expect(res.creditOffsetAmount.toFixed(2)).toBe('1500.00');
    expect(res.cashPayout.toFixed(2)).toBe('4500.00');
    expect(res.bancaCurrentCapital.toFixed(2)).toBe('15500.00');

    expect(tx.customer.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { currentBalance: new Prisma.Decimal('0.00') },
    });
    expect(tx.customerPayment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          method: CustomerPaymentMethod.PRIZE_OFFSET,
          clientLocalId: 'PRIZE_OFFSET:ticket-1',
          amount: new Prisma.Decimal('1500.00'),
        }),
      }),
    );
    expect(tx.capitalMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amount: new Prisma.Decimal('4500.00'),
          idempotencyKey: 'PRIZE_PAYOUT:ticket-1',
        }),
      }),
    );
  });

  it('paga 100% en efectivo cuando el cajero elige offsetChoice="PAY_CASH"', async () => {
    const ticket = makeWinnerTicket({
      paymentType: PaymentType.CREDIT,
      customerId: 'cust-1',
      totalWonAmount: new Prisma.Decimal('6000.00'),
    });
    const { prisma, tx } = createMockPrisma({
      ticket,
      banca: makeBanca({
        currentCapital: new Prisma.Decimal('20000.00'),
        creditPrizeOffsetPolicy: CreditPrizeOffsetPolicy.ASK_CASHIER,
      }),
      customer: { id: 'cust-1', currentBalance: new Prisma.Decimal('1500.00') },
    });

    const res = await claimTicket(prisma, {
      organizationId: 'org-1',
      ticketId: 'ticket-1',
      actorUserId: 'cashier-1',
      qrSecret: QR_SECRET,
      offsetChoice: 'PAY_CASH',
    });

    expect(res.creditOffsetAmount.toFixed(2)).toBe('0.00');
    expect(res.cashPayout.toFixed(2)).toBe('6000.00');
    expect(tx.customerPayment.create).not.toHaveBeenCalled();
  });
});
