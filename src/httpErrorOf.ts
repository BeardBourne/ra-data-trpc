import { uniqBy } from 'es-toolkit';
import { HttpError } from 'ra-core';
import { z } from 'zod';
import type { ProcedureName } from './createTrpcDataProvider.ts';
import { errorKindOfStatus, type TrpcErrorKind } from './errorKind.ts';

/** tRPC's error codes and the HTTP status `@trpc/server` answers each with. */
const HTTP_STATUS_OF_CODE = {
  PARSE_ERROR: 400,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  PAYMENT_REQUIRED: 402,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_SUPPORTED: 405,
  TIMEOUT: 408,
  CONFLICT: 409,
  PRECONDITION_FAILED: 412,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  UNPROCESSABLE_CONTENT: 422,
  PRECONDITION_REQUIRED: 428,
  TOO_MANY_REQUESTS: 429,
  CLIENT_CLOSED_REQUEST: 499,
  INTERNAL_SERVER_ERROR: 500,
  NOT_IMPLEMENTED: 501,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
  GATEWAY_TIMEOUT: 504,
} as const;

export type TrpcErrorCode = keyof typeof HTTP_STATUS_OF_CODE;

const trpcErrorCode = z.custom<TrpcErrorCode>(
  (value) =>
    typeof value === 'string' && Object.hasOwn(HTTP_STATUS_OF_CODE, value)
);

type ErrorTree = {
  errors: Array<string>;
  properties?: Record<string, ErrorTree> | undefined;
  items?: Array<ErrorTree | null | undefined> | undefined;
};

/** `z.treeifyError(error)` (zod 4). */
const errorTree: z.ZodType<ErrorTree> = z.lazy(() =>
  z.object({
    errors: z.array(z.string()),
    properties: z.record(z.string(), errorTree).optional(),
    items: z.array(errorTree.nullish()).optional(),
  })
);

/** `z.flattenError(error)` (zod 4) or `error.flatten()` (zod 3). */
const flattenedError = z.object({
  formErrors: z.array(z.string()),
  fieldErrors: z.record(z.string(), z.array(z.string()).optional()),
});

/** `error.issues`. */
const issueList = z.array(
  z.object({
    path: z.array(z.union([z.string(), z.number()])),
    message: z.string(),
  })
);

type Issue = { path: ReadonlyArray<string | number>; message: string };

const issuesOfTree = (
  tree: ErrorTree,
  path: ReadonlyArray<string | number>
): Array<Issue> => [
  ...tree.errors.map((message) => ({ path, message })),
  ...Object.entries(tree.properties ?? {}).flatMap(([key, child]) =>
    issuesOfTree(child, [...path, key])
  ),
  ...(tree.items ?? []).flatMap((child, index) =>
    child ? issuesOfTree(child, [...path, index]) : []
  ),
];

const issuesOf = (zodError: unknown): Array<Issue> => {
  const tree = errorTree.safeParse(zodError);
  const flattened = flattenedError.safeParse(zodError);
  const issues = issueList.safeParse(zodError);
  return tree.success
    ? issuesOfTree(tree.data, [])
    : flattened.success
      ? [
          ...flattened.data.formErrors.map((message) => ({
            path: [],
            message,
          })),
          ...Object.entries(flattened.data.fieldErrors).flatMap(
            ([field, messages]) =>
              (messages ?? []).map((message) => ({ path: [field], message }))
          ),
        ]
      : issues.success
        ? issues.data
        : [];
};

// `create` / `update` / `updateMany` send the form's values as `data`, so a
// server validating that input reports `data.title`; the form knows `title`.
const formPathOf = (path: ReadonlyArray<string | number>) =>
  path[0] === 'data' ? path.slice(1) : path;

const validationErrorsOf = (zodError: unknown) => {
  const issues = uniqBy(
    issuesOf(zodError).map(({ path, message }) => ({
      key: formPathOf(path).join('.'),
      message,
    })),
    ({ key }) => key
  );
  return {
    fieldErrors: Object.fromEntries(
      issues
        .filter(({ key }) => key !== '')
        .map(({ key, message }) => [key, message])
    ),
    formError: issues.find(({ key }) => key === '')?.message,
  };
};

/**
 * What a rejected call carries, read structurally so that a hand-written
 * `TrpcTransport` can reject with anything shaped like a `TRPCClientError`.
 */
const trpcClientErrorLike = z.object({
  message: z.string(),
  data: z
    .looseObject({
      // Optional: zod 4 requires an `unknown` key to be present, and tRPC's default shape has no `zodError`.
      code: z.unknown().optional(),
      httpStatus: z.number().int().optional(),
      zodError: z.unknown().optional(),
    })
    .nullish(),
  // A response that isn't tRPC's (a gateway's 401, say) leaves `data` empty.
  meta: z
    .looseObject({
      response: z.object({ status: z.number().int() }).optional(),
    })
    .nullish(),
});

