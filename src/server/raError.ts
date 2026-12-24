import { TRPCError, type TRPC_ERROR_CODE_KEY } from '@trpc/server';
import { z, ZodError } from 'zod';

/**
 * A refusal the client can act on: a tRPC `code`, a stable `key` the client translates (it is the error's message), and
 * the record `field` it is about, if any, which ra-data-trpc puts under that input of react-admin's form.
 */
export class RaError extends TRPCError {
  readonly key: string;
  readonly field: string | undefined;

  constructor({
    code,
    key,
    field,
    cause,
  }: {
    code: TRPC_ERROR_CODE_KEY;
    key: string;
    field?: string | undefined;
    cause?: unknown;
  }) {
    super({ code, message: key, cause });
    this.name = 'RaError';
    this.key = key;
    this.field = field;
  }
}

/**
 * Throws a `RaError`: `raError('CONFLICT', 'email_taken', 'email')`. A function, so that a resolver can refuse in an
 * expression (`row ?? raError('NOT_FOUND', 'no_such_row')`).
 */
export const raError = (
  code: TRPC_ERROR_CODE_KEY,
  key: string,
  field?: string
): never => {
  throw new RaError({ code, key, field });
};

/**
 * `z.treeifyError`'s shape, which ra-data-trpc reads from `data.zodError`. The builders' declarations name it.
 *
 * @package
 */
export type ErrorTree = {
  errors: Array<string>;
  properties?: Record<string, ErrorTree>;
};

const fieldTreeOf = (field: string, message: string): ErrorTree => ({
  errors: [],
  properties: { [field]: { errors: [message] } },
});

const zodErrorOf = (error: TRPCError): ErrorTree | undefined =>
  error instanceof RaError
    ? error.field === undefined
      ? undefined
      : fieldTreeOf(error.field, error.key)
    : error.code === 'BAD_REQUEST' && error.cause instanceof ZodError
      ? z.treeifyError(error.cause)
      : undefined;

type DefaultShape = { code: number; message: string; data: object };

/**
 * The procedures' own error formatter (`.errors()`): it adds `data.zodError` (input validation issues, and a
 * `RaError`'s field) in the shape ra-data-trpc reads, and leaves every other error to the router's `errorFormatter`.
 */
export const raErrorFormatter = <Shape extends DefaultShape>({
  shape,
  error,
}: {
  shape: Shape;
  error: TRPCError;
}) => {
  const zodError = zodErrorOf(error);
  return zodError === undefined
    ? undefined
    : { ...shape, data: { ...shape.data, zodError } };
};
