import { PaymentProvider, SubscriptionStatus } from '@prisma/client';
import { z } from 'zod';

export const planIdParamsSchema = z.object({
  id: z.string().uuid('ID de plan inválido.'),
});

export const orgIdParamsSchema = z.object({
  orgId: z.string().uuid('ID de organización inválido.'),
});

export const createPlanSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  monthlyPrice: z.coerce.number().min(0),
  currency: z.string().trim().min(3).max(6).default('USD'),
  maxDevices: z.coerce.number().int().positive().default(1),
  maxBancas: z.coerce.number().int().positive().default(1),
  maxUsers: z.coerce.number().int().positive().default(2),
  limits: z.record(z.unknown()).default({}),
  revenueCatEntitlementId: z.string().trim().max(120).nullable().optional(),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
  sortOrder: z.coerce.number().int().default(0),
  trialDays: z.coerce.number().int().min(0).max(365).default(14),
});

export const updatePlanSchema = createPlanSchema.partial();

export const overrideOrgSubscriptionSchema = z.object({
  planId: z.string().uuid('ID de plan inválido.').optional(),
  provider: z.nativeEnum(PaymentProvider).default(PaymentProvider.MANUAL),
  status: z.nativeEnum(SubscriptionStatus).optional(),
  trialEndsAt: z.coerce.date().nullable().optional(),
  currentPeriodStart: z.coerce.date().nullable().optional(),
  currentPeriodEnd: z.coerce.date().nullable().optional(),
  cancelledAt: z.coerce.date().nullable().optional(),
  lastPaymentAt: z.coerce.date().nullable().optional(),
  reminderDays: z.coerce.number().int().min(0).max(90).nullable().optional(),
  graceDaysBeforeSuspend: z.coerce.number().int().min(0).max(90).nullable().optional(),
  customLimits: z.record(z.unknown()).nullable().optional(),
  reason: z.string().trim().max(300).optional(),
});

export const updateSystemConfigSchema = z.object({
  subscriptionsEnforcementEnabled: z.boolean().optional(),
  deviceBindingEnforcementEnabled: z.boolean().optional(),
  minAppVersion: z.string().trim().max(32).nullable().optional(),
  subscriptionGraceDays: z.coerce.number().int().min(0).max(90).optional(),
  defaultTicketExpirationDays: z.coerce.number().int().min(1).max(3650).optional(),
  requireConsensusForAutoSettle: z.boolean().optional(),
  supportPhone: z.string().trim().max(40).nullable().optional(),
  supportEmail: z.string().trim().email('Correo de soporte inválido.').nullable().optional(),
  upgradeUrl: z.string().trim().url('URL de actualización inválida.').nullable().optional(),
});

export type CreatePlanInput = z.infer<typeof createPlanSchema>;
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>;
export type OverrideOrgSubscriptionInput = z.infer<typeof overrideOrgSubscriptionSchema>;
export type UpdateSystemConfigInput = z.infer<typeof updateSystemConfigSchema>;
