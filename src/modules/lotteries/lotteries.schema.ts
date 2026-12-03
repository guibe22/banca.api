import { DrawResultStatus } from '@prisma/client';
import { z } from 'zod';

const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe tener formato YYYY-MM-DD.');

const ballStringSchema = z
  .string()
  .trim()
  .regex(/^\d{2}$/, 'Cada premio debe ser un string de exactamente 2 dígitos ("00"-"99").');

export const drawsTodayQuerySchema = z.object({
  date: dateOnlySchema.optional(),
  companyId: z.string().uuid().optional(),
  onlyOpen: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export const listResultsQuerySchema = z.object({
  drawDate: dateOnlySchema.optional(),
  fromDate: dateOnlySchema.optional(),
  toDate: dateOnlySchema.optional(),
  companyId: z.string().uuid().optional(),
  drawId: z.string().uuid().optional(),
  status: z.nativeEnum(DrawResultStatus).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const manualResultSchema = z
  .object({
    drawId: z.string().uuid(),
    drawDate: dateOnlySchema,
    firstPrize: ballStringSchema.optional(),
    secondPrize: ballStringSchema.optional().nullable(),
    thirdPrize: ballStringSchema.optional().nullable(),
    extraNumbers: z.array(z.string().trim().regex(/^\d{1,3}$/)).optional(),
    balls: z.array(z.string().trim().regex(/^\d{1,3}$/)).min(1).max(30).optional(),
    centena: z
      .string()
      .trim()
      .regex(/^\d$/, 'La centena debe ser un solo dígito ("0"-"9").')
      .optional()
      .nullable(),
    reason: z.string().trim().min(3, 'Indique el motivo de la carga manual.').max(300),
  })
  .refine((v) => Boolean((v.balls && v.balls.length > 0) || v.firstPrize), {
    message: 'Debe enviar `balls` o `firstPrize` (y premios adicionales según el sorteo).',
  });

export const correctResultParamSchema = z.object({
  id: z.string().uuid(),
});

export const correctResultBodySchema = z
  .object({
    firstPrize: ballStringSchema.optional(),
    secondPrize: ballStringSchema.optional().nullable(),
    thirdPrize: ballStringSchema.optional().nullable(),
    extraNumbers: z.array(z.string().trim().regex(/^\d{1,3}$/)).optional(),
    balls: z.array(z.string().trim().regex(/^\d{1,3}$/)).min(1).max(30).optional(),
    centena: z
      .string()
      .trim()
      .regex(/^\d$/, 'La centena debe ser un solo dígito ("0"-"9").')
      .optional()
      .nullable(),
    reason: z.string().trim().min(3, 'Indique el motivo de la rectificación.').max(300),
  })
  .refine((v) => Boolean((v.balls && v.balls.length > 0) || v.firstPrize), {
    message: 'Debe enviar `balls` o `firstPrize` para rectificar el resultado.',
  });

export type DrawsTodayQuery = z.infer<typeof drawsTodayQuerySchema>;
export type ListResultsQuery = z.infer<typeof listResultsQuerySchema>;
export type ManualResultInput = z.infer<typeof manualResultSchema>;
export type CorrectResultBody = z.infer<typeof correctResultBodySchema>;
