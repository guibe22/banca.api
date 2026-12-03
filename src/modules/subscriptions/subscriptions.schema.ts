import { z } from 'zod';

const subscriberAttributeSchema = z
  .object({
    value: z.string().optional(),
  })
  .passthrough();

export const revenueCatWebhookSchema = z.object({
  api_version: z.string().optional(),
  event: z
    .object({
      id: z.string().trim().min(1, 'El identificador del evento es obligatorio.'),
      type: z.string().trim().min(1, 'El tipo de evento es obligatorio.'),
      app_user_id: z.string().trim().optional(),
      original_app_user_id: z.string().trim().optional(),
      aliases: z.array(z.string()).optional(),
      entitlement_id: z.string().nullable().optional(),
      entitlement_ids: z.array(z.string()).nullable().optional(),
      product_id: z.string().optional(),
      purchased_at_ms: z.number().nullable().optional(),
      expiration_at_ms: z.number().nullable().optional(),
      event_timestamp_ms: z.number().nullable().optional(),
      cancel_reason: z.string().nullable().optional(),
      environment: z.string().optional(),
      subscriber_attributes: z.record(subscriberAttributeSchema).optional(),
    })
    .passthrough(),
});

export type RevenueCatWebhookInput = z.infer<typeof revenueCatWebhookSchema>;
