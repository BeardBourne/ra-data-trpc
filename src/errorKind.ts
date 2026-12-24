import { z } from 'zod';
import { answerOf, trpcClientErrorLike } from './trpcClientError.ts';

const trpcErrorKinds = [
  'unauthorized',
  'forbidden',
  'notFound',
  'conflict',
  'invalid',
  'tooMany',
  'unavailable',
  'network',
  'unknown',
] as const;

/**
 * What went wrong, coarser than tRPC's codes, for an app to branch on with `switch`: the `kind` in the body of the
 * `HttpError` the data provider rejects with, and what `errorKindOf` answers. See the README's table.
 */
export type TrpcErrorKind = (typeof trpcErrorKinds)[number];

const trpcErrorKind = z.literal(trpcErrorKinds);

export const isTrpcErrorKind = (value: unknown): value is TrpcErrorKind =>
  trpcErrorKind.safeParse(value).success;

/**
 * The kind of an HTTP status, as `@trpc/server` answers each code with one (`HTTP_STATUS_OF_CODE`).
 *
 * @package
 */
export const errorKindOfStatus = (status: number): TrpcErrorKind => {
  switch (status) {
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'notFound';
    case 409:
    case 412:
      return 'conflict';
    case 400:
    case 413:
    case 415:
    case 422:
    case 428:
      return 'invalid';
    case 429:
      return 'tooMany';
    case 408:
    case 502:
    case 503:
    case 504:
      return 'unavailable';
    default:
      return 'unknown';
  }
};

/** The data provider's `HttpError`, read structurally so that a second copy of ra-core still matches. */
const httpErrorLike = z.object({
  status: z.number(),
  body: z.looseObject({ kind: z.unknown().optional() }).nullish(),
});

// `fetch` rejects with a `TypeError` when no response came (offline, DNS, CORS); tRPC's client wraps it as `cause`.
const isNetworkFailure = (error: unknown): boolean =>
  error instanceof TypeError ||
  (error instanceof Error &&
    error.cause !== error &&
    isNetworkFailure(error.cause));

/**
 * The kind of anything the data provider rejected with: the `kind` of its `HttpError` (else that of its status),
 * `network` when no response came, else `unknown`. It reads the `TRPCClientError` of a call made with the tRPC client
 * itself (a record action, a custom procedure) as well, by the status the server answered.
 *
 * ```ts
 * switch (errorKindOf(error)) {
 *   case 'conflict': return notify('app.error.someone_else_saved');
 *   case 'network': return notify('app.error.offline');
 *   …
 * }
 * ```
 */
export const errorKindOf = (error: unknown): TrpcErrorKind => {
  const httpError = httpErrorLike.safeParse(error).data;
  const clientError = trpcClientErrorLike.safeParse(error).data;
  const status =
    httpError?.status ??
    (clientError === undefined ? undefined : answerOf(clientError).status);
  return isTrpcErrorKind(httpError?.body?.kind)
    ? httpError.body.kind
    : status !== undefined
      ? errorKindOfStatus(status)
      : isNetworkFailure(error)
        ? 'network'
        : 'unknown';
};
