import {
  CapitalMovementType,
  CapitalReferenceType,
  CustomerPaymentMethod,
  CustomerSource,
  MovementDirection,
  PaymentType,
  Prisma,
  TicketStatus,
  type Customer,
  type CustomerPayment,
} from '@prisma/client';
import { prisma } from '../../config/database.js';
import { ZONA_HORARIA_NEGOCIO } from '../../config/zona-horaria.js';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} from '../../shared/errors/custom.error.js';
import { buildPaginationMeta } from '../../shared/responses/api.response.js';
import type { AuthenticatedUser } from '../../shared/types/express.js';
import { assertBancaAccess, type RequestActor } from '../bancas/bancas.service.js';
import type {
  CreateCustomerInput,
  CreateCustomerPaymentInput,
  CustomerStatementQuery,
  ImportContactsInput,
  ListCustomersQuery,
  UpdateCustomerInput,
} from './customers.schema.js';

/**
 * Normaliza teléfonos de República Dominicana a formato E.164 (+1809/+1829/+1849).
 * Si el teléfono corresponde a otro país con prefijo E.164 válido (+...), lo conserva normalizado.
 */
export function normalizeDominicanPhone(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hasLeadingPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('00') && digits.length > 10) {
    digits = digits.slice(2);
  }

  // 10 dígitos RD: 809xxxxxxx, 829xxxxxxx, 849xxxxxxx
  if (/^(809|829|849)\d{7}$/.test(digits)) {
    return `+1${digits}`;
  }

  // 11 dígitos RD con código país 1: 1809xxxxxxx, 1829xxxxxxx, 1849xxxxxxx
  if (/^1(809|829|849)\d{7}$/.test(digits)) {
    return `+${digits}`;
  }

  // Otros formatos E.164 internacionales válidos
  if (hasLeadingPlus && /^[1-9]\d{7,14}$/.test(digits)) {
    return `+${digits}`;
  }

  if (/^1\d{10}$/.test(digits)) {
    return `+${digits}`;
  }

  if (digits.length >= 7 && digits.length <= 15) {
    return `+${digits}`;
  }

  return null;
}

function getTodayBusinessDateRD(): Date {
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HORARIA_NEGOCIO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return new Date(`${dateStr}T00:00:00.000Z`);
}

function serializeCustomer(c: Customer) {
  return {
    ...c,
    creditLimit: c.creditLimit?.toFixed(2) ?? null,
    currentBalance: c.currentBalance.toFixed(2),
  };
}

function serializePayment(p: CustomerPayment) {
  return {
    ...p,
    amount: p.amount.toFixed(2),
    balanceBefore: p.balanceBefore.toFixed(2),
    balanceAfter: p.balanceAfter.toFixed(2),
  };
}

interface LockedBancaCapitalRow {
  id: string;
  currentCapital: Prisma.Decimal | string;
}

interface LockedCustomerBalanceRow {
  id: string;
  currentBalance: Prisma.Decimal | string;
}

