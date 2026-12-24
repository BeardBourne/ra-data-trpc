import {
  createTRPCUntypedClient,
  httpLink,
  TRPCClientError,
} from '@trpc/client';
import { initTRPC, TRPCError, type TRPC_ERROR_CODE_KEY } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { HttpError } from 'ra-core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createTrpcDataProvider,
  type TrpcDataProviderOptions,
  type TrpcTransport,
} from './createTrpcDataProvider.ts';
import {
  errorKindOf,
  isTrpcErrorKind,
  type TrpcErrorKind,
} from './errorKind.ts';

const t = initTRPC.create({ isDev: false });

const appRouter = t.router({
  posts: t.router({
    get: t.procedure.input(z.object({ id: z.string() })).query(({ input }) => {
      throw new TRPCError({
        code: z.custom<TRPC_ERROR_CODE_KEY>().parse(input.id),
      });
    }),
  }),
});

const clientOf = (fetch: typeof globalThis.fetch) =>
  createTRPCUntypedClient<typeof appRouter>({
    links: [httpLink({ url: 'http://localhost/trpc', fetch })],
  });

const serverFetch: typeof globalThis.fetch = (input, init) =>
  fetchRequestHandler({
    endpoint: '/trpc',
    req: new Request(input, init),
    router: appRouter,
    createContext: () => ({}),
  });

const rejectionOf = (
  transport: TrpcTransport,
  id: string,
  options?: TrpcDataProviderOptions
) =>
  createTrpcDataProvider(transport, options)
    .getOne('posts', { id })
    .then(
      () => expect.unreachable('the call should fail'),
      (error: unknown) => error
    );

/** What a call of the app's own rejects with, past the data provider. */
const failureOf = (client: ReturnType<typeof clientOf>, id: string) =>
  client.query('posts.get', { id }).then(
    () => expect.unreachable('the call should fail'),
    (error: unknown) => error
  );

describe('the kind of a failed call', () => {
  it.each<[TRPC_ERROR_CODE_KEY, TrpcErrorKind]>([
    ['UNAUTHORIZED', 'unauthorized'],
    ['FORBIDDEN', 'forbidden'],
    ['NOT_FOUND', 'notFound'],
    ['CONFLICT', 'conflict'],
    ['PRECONDITION_FAILED', 'conflict'],
    ['BAD_REQUEST', 'invalid'],
    ['PARSE_ERROR', 'invalid'],
    ['UNPROCESSABLE_CONTENT', 'invalid'],
    ['PAYLOAD_TOO_LARGE', 'invalid'],
    ['TOO_MANY_REQUESTS', 'tooMany'],
    ['TIMEOUT', 'unavailable'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
    ['GATEWAY_TIMEOUT', 'unavailable'],
    ['BAD_GATEWAY', 'unavailable'],
    ['INTERNAL_SERVER_ERROR', 'unknown'],
    ['NOT_IMPLEMENTED', 'unknown'],
    ['METHOD_NOT_SUPPORTED', 'unknown'],
  ])('%s is %s, in HttpError.body.kind', async (code, kind) => {
    const error = await rejectionOf(clientOf(serverFetch), code);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ body: { code, kind } });
    expect(errorKindOf(error)).toBe(kind);
  });

  it('follows the status mapError sets, unless it sets the kind too', async () => {
    const conflict = await rejectionOf(clientOf(serverFetch), 'BAD_REQUEST', {
      mapError: () => ({ status: 409 }),
    });
    expect(errorKindOf(conflict)).toBe('conflict');
    const mapped = await rejectionOf(clientOf(serverFetch), 'BAD_REQUEST', {
      mapError: () => ({ status: 409, kind: 'invalid' }),
    });
    expect(errorKindOf(mapped)).toBe('invalid');
  });

  it('reads the status of a gateway’s answer that is not tRPC’s', async () => {
    const error = await rejectionOf(
      {
        query: () =>
          Promise.reject(
            new TRPCClientError('Too many', {
              meta: { response: new Response('Too many', { status: 429 }) },
            })
          ),
        mutation: () => Promise.reject(new Error('unused')),
      },
      'FORBIDDEN'
    );
    expect(errorKindOf(error)).toBe('tooMany');
  });

  it('is network when no response came; the error itself is passed on untouched', async () => {
    const offline = new TypeError('Failed to fetch');
    const error = await rejectionOf(
      clientOf(() => Promise.reject(offline)),
      'FORBIDDEN'
    );
    expect(error).not.toBeInstanceOf(HttpError);
    expect(errorKindOf(error)).toBe('network');
    expect(errorKindOf(offline)).toBe('network');
  });

  it.each<[TRPC_ERROR_CODE_KEY, TrpcErrorKind]>([
    ['UNAUTHORIZED', 'unauthorized'],
    ['CONFLICT', 'conflict'],
    ['BAD_GATEWAY', 'unavailable'],
    ['INTERNAL_SERVER_ERROR', 'unknown'],
  ])(
    'is read from a call made with the tRPC client itself: %s is %s',
    async (code, kind) => {
      const error = await failureOf(clientOf(serverFetch), code);
      expect(error).toBeInstanceOf(TRPCClientError);
      expect(errorKindOf(error)).toBe(kind);
    }
  );

  it('is read from such a call that only a gateway answered, or nobody', async () => {
    // In JSON: of any other answer tRPC's client keeps no status.
    const gateway = clientOf(() =>
      Promise.resolve(Response.json({ message: 'Too many' }, { status: 429 }))
    );
    expect(errorKindOf(await failureOf(gateway, 'CONFLICT'))).toBe('tooMany');
    const offline = clientOf(() =>
      Promise.reject(new TypeError('Failed to fetch'))
    );
    expect(errorKindOf(await failureOf(offline, 'CONFLICT'))).toBe('network');
  });

  it('is unknown for anything else', () => {
    expect(errorKindOf(new Error('boom'))).toBe('unknown');
    expect(errorKindOf(undefined)).toBe('unknown');
    expect(errorKindOf(new HttpError('teapot', 418))).toBe('unknown');
  });

  it('reads the status of an HttpError of another source', () => {
    expect(errorKindOf(new HttpError('gone', 404))).toBe('notFound');
  });
});

describe('isTrpcErrorKind', () => {
  it('accepts the kinds only', () => {
    expect(isTrpcErrorKind('conflict')).toBe(true);
    expect(isTrpcErrorKind('CONFLICT')).toBe(false);
    expect(isTrpcErrorKind(undefined)).toBe(false);
  });
});
