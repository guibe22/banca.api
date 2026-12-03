import { CustomerPaymentMethod } from '@prisma/client';
import { z } from 'zod';

export const customerIdParamSchema = z.object({
  id: z.string().uuid('ID de cliente inválido.'),
});

export const customerPaymentReceiptParamsSchema = z.object({
  id: z.string().uuid('ID de cliente inválido.'),
  paymentId: z.string().uuid('ID de pago inválido.'),
});

export const listCustomersQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  bancaId: z.string().uuid().optional(),
  hasDebt: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const createCustomerSchema = z.object({
  bancaId: z.string().uuid('ID de banca inválido.').nullable().optional(),
  name: z.string().trim().min(2, 'El nombre del cliente es obligatorio.').max(120),
  phone: z.string().trim().max(32).nullable().optional(),
  contactId: z.string().trim().max(128).nullable().optional(),
  creditLimit: z.coerce.number().min(0).nullable().optional(),
  clientLocalId: z.string().trim().min(4).max(128).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const updateCustomerSchema = z.object({
  bancaId: z.string().uuid('ID de banca inválido.').nullable().optional(),
  name: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  creditLimit: z.coerce.number().min(0).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  isActive: z.boolean().optional(),
});

export const importContactsSchema = z.object({
  bancaId: z.string().uuid('ID de banca inválido.').nullable().optional(),
  contacts: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Nombre de contacto requerido.').max(120),
        phone: z.string().trim().max(32).nullable().optional(),
        contactId: z.string().trim().max(128).nullable().optional(),
        creditLimit: z.coerce.number().min(0).nullable().optional(),
        notes: z.string().trim().max(500).nullable().optional(),
      }),
    )
    .min(1, 'Debes enviar al menos un contacto.')
    .max(500, 'Máximo 500 contactos por lote.'),
});

export const collectablePaymentMethods = [
  CustomerPaymentMethod.CASH,
  CustomerPaymentMethod.TRANSFER,
  CustomerPaymentMethod.OTHER,
] as const;

export const createCustomerPaymentSchema = z.object({
  bancaId: z.string().uuid('ID de banca inválido.'),
  amount: z.coerce.number().positive('El monto del abono debe ser mayor que cero.'),
  method: z.enum(collectablePaymentMethods).default(CustomerPaymentMethod.CASH),
  ticketId: z.string().uuid('ID de ticket inválido.').nullable().optional(),
  clientLocalId: z.string().trim().min(4).max(128).optional(),
  reference: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export const customerStatementQuerySchema = z.object({
  fromDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'fromDate debe tener formato YYYY-MM-DD.')
    .optional(),
  toDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'toDate debe tener formato YYYY-MM-DD.')
    .optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type ImportContactsInput = z.infer<typeof importContactsSchema>;
export type CreateCustomerPaymentInput = z.infer<typeof createCustomerPaymentSchema>;
export type CustomerStatementQuery = z.infer<typeof customerStatementQuerySchema>;
