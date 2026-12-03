import { BetType, PaymentType, TicketStatus } from '@prisma/client';
import { z } from 'zod';

const ballSchema = z
  .string()
  .trim()
  .regex(/^\d{2}$/, 'Cada número debe ser un string de exactamente 2 dígitos ("00"-"99").');

const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe tener formato YYYY-MM-DD.');

export const createTicketItemSchema = z
  .object({
    drawId: z.string().uuid(),
    secondaryDrawId: z.string().uuid().optional().nullable(),
    drawDate: dateOnlySchema.optional(),
    betType: z.nativeEnum(BetType),
    numbers: z.array(ballSchema).min(1).max(3),
    betAmount: z.coerce.number().positive('El monto apostado debe ser mayor a 0.').max(1_000_000),
  })
  .superRefine((val, ctx) => {
    if (val.betType === BetType.QUINIELA && val.numbers.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numbers'],
        message: 'QUINIELA requiere exactamente 1 número de 2 dígitos.',
      });
    }
    if ((val.betType === BetType.PALE || val.betType === BetType.SUPER_PALE) && val.numbers.length !== 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numbers'],
        message: `${val.betType} requiere exactamente 2 números de 2 dígitos.`,
      });
    }
    if (val.betType === BetType.TRIPLETA && val.numbers.length !== 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numbers'],
        message: 'TRIPLETA requiere exactamente 3 números de 2 dígitos.',
      });
    }
    if (val.betType === BetType.SUPER_PALE) {
      if (!val.secondaryDrawId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['secondaryDrawId'],
          message: 'SUPER_PALE requiere seleccionar un segundo sorteo (secondaryDrawId).',
        });
      } else if (val.secondaryDrawId === val.drawId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['secondaryDrawId'],
          message: 'SUPER_PALE requiere dos sorteos distintos.',
        });
      }
    }
  });

export const createTicketSchema = z
  .object({
    bancaId: z.string().uuid(),
    paymentType: z.nativeEnum(PaymentType).default(PaymentType.CASH),
    customerId: z.string().uuid().optional().nullable(),
    clientLocalId: z.string().trim().min(8).max(128),
    clientCreatedAt: z.string().datetime().optional(),
    notes: z.string().trim().max(500).optional().nullable(),
    items: z.array(createTicketItemSchema).min(1, 'El ticket debe contener al menos una jugada.').max(100),
  })
  .superRefine((val, ctx) => {
    if (val.paymentType === PaymentType.CREDIT && !val.customerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['customerId'],
        message: 'Los tickets a crédito (fiado) requieren indicar un customerId.',
      });
    }
  });

export const syncTicketsBatchSchema = z.object({
  tickets: z.array(createTicketSchema).min(1).max(100),
});

export const listTicketsQuerySchema = z.object({
  bancaId: z.string().uuid().optional(),
  status: z.nativeEnum(TicketStatus).optional(),
  drawDate: dateOnlySchema.optional(),
  paymentType: z.nativeEnum(PaymentType).optional(),
  customerId: z.string().uuid().optional(),
  updatedSince: z.string().datetime().optional(),
  search: z.string().trim().max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const ticketIdParamSchema = z.object({
  id: z.string().uuid(),
});

export const validateTicketSchema = z
  .object({
    qrPayload: z.string().trim().min(5).max(256).optional(),
    ticketCode: z.string().trim().min(4).max(64).optional(),
    barcodeValue: z.string().trim().min(4).max(64).optional(),
  })
  .refine((v) => Boolean(v.qrPayload || v.ticketCode || v.barcodeValue), {
    message: 'Debe proporcionar qrPayload, ticketCode o barcodeValue.',
  });

export const claimTicketBodySchema = z.object({
  qrPayload: z.string().trim().min(5).max(256).optional(),
  offsetChoice: z.enum(['PAY_CASH', 'OFFSET_DEBT_FIRST']).optional(),
});

export const voidTicketBodySchema = z.object({
  reason: z.string().trim().min(3, 'Indique el motivo de anulación.').max(300),
});

export type CreateTicketInput = z.infer<typeof createTicketSchema>;
export type SyncTicketsBatchInput = z.infer<typeof syncTicketsBatchSchema>;
export type ListTicketsQuery = z.infer<typeof listTicketsQuerySchema>;
export type ValidateTicketInput = z.infer<typeof validateTicketSchema>;
export type ClaimTicketBody = z.infer<typeof claimTicketBodySchema>;
export type VoidTicketBody = z.infer<typeof voidTicketBodySchema>;
