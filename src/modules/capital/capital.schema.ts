import { CapitalMovementType, MovementDirection } from '@prisma/client';
import { z } from 'zod';

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe tener formato YYYY-MM-DD.');

export const capitalBancaParamsSchema = z.object({
  bancaId: z.string().uuid('ID de banca inválido.'),
});

export const cashCloseIdParamsSchema = z.object({
  bancaId: z.string().uuid('ID de banca inválido.'),
  id: z.string().uuid('ID de cierre diario inválido.'),
});

export const listCapitalMovementsQuerySchema = z.object({
  type: z.nativeEnum(CapitalMovementType).optional(),
  direction: z.nativeEnum(MovementDirection).optional(),
  businessDate: dateStringSchema.optional(),
  fromDate: dateStringSchema.optional(),
  toDate: dateStringSchema.optional(),
  dailyCashCloseId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const manualCapitalMovementTypes = [
  CapitalMovementType.INITIAL_CAPITAL,
  CapitalMovementType.INJECTION,
  CapitalMovementType.WITHDRAWAL,
  CapitalMovementType.ADJUSTMENT,
] as const;

export const createCapitalMovementSchema = z
  .object({
    type: z.enum(manualCapitalMovementTypes),
    amount: z.coerce.number().positive('El monto debe ser mayor que cero.'),
    direction: z.nativeEnum(MovementDirection).optional(),
    businessDate: dateStringSchema.optional(),
    description: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().trim().min(4).max(160).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.type === CapitalMovementType.ADJUSTMENT && !data.direction) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['direction'],
        message: 'Para movimientos de tipo ADJUSTMENT debes indicar direction (CREDIT o DEBIT).',
      });
    }
  });

export const cashClosePreviewQuerySchema = z.object({
  date: dateStringSchema.optional(),
});

export const createCashCloseSchema = z.object({
  closeDate: dateStringSchema.optional(),
  countedCashAmount: z.coerce.number().min(0).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const reopenCashCloseSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .default({});

export type ListCapitalMovementsQuery = z.infer<typeof listCapitalMovementsQuerySchema>;
export type CreateCapitalMovementInput = z.infer<typeof createCapitalMovementSchema>;
export type CashClosePreviewQuery = z.infer<typeof cashClosePreviewQuerySchema>;
export type CreateCashCloseInput = z.infer<typeof createCashCloseSchema>;
export type ReopenCashCloseInput = z.infer<typeof reopenCashCloseSchema>;
