import { z } from 'zod';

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

/**
 * What a rejected call carries, read structurally so that a hand-written
 * `TrpcTransport` can reject with anything shaped like a `TRPCClientError`.
 *
 * @package
 */
export const trpcClientErrorLike = z.object({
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

/**
 * What the server answered such a call: tRPC's code and the HTTP status. There is no status when no answer came.
 *
 * @package
 */
export const answerOf = ({
  data,
  meta,
}: z.output<typeof trpcClientErrorLike>) => {
  const code = trpcErrorCode.safeParse(data?.code).data;
  return {
    code,
    status:
      data?.httpStatus ??
      (code === undefined ? undefined : HTTP_STATUS_OF_CODE[code]) ??
      meta?.response?.status,
  };
};
