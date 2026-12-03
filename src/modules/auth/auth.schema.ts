import { AccountType } from '@prisma/client';
import { z } from 'zod';

export const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'El nombre completo es obligatorio.').max(120),
  email: z
    .string()
    .trim()
    .email('Correo electrónico inválido.')
    .transform((v) => v.toLowerCase()),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres.').max(128),
  pin: z
    .string()
    .trim()
    .regex(/^\d{4,6}$/, 'El PIN debe tener entre 4 y 6 dígitos.')
    .optional(),
  phone: z.string().trim().max(32).optional(),
  accountName: z.string().trim().min(2).max(120).optional(),
  accountType: z.nativeEnum(AccountType).default(AccountType.BUSINESS),
  organizationName: z
    .string()
    .trim()
    .min(2, 'El nombre de la organización es obligatorio.')
    .max(120),
  taxId: z.string().trim().max(32).optional(),
  address: z.string().trim().max(255).optional(),
  bancaName: z.string().trim().min(2).max(120).default('Banca Principal'),
  bancaCode: z
    .string()
    .trim()
    .min(2)
    .max(24)
    .transform((v) => v.toUpperCase())
    .default('B01'),
  initialCapital: z.coerce.number().min(0).default(0),
});

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .email('Correo electrónico inválido.')
    .transform((v) => v.toLowerCase()),
  password: z.string().min(1, 'La contraseña es requerida.').max(128),
  replaceDeviceId: z.string().uuid('replaceDeviceId debe ser un UUID válido.').optional(),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().trim().min(10, 'El refreshToken es requerido.'),
});

export const logoutSchema = z
  .object({
    revokeCurrentDevice: z.boolean().default(false),
    revokeAllSessions: z.boolean().default(false),
  })
  .default({});

export const acceptInvitationSchema = z.object({
  token: z.string().trim().min(8, 'Token de invitación inválido.'),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres.').max(128),
  pin: z
    .string()
    .trim()
    .regex(/^\d{4,6}$/, 'El PIN debe tener entre 4 y 6 dígitos.')
    .optional(),
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(32).optional(),
  replaceDeviceId: z.string().uuid('replaceDeviceId debe ser un UUID válido.').optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshTokenInput = z.infer<typeof refreshTokenSchema>;
export type LogoutInput = z.infer<typeof logoutSchema>;
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;
