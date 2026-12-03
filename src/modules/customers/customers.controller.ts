import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../shared/responses/api.response.js';
import type {
  CreateCustomerInput,
  CreateCustomerPaymentInput,
  CustomerStatementQuery,
  ImportContactsInput,
  ListCustomersQuery,
  UpdateCustomerInput,
} from './customers.schema.js';
import { customersService } from './customers.service.js';

function getActor(req: Request) {
  return {
    user: req.user!,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

export async function listCustomersHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await customersService.listCustomers(
      req.user!,
      req.query as unknown as ListCustomersQuery,
    );
    sendSuccess(res, 'Clientes obtenidos correctamente.', result.data, result.meta);
  } catch (err) {
    next(err);
  }
}

export async function getCustomerHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await customersService.getCustomerById(req.user!, req.params.id);
    sendSuccess(res, 'Cliente obtenido correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function createCustomerHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await customersService.createCustomer(
      req.body as CreateCustomerInput,
      getActor(req),
    );
    sendSuccess(
      res,
      result.duplicate
        ? 'Cliente ya registrado previamente (idempotente).'
        : 'Cliente creado correctamente.',
      result.customer,
      undefined,
      result.duplicate ? 200 : 201,
    );
  } catch (err) {
    next(err);
  }
}

export async function updateCustomerHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await customersService.updateCustomer(
      req.params.id,
      req.body as UpdateCustomerInput,
      getActor(req),
    );
    sendSuccess(res, 'Cliente actualizado correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function deleteCustomerHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await customersService.deleteCustomer(req.params.id, getActor(req));
    sendSuccess(res, 'Cliente eliminado correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function importContactsHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await customersService.importContacts(
      req.body as ImportContactsInput,
      getActor(req),
    );
    sendSuccess(res, 'Importación de contactos procesada correctamente.', data, undefined, 201);
  } catch (err) {
    next(err);
  }
}

export async function createCustomerPaymentHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await customersService.createPayment(
      req.params.id,
      req.body as CreateCustomerPaymentInput,
      getActor(req),
    );
    sendSuccess(
      res,
      result.duplicate
        ? 'Abono ya registrado previamente (idempotente).'
        : 'Abono registrado correctamente.',
      result,
      undefined,
      result.duplicate ? 200 : 201,
    );
  } catch (err) {
    next(err);
  }
}

export async function getCustomerStatementHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await customersService.getStatement(
      req.user!,
      req.params.id,
      req.query as unknown as CustomerStatementQuery,
    );
    sendSuccess(res, 'Estado de cuenta obtenido correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function markPaymentReceiptSharedHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await customersService.markPaymentReceiptShared(
      req.params.id,
      req.params.paymentId,
      getActor(req),
    );
    sendSuccess(res, 'Comprobante marcado como compartido correctamente.', data);
  } catch (err) {
    next(err);
  }
}
