import {
  BetLimitScope,
  BetType,
  CreditPrizeOffsetPolicy,
  PaleRepeatedRule,
} from '@prisma/client';
import { z } from 'zod';

export const bancaIdParamSchema = z.object({
  id: z.string().uuid('ID de banca inválido.'),
});

export const bancaScopedParamSchema = z.object({
  bancaId: z.string().uuid('ID de banca inválido.'),
});

export const betLimitParamsSchema = z.object({
  bancaId: z.string().uuid('ID de banca inválido.'),
  limitId: z.string().uuid('ID de límite inválido.'),
});

export const listBancasQuerySchema = z.object({
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  search: z.string().trim().max(120).optional(),
});

export const createBancaSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, 'El código de banca debe tener al menos 2 caracteres.')
    .max(24)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2, 'El nombre de la banca es obligatorio.').max(120),
  address: z.string().trim().max(255).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  currency: z.string().trim().min(3).max(6).default('DOP'),
  timezone: z.string().trim().max(64).default('America/Santo_Domingo'),
  initialCapital: z.coerce.number().min(0).default(0),
  commissionRate: z.coerce.number().min(0).max(100).default(0),
  allowNegativeCapital: z.boolean().default(false),
  creditPrizeOffsetPolicy: z
    .nativeEnum(CreditPrizeOffsetPolicy)
    .default(CreditPrizeOffsetPolicy.ASK_CASHIER),
  ticketExpirationDays: z.coerce.number().int().min(1).max(3650).default(90),
  cancelWindowMinutes: z.coerce.number().int().min(0).max(120).default(5),
  receiptHeader: z.string().trim().max(500).nullable().optional(),
  receiptFooter: z.string().trim().max(500).nullable().optional(),
  limitsEnabled: z.boolean().default(true),
});

export const updateBancaSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(24)
    .transform((v) => v.toUpperCase())
    .optional(),
  name: z.string().trim().min(2).max(120).optional(),
  address: z.string().trim().max(255).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  currency: z.string().trim().min(3).max(6).optional(),
  timezone: z.string().trim().max(64).optional(),
  commissionRate: z.coerce.number().min(0).max(100).optional(),
  allowNegativeCapital: z.boolean().optional(),
  creditPrizeOffsetPolicy: z.nativeEnum(CreditPrizeOffsetPolicy).optional(),
  ticketExpirationDays: z.coerce.number().int().min(1).max(3650).optional(),
  cancelWindowMinutes: z.coerce.number().int().min(0).max(120).optional(),
  receiptHeader: z.string().trim().max(500).nullable().optional(),
  receiptFooter: z.string().trim().max(500).nullable().optional(),
  limitsEnabled: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const upsertPayoutConfigSchema = z
  .object({
    companyId: z.string().uuid('ID de consorcio inválido.').nullable().optional(),
    drawId: z.string().uuid('ID de sorteo inválido.').nullable().optional(),
    quinielaFirstMultiplier: z.coerce.number().min(0).default(60),
    quinielaSecondMultiplier: z.coerce.number().min(0).default(8),
    quinielaThirdMultiplier: z.coerce.number().min(0).default(4),
    paleFirstSecondMultiplier: z.coerce.number().min(0).default(1000),
    paleFirstThirdMultiplier: z.coerce.number().min(0).default(1000),
    paleSecondThirdMultiplier: z.coerce.number().min(0).default(100),
    tripletaThreeOfThreeMultiplier: z.coerce.number().min(0).default(20000),
    tripletaTwoOfThreeMultiplier: z.coerce.number().min(0).default(100),
    superPaleMultiplier: z.coerce.number().min(0).default(1500),
    quinielaStackRepeatedPositions: z.boolean().default(true),
    paleRepeatedResultRule: z.nativeEnum(PaleRepeatedRule).default(PaleRepeatedRule.BEST_TIER),
    isActive: z.boolean().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.companyId && data.drawId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['drawId'],
        message: 'No puedes especificar companyId y drawId simultáneamente. Usa uno o ninguno (DEFAULT).',
      });
    }
  });

