import {
  createTRPCUntypedClient,
  httpLink,
  TRPCClientError,
} from '@trpc/client';
import { initTRPC, TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { HttpError } from 'ra-core';
import { describe, expect, it, vi } from 'vitest';
import { z, ZodError } from 'zod';
import {
  createTrpcDataProvider,
  type TrpcDataProviderOptions,
  type TrpcTransport,
} from './createTrpcDataProvider.ts';
import { raRecord, raUpdateInput } from './schemas.ts';

const post = z.object({
  title: z.string().min(3, 'too short'),
  tags: z.array(z.string().min(1, 'empty tag')).optional(),
  author: z.object({ name: z.string().min(1, 'no name') }).optional(),
});

const updateInput = raUpdateInput
  .extend({ data: post })
  .refine(({ data }) => data.title !== 'taken', 'title already used');

type ZodErrorFormat = 'treeify' | 'flatten' | 'issues' | 'none' | 'absent';

const zodErrorOf = (format: ZodErrorFormat, error: ZodError) => {
  switch (format) {
    case 'treeify':
      return z.treeifyError(error);
    case 'flatten':
      return z.flattenError(error);
    case 'issues':
      return error.issues;
    case 'none':
    case 'absent':
      return null;
    default:
      throw new Error(`Unknown format: ${format satisfies never}`);
  }
};

/** A provider talking, in process, to a router whose errorFormatter adds `zodError` in the given format. */
const serverProvider = (
  format: ZodErrorFormat,
  options?: TrpcDataProviderOptions
) => {
  const t = initTRPC.create({
    isDev: false,
    // `absent`: tRPC's default shape, without the key.
    errorFormatter: ({ shape, error }) =>
      format === 'absent'
        ? shape
        : {
            ...shape,
            data: {
              ...shape.data,
              zodError:
                error.cause instanceof ZodError
                  ? zodErrorOf(format, error.cause)
                  : null,
            },
          },
  });
  const appRouter = t.router({
    posts: t.router({
      update: t.procedure
        .input(updateInput)
        .output(raRecord)
        .mutation(({ input }) => {
          switch (input.data.title) {
            case 'locked':
              throw new TRPCError({ code: 'FORBIDDEN' });
            case 'clash':
              throw new TRPCError({
                code: 'CONFLICT',
                message: 'Someone else saved first',
              });
            default:
              return { id: input.id, ...input.data };
          }
        }),
      get: t.procedure.query(() => {
        throw new TRPCError({ code: 'NOT_FOUND' });
      }),
    }),
  });
  const client = createTRPCUntypedClient<typeof appRouter>({
    links: [
      httpLink({
        url: 'http://localhost/trpc',
        fetch: (input, init) =>
          fetchRequestHandler({
            endpoint: '/trpc',
            req: new Request(input, init),
            router: appRouter,
            createContext: () => ({}),
          }),
      }),
    ],
  });
  return createTrpcDataProvider(client, options);
};

const update = (
  provider: ReturnType<typeof createTrpcDataProvider>,
  data: Record<string, unknown>
) =>
  provider.update('posts', { id: 1, data, previousData: { id: 1 } }).then(
    () => expect.unreachable('the update should fail'),
    (error: unknown) =>
      error instanceof HttpError
        ? error
        : expect.unreachable(`not an HttpError: ${String(error)}`)
  );

/** `HttpError.body` is `any`. */
const errorsOf = (error: HttpError) =>
  z.object({ errors: z.unknown().optional() }).parse(error.body).errors;

const rejectingTransport = (error: unknown): TrpcTransport => ({
  query: () => Promise.reject(error),
  mutation: () => Promise.reject(error),
});

describe('validation errors from data.zodError', () => {
  it.each(['treeify', 'issues'] as const)(
    'puts the first message of each field in body.errors (%s)',
    async (format) => {
      const error = await update(serverProvider(format), { title: 'x' });
      expect(error.status).toBe(400);
      expect(error.message).toBe('ra.message.invalid_form');
      expect(error.body).toMatchObject({
        code: 'BAD_REQUEST',
        errors: { title: 'too short' },
      });
    }
  );

  it('joins nested paths with "." (treeify and issues)', async () => {
    const data = { title: 'x', tags: ['ok', ''], author: { name: '' } };
    const expected = {
      title: 'too short',
      'tags.1': 'empty tag',
      'author.name': 'no name',
    };
    const [tree, issues] = await Promise.all([
      update(serverProvider('treeify'), data),
      update(serverProvider('issues'), data),
    ]);
    expect(errorsOf(tree)).toEqual(expected);
    expect(errorsOf(issues)).toEqual(expected);
  });

  // flattenError keeps only the first level, which here is the `data` wrapper;
  // it suits procedures that take the form's values as their whole input.
  it('reads flattenError from a procedure taking the values unwrapped', async () => {
    const error = TRPCClientError.from({
      error: {
        code: -32_600,
        message: '[...]',
        data: {
          code: 'BAD_REQUEST',
          httpStatus: 400,
          zodError: {
            formErrors: ['title already used'],
            fieldErrors: { title: ['too short', 'too plain'], tags: [] },
          },
        },
      },
    });
    const rejected = await update(
      createTrpcDataProvider(rejectingTransport(error)),
      { title: 'x' }
    );
    expect(errorsOf(rejected)).toEqual({
      title: 'too short',
      root: { serverError: 'title already used' },
    });
  });

  it('reports an error on the whole input as root.serverError', async () => {
    const error = await update(serverProvider('treeify'), { title: 'taken' });
    expect(errorsOf(error)).toEqual({
      root: { serverError: 'title already used' },
    });
  });

  it("reads tRPC's default error shape, which has no zodError key", async () => {
    const error = await update(serverProvider('absent'), { title: 'locked' });
    expect(error.status).toBe(403);
    expect(error.body).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('leaves body.errors out when the server sends no zodError', async () => {
    const error = await update(serverProvider('none'), { title: 'x' });
    expect(error.status).toBe(400);
    expect(errorsOf(error)).toBeUndefined();
  });
});

describe('status and message', () => {
  it('rejects with the status of the tRPC code', async () => {
    const error = await update(serverProvider('none'), { title: 'locked' });
    expect(error.status).toBe(403);
    expect(error.message).toBe('ra.notification.not_authorized');
    expect(error.body).toMatchObject({ code: 'FORBIDDEN' });
  });

  it("keeps the server's own message", async () => {
    const error = await update(serverProvider('none'), { title: 'clash' });
    expect(error.status).toBe(409);
    expect(error.message).toBe('Someone else saved first');
  });

  it('maps queries too', async () => {
    await expect(
      serverProvider('none').getOne('posts', { id: 1 })
    ).rejects.toMatchObject({
      status: 404,
      message: 'ra.notification.item_doesnt_exist',
    });
  });

  it("uses the HTTP status of a response that isn't tRPC's", async () => {
    const error = new TRPCClientError('Unexpected token', {
      meta: { response: new Response('Unauthorized', { status: 401 }) },
    });
    await expect(
      createTrpcDataProvider(rejectingTransport(error)).getOne('posts', {
        id: 1,
      })
    ).rejects.toMatchObject({
      status: 401,
      message: 'ra.notification.not_authorized',
    });
  });

  it('passes errors with no status through untouched', async () => {
    const network = new TRPCClientError('Failed to fetch');
    const plain = new Error('boom');
    await expect(
      createTrpcDataProvider(rejectingTransport(network)).getOne('posts', {
        id: 1,
      })
    ).rejects.toBe(network);
    await expect(
      createTrpcDataProvider(rejectingTransport(plain)).getOne('posts', {
        id: 1,
      })
    ).rejects.toBe(plain);
  });
});

describe('mapError', () => {
  it('overrides the message per call and sees the failure', async () => {
    const mapError = vi.fn<NonNullable<TrpcDataProviderOptions['mapError']>>(
      (failure, { procedure }) =>
        failure.code === 'CONFLICT' && procedure === 'update'
          ? { message: 'app.posts.conflict' }
          : undefined
    );
    const provider = serverProvider('none', { mapError });
    const conflict = await update(provider, { title: 'clash' });
    expect(conflict.message).toBe('app.posts.conflict');
    expect(conflict.status).toBe(409);
    expect(mapError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'CONFLICT',
        status: 409,
        message: 'Someone else saved first',
      }),
      { resource: 'posts', procedure: 'update', path: 'posts.update' }
    );
    const forbidden = await update(provider, { title: 'locked' });
    expect(forbidden.message).toBe('ra.notification.not_authorized');
  });

  it('turns a domain error into a field error', async () => {
    const provider = serverProvider('none', {
      mapError: ({ code }) =>
        code === 'CONFLICT'
          ? { fieldErrors: { title: 'app.posts.title_taken' } }
          : undefined,
    });
    const error = await update(provider, { title: 'clash' });
    expect(error.message).toBe('ra.message.invalid_form');
    expect(errorsOf(error)).toEqual({ title: 'app.posts.title_taken' });
  });

  it('can replace the field errors and drop the form error', async () => {
    const provider = serverProvider('treeify', {
      mapError: ({ fieldErrors }) => ({
        fieldErrors: { ...fieldErrors, title: 'app.posts.title_invalid' },
        formError: undefined,
      }),
    });
    const [field, form] = await Promise.all([
      update(provider, { title: 'x' }),
      update(provider, { title: 'taken' }),
    ]);
    expect(errorsOf(field)).toEqual({ title: 'app.posts.title_invalid' });
    expect(errorsOf(form)).toEqual({ title: 'app.posts.title_invalid' });
  });

  it('uses an HttpError it returns as is', async () => {
    const replacement = new HttpError('custom', 418, { errors: {} });
    const provider = serverProvider('none', { mapError: () => replacement });
    expect(await update(provider, { title: 'clash' })).toBe(replacement);
  });

  it('can keep the original error', async () => {
    const provider = serverProvider('none', {
      mapError: ({ error }) => (error instanceof Error ? error : undefined),
    });
    await expect(
      provider.update('posts', {
        id: 1,
        data: { title: 'clash' },
        previousData: { id: 1 },
      })
    ).rejects.toBeInstanceOf(TRPCClientError);
  });
});