export class CustomersService {
  async listCustomers(user: AuthenticatedUser, query: ListCustomersQuery) {
    if (!user.organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const normalizedSearchPhone = query.search ? normalizeDominicanPhone(query.search) : null;

    const where: Prisma.CustomerWhereInput = {
      organizationId: user.organizationId,
      deletedAt: null,
      ...(query.bancaId ? { bancaId: query.bancaId } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.hasDebt === true ? { currentBalance: { gt: 0 } } : {}),
      ...(query.hasDebt === false ? { currentBalance: { lte: 0 } } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { phone: { contains: query.search, mode: 'insensitive' } },
              ...(normalizedSearchPhone
                ? [{ phoneNormalized: { contains: normalizedSearchPhone } }]
                : []),
            ],
          }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;

    const [totalItems, customers] = await Promise.all([
      prisma.customer.count({ where }),
      prisma.customer.findMany({
        where,
        orderBy: [{ currentBalance: 'desc' }, { name: 'asc' }],
        skip,
        take: query.limit,
        include: {
          banca: { select: { id: true, code: true, name: true } },
        },
      }),
    ]);

    return {
      data: customers.map((c) => ({
        ...serializeCustomer(c),
        banca: c.banca,
      })),
      meta: buildPaginationMeta(query.page, query.limit, totalItems),
    };
  }

  async getCustomerById(user: AuthenticatedUser, customerId: string) {
    if (!user.organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const customer = await prisma.customer.findFirst({
      where: {
        id: customerId,
        organizationId: user.organizationId,
        deletedAt: null,
      },
      include: {
        banca: { select: { id: true, code: true, name: true } },
        _count: {
          select: {
            tickets: { where: { deletedAt: null } },
            payments: true,
          },
        },
      },
    });

    if (!customer) {
      throw new NotFoundError('Cliente no encontrado.');
    }

    return {
      ...serializeCustomer(customer),
      banca: customer.banca,
      _count: customer._count,
    };
  }

  async createCustomer(input: CreateCustomerInput, actor: RequestActor) {
    const organizationId = actor.user.organizationId;
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    // Idempotencia estricta offline-first
    if (input.clientLocalId) {
      const existingByLocalId = await prisma.customer.findUnique({
        where: {
          organizationId_clientLocalId: {
            organizationId,
            clientLocalId: input.clientLocalId,
          },
        },
      });
      if (existingByLocalId) {
        return {
          duplicate: true,
          customer: serializeCustomer(existingByLocalId),
        };
      }
    }

    if (input.bancaId) {
      await assertBancaAccess(actor.user, input.bancaId);
    }

    const phoneNormalized = normalizeDominicanPhone(input.phone);

    if (phoneNormalized) {
      const existingPhone = await prisma.customer.findFirst({
        where: {
          organizationId,
          phoneNormalized,
          deletedAt: null,
        },
        select: { id: true, name: true },
      });
      if (existingPhone) {
        throw new ConflictError(
          `Ya existe un cliente activo registrado con el teléfono ${phoneNormalized}.`,
          {
            details: {
              existingCustomerId: existingPhone.id,
              existingCustomerName: existingPhone.name,
              phoneNormalized,
            },
          },
        );
      }
    }

    try {
      const created = await prisma.$transaction(async (tx) => {
        const customer = await tx.customer.create({
          data: {
            organizationId,
            bancaId: input.bancaId ?? null,
            name: input.name,
            phone: input.phone ?? null,
            phoneNormalized,
            contactId: input.contactId ?? null,
            source: CustomerSource.MANUAL,
            creditLimit:
              input.creditLimit != null ? new Prisma.Decimal(input.creditLimit) : null,
            clientLocalId: input.clientLocalId ?? null,
            notes: input.notes ?? null,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId,
            userId: actor.user.id,
            action: 'CREATE',
            entity: 'Customer',
            entityId: customer.id,
            newValues: {
              name: customer.name,
              phoneNormalized: customer.phoneNormalized,
              creditLimit: customer.creditLimit?.toFixed(2) ?? null,
            },
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });

        return customer;
      });

      return {
        duplicate: false,
        customer: serializeCustomer(created),
      };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        input.clientLocalId
      ) {
        const raced = await prisma.customer.findUnique({
          where: {
            organizationId_clientLocalId: {
              organizationId,
              clientLocalId: input.clientLocalId,
            },
          },
        });
        if (raced) {
          return {
            duplicate: true,
            customer: serializeCustomer(raced),
          };
        }
      }
      throw err;
    }
  }

  async updateCustomer(
    customerId: string,
    input: UpdateCustomerInput,
    actor: RequestActor,
  ) {
    const organizationId = actor.user.organizationId;
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const existing = await prisma.customer.findFirst({
      where: { id: customerId, organizationId, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundError('Cliente no encontrado.');
    }

    if (input.bancaId) {
      await assertBancaAccess(actor.user, input.bancaId);
    }

    const nextPhoneNormalized =
      input.phone !== undefined ? normalizeDominicanPhone(input.phone) : existing.phoneNormalized;

    if (nextPhoneNormalized && nextPhoneNormalized !== existing.phoneNormalized) {
      const collision = await prisma.customer.findFirst({
        where: {
          organizationId,
          phoneNormalized: nextPhoneNormalized,
          deletedAt: null,
          id: { not: customerId },
        },
        select: { id: true, name: true },
      });
      if (collision) {
        throw new ConflictError(
          `Otro cliente activo ya utiliza el teléfono ${nextPhoneNormalized}.`,
          {
            details: {
              existingCustomerId: collision.id,
              phoneNormalized: nextPhoneNormalized,
            },
          },
        );
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.update({
        where: { id: customerId },
        data: {
          ...(input.bancaId !== undefined ? { bancaId: input.bancaId } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.phone !== undefined
            ? { phone: input.phone, phoneNormalized: nextPhoneNormalized }
            : {}),
          ...(input.creditLimit !== undefined
            ? {
                creditLimit:
                  input.creditLimit != null ? new Prisma.Decimal(input.creditLimit) : null,
              }
            : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          userId: actor.user.id,
          action: 'UPDATE',
          entity: 'Customer',
          entityId: customerId,
          previousValues: {
            name: existing.name,
            phoneNormalized: existing.phoneNormalized,
            creditLimit: existing.creditLimit?.toFixed(2) ?? null,
            isActive: existing.isActive,
          },
          newValues: {
            name: customer.name,
            phoneNormalized: customer.phoneNormalized,
            creditLimit: customer.creditLimit?.toFixed(2) ?? null,
            isActive: customer.isActive,
          },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return customer;
    });

    return serializeCustomer(updated);
  }

  async deleteCustomer(customerId: string, actor: RequestActor) {
    const organizationId = actor.user.organizationId;
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const existing = await prisma.customer.findFirst({
      where: { id: customerId, organizationId, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundError('Cliente no encontrado.');
    }

    if (existing.currentBalance.gt(0)) {
      throw new ConflictError(
        'No puedes eliminar un cliente que mantiene saldo fiado pendiente por cobrar.',
        {
          details: {
            customerId,
            currentBalance: existing.currentBalance.toFixed(2),
          },
        },
      );
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.customer.update({
        where: { id: customerId },
        data: {
          isActive: false,
          deletedAt: now,
          deletedBy: actor.user.id,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          userId: actor.user.id,
          action: 'DELETE',
          entity: 'Customer',
          entityId: customerId,
          previousValues: { name: existing.name, phoneNormalized: existing.phoneNormalized },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
    });

    return { id: customerId, deleted: true };
  }

  async importContacts(input: ImportContactsInput, actor: RequestActor) {
    const organizationId = actor.user.organizationId;
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    if (input.bancaId) {
      await assertBancaAccess(actor.user, input.bancaId);
    }

    const existingCustomers = await prisma.customer.findMany({
      where: { organizationId, deletedAt: null },
      select: { id: true, phoneNormalized: true, contactId: true },
    });

    const knownPhones = new Set<string>(
      existingCustomers
        .map((c) => c.phoneNormalized)
        .filter((p): p is string => Boolean(p)),
    );
    const knownContactIds = new Set<string>(
      existingCustomers
        .map((c) => c.contactId)
        .filter((cid): cid is string => Boolean(cid)),
    );

    const toCreate: Prisma.CustomerCreateManyInput[] = [];
    const duplicates: Array<{ name: string; phone?: string | null; reason: string }> = [];

    for (const contact of input.contacts) {
      const phoneNormalized = normalizeDominicanPhone(contact.phone);

      if (contact.contactId && knownContactIds.has(contact.contactId)) {
        duplicates.push({
          name: contact.name,
          phone: contact.phone,
          reason: 'DUPLICATE_CONTACT_ID',
        });
        continue;
      }

      if (phoneNormalized && knownPhones.has(phoneNormalized)) {
        duplicates.push({
          name: contact.name,
          phone: contact.phone,
          reason: 'DUPLICATE_PHONE',
        });
        continue;
      }

      if (phoneNormalized) knownPhones.add(phoneNormalized);
      if (contact.contactId) knownContactIds.add(contact.contactId);

      toCreate.push({
        organizationId,
        bancaId: input.bancaId ?? null,
        name: contact.name,
        phone: contact.phone ?? null,
        phoneNormalized,
        contactId: contact.contactId ?? null,
        source: CustomerSource.CONTACTS_IMPORT,
        creditLimit:
          contact.creditLimit != null ? new Prisma.Decimal(contact.creditLimit) : null,
        notes: contact.notes ?? null,
      });
    }

    let imported: Customer[] = [];
    if (toCreate.length > 0) {
      imported = await prisma.$transaction(async (tx) => {
        const createdRows = await tx.customer.createManyAndReturn({
          data: toCreate,
          skipDuplicates: true,
        });

        await tx.auditLog.create({
          data: {
            organizationId,
            userId: actor.user.id,
            action: 'CUSTOMERS_IMPORTED',
            entity: 'Customer',
            metadata: {
              importedCount: createdRows.length,
              skippedCount: duplicates.length,
              bancaId: input.bancaId ?? null,
            },
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });

        return createdRows;
      });
    }

    return {
      importedCount: imported.length,
      skippedCount: duplicates.length,
      duplicates,
      imported: imported.map(serializeCustomer),
    };
  }

  async createPayment(
    customerId: string,
    input: CreateCustomerPaymentInput,
    actor: RequestActor,
  ) {
    const organizationId = actor.user.organizationId;
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    // Verificar acceso a la banca antes de bloquear filas
    await assertBancaAccess(actor.user, input.bancaId);

    // Idempotencia estricta offline-first
    if (input.clientLocalId) {
      const existing = await prisma.customerPayment.findUnique({
        where: {
          organizationId_clientLocalId: {
            organizationId,
            clientLocalId: input.clientLocalId,
          },
        },
        include: {
          customer: { select: { currentBalance: true } },
          banca: { select: { currentCapital: true } },
        },
      });
      if (existing) {
        return {
          duplicate: true,
          payment: serializePayment(existing),
          customerCurrentBalance: existing.customer.currentBalance.toFixed(2),
          bancaCurrentCapital: existing.banca.currentCapital.toFixed(2),
        };
      }
    }

    const amountDec = new Prisma.Decimal(input.amount);
    const businessDate = getTodayBusinessDateRD();

    const result = await prisma.$transaction(
      async (tx) => {
        // Orden de lock consistente con tickets.claim: Banca -> Customer (evita deadlocks)
        const bancaRows = await tx.$queryRaw<LockedBancaCapitalRow[]>`
          SELECT id, "currentCapital"
          FROM bancas
          WHERE id = ${input.bancaId}
            AND "organizationId" = ${organizationId}
            AND "deletedAt" IS NULL
          FOR UPDATE
        `;
        const lockedBanca = bancaRows[0];
        if (!lockedBanca) {
          throw new NotFoundError('Banca no encontrada.');
        }

        const customerRows = await tx.$queryRaw<LockedCustomerBalanceRow[]>`
          SELECT id, "currentBalance"
          FROM customers
          WHERE id = ${customerId}
            AND "organizationId" = ${organizationId}
            AND "deletedAt" IS NULL
          FOR UPDATE
        `;
        const lockedCustomer = customerRows[0];
        if (!lockedCustomer) {
          throw new NotFoundError('Cliente no encontrado.');
        }

        if (input.ticketId) {
          const ticket = await tx.ticket.findFirst({
            where: {
              id: input.ticketId,
              organizationId,
              customerId,
              deletedAt: null,
            },
            select: { id: true },
          });
          if (!ticket) {
            throw new NotFoundError('El ticket indicado no pertenece a este cliente.');
          }
        }

        const balanceBefore = new Prisma.Decimal(lockedCustomer.currentBalance.toString());
        if (balanceBefore.lte(0)) {
          throw new ConflictError('El cliente no tiene saldo fiado pendiente.', {
            details: { customerId, currentBalance: balanceBefore.toFixed(2) },
          });
        }

        if (amountDec.gt(balanceBefore)) {
          throw new BadRequestError(
            `El monto del abono (${amountDec.toFixed(2)}) excede el saldo pendiente del cliente (${balanceBefore.toFixed(2)}).`,
            {
              details: {
                customerId,
                currentBalance: balanceBefore.toFixed(2),
                attemptedAmount: amountDec.toFixed(2),
              },
            },
          );
        }

        const balanceAfter = balanceBefore.minus(amountDec);
        const capitalBefore = new Prisma.Decimal(lockedBanca.currentCapital.toString());
        const capitalAfter = capitalBefore.plus(amountDec);

        await tx.customer.update({
          where: { id: customerId },
          data: { currentBalance: balanceAfter },
        });

        await tx.banca.update({
          where: { id: input.bancaId },
          data: { currentCapital: capitalAfter },
        });

        const payment = await tx.customerPayment.create({
          data: {
            organizationId,
            bancaId: input.bancaId,
            customerId,
            ticketId: input.ticketId ?? null,
            amount: amountDec,
            method: input.method,
            balanceBefore,
            balanceAfter,
            receivedByUserId: actor.user.id,
            clientLocalId: input.clientLocalId ?? null,
            reference: input.reference ?? null,
            notes: input.notes ?? null,
          },
        });

        await tx.capitalMovement.create({
          data: {
            organizationId,
            bancaId: input.bancaId,
            type: CapitalMovementType.CREDIT_PAYMENT,
            direction: MovementDirection.CREDIT,
            amount: amountDec,
            signedDelta: amountDec,
            balanceBefore: capitalBefore,
            balanceAfter: capitalAfter,
            referenceType: CapitalReferenceType.CUSTOMER_PAYMENT,
            referenceId: payment.id,
            idempotencyKey: `CREDIT_PAYMENT:${payment.id}`,
            businessDate,
            description: `Abono de fiado (${input.method})`,
            createdByUserId: actor.user.id,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId,
            userId: actor.user.id,
            action: 'CUSTOMER_PAYMENT',
            entity: 'CustomerPayment',
            entityId: payment.id,
            newValues: {
              customerId,
              bancaId: input.bancaId,
              amount: amountDec.toFixed(2),
              method: input.method,
              balanceBefore: balanceBefore.toFixed(2),
              balanceAfter: balanceAfter.toFixed(2),
            },
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });

        return {
          duplicate: false,
          payment: serializePayment(payment),
          customerCurrentBalance: balanceAfter.toFixed(2),
          bancaCurrentCapital: capitalAfter.toFixed(2),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 },
    );

    return result;
  }

  async getStatement(
    user: AuthenticatedUser,
    customerId: string,
    query: CustomerStatementQuery,
  ) {
    if (!user.organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const customer = await prisma.customer.findFirst({
      where: {
        id: customerId,
        organizationId: user.organizationId,
        deletedAt: null,
      },
    });

    if (!customer) {
      throw new NotFoundError('Cliente no encontrado.');
    }

    const createdAtFilter: Prisma.DateTimeFilter | undefined =
      query.fromDate || query.toDate
        ? {
            ...(query.fromDate ? { gte: new Date(`${query.fromDate}T00:00:00.000-04:00`) } : {}),
            ...(query.toDate
              ? {
                  lt: new Date(
                    new Date(`${query.toDate}T00:00:00.000-04:00`).getTime() +
                      24 * 60 * 60 * 1000,
                  ),
                }
              : {}),
          }
        : undefined;

    const [creditTickets, payments] = await Promise.all([
      prisma.ticket.findMany({
        where: {
          organizationId: user.organizationId,
          customerId,
          paymentType: PaymentType.CREDIT,
          status: { not: TicketStatus.CANCELLED },
          deletedAt: null,
          ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        select: {
          id: true,
          ticketCode: true,
          bancaId: true,
          status: true,
          totalAmount: true,
          totalWonAmount: true,
          creditOffsetAmount: true,
          createdAt: true,
          banca: { select: { id: true, code: true, name: true } },
        },
      }),
      prisma.customerPayment.findMany({
        where: {
          organizationId: user.organizationId,
          customerId,
          ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        include: {
          banca: { select: { id: true, code: true, name: true } },
          receivedByUser: { select: { id: true, fullName: true } },
        },
      }),
    ]);

    let totalCreditTickets = new Prisma.Decimal(0);
    let totalPayments = new Prisma.Decimal(0);
    let totalPrizeOffsets = new Prisma.Decimal(0);

    const ticketEntries = creditTickets.map((t) => {
      totalCreditTickets = totalCreditTickets.plus(t.totalAmount);
      return {
        entryType: 'CREDIT_TICKET' as const,
        id: t.id,
        date: t.createdAt,
        banca: t.banca,
        reference: t.ticketCode,
        status: t.status,
        amount: t.totalAmount.toFixed(2),
        signedDelta: t.totalAmount.toFixed(2),
        notes: null as string | null,
      };
    });

    const paymentEntries = payments.map((p) => {
      if (p.method === CustomerPaymentMethod.PRIZE_OFFSET) {
        totalPrizeOffsets = totalPrizeOffsets.plus(p.amount);
      } else {
        totalPayments = totalPayments.plus(p.amount);
      }
      return {
        entryType:
          p.method === CustomerPaymentMethod.PRIZE_OFFSET
            ? ('PRIZE_OFFSET' as const)
            : ('PAYMENT' as const),
        id: p.id,
        date: p.createdAt,
        banca: p.banca,
        reference: p.reference ?? p.ticketId,
        method: p.method,
        amount: p.amount.toFixed(2),
        signedDelta: p.amount.negated().toFixed(2),
        balanceBefore: p.balanceBefore.toFixed(2),
        balanceAfter: p.balanceAfter.toFixed(2),
        receiptSharedAt: p.receiptSharedAt,
        receivedByUser: p.receivedByUser,
        notes: p.notes,
      };
    });

    const entries = [...ticketEntries, ...paymentEntries]
      .sort((a, b) => b.date.getTime() - a.date.getTime())
      .slice(0, query.limit);

    return {
      customer: serializeCustomer(customer),
      summary: {
        currentBalance: customer.currentBalance.toFixed(2),
        creditLimit: customer.creditLimit?.toFixed(2) ?? null,
        totalCreditTickets: totalCreditTickets.toFixed(2),
        totalPayments: totalPayments.toFixed(2),
        totalPrizeOffsets: totalPrizeOffsets.toFixed(2),
      },
      entries,
    };
  }

  async markPaymentReceiptShared(
    customerId: string,
    paymentId: string,
    actor: RequestActor,
  ) {
    const organizationId = actor.user.organizationId;
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const existing = await prisma.customerPayment.findFirst({
      where: {
        id: paymentId,
        customerId,
        organizationId,
      },
    });

    if (!existing) {
      throw new NotFoundError('Abono de cliente no encontrado.');
    }

    const now = new Date();
    const updated = await prisma.customerPayment.update({
      where: { id: paymentId },
      data: { receiptSharedAt: now },
    });

    return serializePayment(updated);
  }
}

export const customersService = new CustomersService();
