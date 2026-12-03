import type { NextFunction, Request, Response } from 'express';
import type { AnyZodObject, ZodTypeAny } from 'zod';

export interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

export function validate(schemas: ValidationSchemas | AnyZodObject) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if ('parseAsync' in schemas && typeof schemas.parseAsync === 'function') {
        req.body = await schemas.parseAsync(req.body);
      } else {
        const { body, query, params } = schemas as ValidationSchemas;
        if (params) {
          req.params = (await params.parseAsync(req.params)) as Request['params'];
        }
        if (query) {
          req.query = (await query.parseAsync(req.query)) as Request['query'];
        }
        if (body) {
          req.body = await body.parseAsync(req.body);
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