/** A tRPC call react-admin made: which resource, which procedure, at what path. */
export type TrpcCall = {
  resource: string;
  procedure: ProcedureName;
  path: string;
};

/** A failed call the server answered, as `mapError` sees it. */
export type TrpcFailure = {
  /** `data.code`, when it is one of tRPC's codes. */
  code: TrpcErrorCode | undefined;
  /** `data.httpStatus`, else the status of `code`, else the HTTP response's. */
  status: number;
  /** The server's message (`TRPCClientError.message`). */
  message: string;
  /** From `data.zodError`: one message per field, nested paths joined with `.`. */
  fieldErrors: Readonly<Record<string, string>>;
  /** From `data.zodError`: the first error not about any one field. */
  formError: string | undefined;
  /** `TRPCClientError.data` as the server's `errorFormatter` shaped it. */
  data: Readonly<Record<string, unknown>> | undefined;
  /** What the transport rejected with. */
  error: unknown;
};

/** What `mapError` may change; anything it leaves out keeps the default. */
export type TrpcErrorOverride = {
  message?: string;
  status?: number;
  /** Else the kind of the (final) status. */
  kind?: TrpcErrorKind;
  fieldErrors?: Readonly<Record<string, string>>;
  formError?: string | undefined;
};

export type MapTrpcError = (
  failure: TrpcFailure,
  call: TrpcCall
) => TrpcErrorOverride | Error | undefined;

const failureOf = (
  error: unknown,
  { message, data, meta }: z.output<typeof trpcClientErrorLike>
): TrpcFailure | undefined => {
  const code = trpcErrorCode.safeParse(data?.code).data;
  const status =
    data?.httpStatus ??
    (code === undefined ? undefined : HTTP_STATUS_OF_CODE[code]) ??
    meta?.response?.status;
  return status === undefined
    ? undefined
    : {
        code,
        status,
        message,
        ...validationErrorsOf(data?.zodError),
        data: data ?? undefined,
        error,
      };
};

/** The message for a status: a react-admin translation key. */
const messageOfStatus = (status: number) => {
  switch (status) {
    case 401:
    case 403:
      return 'ra.notification.not_authorized';
    case 404:
      return 'ra.notification.item_doesnt_exist';
    default:
      return 'ra.notification.http_error';
  }
};

/**
 * The server's own message when it wrote one; tRPC falls back to the code
 * (`new TRPCError({ code: 'FORBIDDEN' })` says "FORBIDDEN"), and zod's message
 * is a JSON dump of the issues, which the field errors already say.
 */
const defaultMessageOf = (failure: TrpcFailure) =>
  Object.keys(failure.fieldErrors).length > 0 || failure.formError !== undefined
    ? 'ra.message.invalid_form'
    : failure.data !== undefined &&
        failure.message.trim() !== '' &&
        failure.message !== failure.code
      ? failure.message
      : messageOfStatus(failure.status);

/**
 * `body.errors` in the shape react-admin's forms read (see `setSubmissionErrors`):
 * a message per field and `root.serverError` for the form. Left out when empty, as
 * react-admin then notifies the error instead of marking the form.
 */
const validationBodyOf = (
  fieldErrors: Readonly<Record<string, string>>,
  formError: string | undefined
) => {
  const errors = {
    ...fieldErrors,
    ...(formError === undefined ? {} : { root: { serverError: formError } }),
  };
  return Object.keys(errors).length === 0 ? {} : { errors };
};

const httpErrorOfFailure = (
  failure: TrpcFailure,
  override: TrpcErrorOverride
): HttpError => {
  const fieldErrors = override.fieldErrors ?? failure.fieldErrors;
  const formError =
    'formError' in override ? override.formError : failure.formError;
  const status = override.status ?? failure.status;
  return new HttpError(
    override.message ??
      defaultMessageOf({ ...failure, fieldErrors, formError }),
    status,
    {
      code: failure.code,
      kind: override.kind ?? errorKindOfStatus(status),
      data: failure.data,
      ...validationBodyOf(fieldErrors, formError),
    }
  );
};

/**
 * react-admin's `HttpError` for a failed call the server answered. Anything else
 * (an aborted or failed fetch, a non-tRPC error) is returned as it is.
 *
 * @package
 */
export const httpErrorOf = (
  error: unknown,
  call: TrpcCall,
  mapError: MapTrpcError | undefined
): unknown => {
  const parsed = trpcClientErrorLike.safeParse(error);
  const failure = parsed.success ? failureOf(error, parsed.data) : undefined;
  const mapped = failure === undefined ? undefined : mapError?.(failure, call);
  return failure === undefined
    ? error
    : mapped instanceof Error
      ? mapped
      : httpErrorOfFailure(failure, mapped ?? {});
};