export const effectivePayoutQuerySchema = z.object({
  drawId: z.string().uuid('drawId debe ser un UUID válido.').optional(),
});

export const listBetLimitsQuerySchema = z.object({
  drawId: z.string().uuid().optional(),
  betType: z.nativeEnum(BetType).optional(),
  scope: z.nativeEnum(BetLimitScope).optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  effectiveDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'effectiveDate debe tener formato YYYY-MM-DD.')
    .optional(),
});

export const createBetLimitSchema = z
  .object({
    drawId: z.string().uuid('drawId inválido.').nullable().optional(),
    betType: z.nativeEnum(BetType).nullable().optional(),
    scope: z.nativeEnum(BetLimitScope),
    targetNumber: z.string().trim().max(32).nullable().optional(),
    maxBetPerTicket: z.coerce.number().min(0).nullable().optional(),
    maxTotalBetPerDraw: z.coerce.number().min(0).nullable().optional(),
    maxPayoutExposurePerDraw: z.coerce.number().min(0).nullable().optional(),
    isBlocked: z.boolean().default(false),
    effectiveDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'effectiveDate debe tener formato YYYY-MM-DD.')
      .nullable()
      .optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    isActive: z.boolean().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.scope === BetLimitScope.GLOBAL_DRAW && data.betType) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['betType'],
        message: 'Cuando scope es GLOBAL_DRAW, betType debe ser nulo.',
      });
    }
    if (data.scope === BetLimitScope.BET_TYPE_DEFAULT && !data.betType) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['betType'],
        message: 'Cuando scope es BET_TYPE_DEFAULT, betType es obligatorio.',
      });
    }
    if (
      (data.scope === BetLimitScope.NUMBER_CAP || data.scope === BetLimitScope.NUMBER_BLOCK) &&
      (!data.targetNumber || !data.betType)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetNumber'],
        message: 'NUMBER_CAP y NUMBER_BLOCK requieren betType y targetNumber.',
      });
    }
  });

export const updateBetLimitSchema = z.object({
  drawId: z.string().uuid().nullable().optional(),
  betType: z.nativeEnum(BetType).nullable().optional(),
  scope: z.nativeEnum(BetLimitScope).optional(),
  targetNumber: z.string().trim().max(32).nullable().optional(),
  maxBetPerTicket: z.coerce.number().min(0).nullable().optional(),
  maxTotalBetPerDraw: z.coerce.number().min(0).nullable().optional(),
  maxPayoutExposurePerDraw: z.coerce.number().min(0).nullable().optional(),
  isBlocked: z.boolean().optional(),
  effectiveDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'effectiveDate debe tener formato YYYY-MM-DD.')
    .nullable()
    .optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

export const exposureQuerySchema = z.object({
  drawDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'drawDate debe tener formato YYYY-MM-DD.')
    .optional(),
  drawId: z.string().uuid().optional(),
  betType: z.nativeEnum(BetType).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export type ListBancasQuery = z.infer<typeof listBancasQuerySchema>;
export type CreateBancaInput = z.infer<typeof createBancaSchema>;
export type UpdateBancaInput = z.infer<typeof updateBancaSchema>;
export type UpsertPayoutConfigInput = z.infer<typeof upsertPayoutConfigSchema>;
export type EffectivePayoutQuery = z.infer<typeof effectivePayoutQuerySchema>;
export type ListBetLimitsQuery = z.infer<typeof listBetLimitsQuerySchema>;
export type CreateBetLimitInput = z.infer<typeof createBetLimitSchema>;
export type UpdateBetLimitInput = z.infer<typeof updateBetLimitSchema>;
export type ExposureQuery = z.infer<typeof exposureQuerySchema>;
