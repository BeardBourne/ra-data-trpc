import { createTRPCUntypedClient, httpLink } from '@trpc/client';
import { type AnyTRPCRouter, initTRPC, TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { createTrpcDataProvider } from '../createTrpcDataProvider.ts';
import { HttpError } from 'ra-core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { getFromAll, listFromAll } from './inMemory.ts';
import { raError, RaError } from './raError.ts';
import { raProcedures } from './raProcedures.ts';

const User = z.object({
  id: z.email(),
  name: z.string().min(1),
  teamId: z.number().int(),
});

type User = z.infer<typeof User>;

const USERS: ReadonlyArray<User> = [
  { id: 'ann@example.com', name: 'Ann', teamId: 1 },
  { id: 'bob@example.com', name: 'Bob', teamId: 2 },
  { id: 'cy@example.com', name: 'Cy', teamId: 1 },
];

// An app's own instance: its root formatter marks the errors it shapes, to show which ones it still gets.
const t = initTRPC
  .context<{ signedIn: boolean }>()
  .create({
    errorFormatter: ({ shape }) => ({
      ...shape,
      data: { ...shape.data, root: true },
    }),
  });

const authed = t.procedure.use(({ ctx, next }) =>
  ctx.signedIn
    ? next({ ctx: { users: USERS } })
    : Promise.reject(new TRPCError({ code: 'UNAUTHORIZED' }))
);

const removed = vi.fn<(id: string) => void>();

const users = raProcedures(authed, { record: User, id: z.email() });

const all = ({ ctx }: { ctx: { users: ReadonlyArray<User> } }) => [
  ...ctx.users,
];

const appRouter = t.router({
  users: t.router({
    ...users.list(listFromAll(all)),
    ...users.get(getFromAll(all)),
    ...users.create(
      User.omit({ id: true }).extend({ email: z.email() }),
      ({ ctx, data: { email, ...data } }) =>
        ctx.users.some(({ id }) => id === email)
          ? raError('CONFLICT', 'users.email_taken', 'email')
          : { id: email, ...data }
    ),
    ...users.update(User.pick({ name: true }), ({ ctx, id, data }) =>
      getFromAll(all)({ ctx, id }).then((user) => ({ ...user, ...data }))
    ),
    ...users.delete(({ ctx, id }) =>
      id === 'cy@example.com'
        ? raError('PRECONDITION_FAILED', 'users.last_admin')
        : getFromAll(all)({ ctx, id }).then((user) => {
            removed(id);
            return user;
          })
    ),
  }),
  members: t.router(
    users.listBy(z.looseObject({ teamId: z.number() }), ({ ctx, ...query }) =>
      listFromAll(({ filter }: { ctx: unknown; filter: { teamId: number } }) =>
        ctx.users.filter(({ teamId }) => teamId === filter.teamId)
      )({ ctx, ...query })
    )
  ),
});

const providerOf = (router: AnyTRPCRouter, signedIn = true) =>
  createTrpcDataProvider(
    createTRPCUntypedClient({
      links: [
        httpLink({
          url: 'http://localhost/trpc',
          fetch: (input, init) =>
            fetchRequestHandler({
              endpoint: '/trpc',
              req: new Request(input, init),
              router,
              createContext: () => ({ signedIn }),
            }),
        }),
      ],
    })
  );

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.unreachable('expected a failure'),
    (error: unknown) => {
      expect(error).toBeInstanceOf(HttpError);
      return z
        .object({
          message: z.string(),
          status: z.number(),
          body: z.looseObject({
            code: z.string(),
            data: z.looseObject({}),
            errors: z.record(z.string(), z.unknown()).optional(),
          }),
        })
        .parse(error);
    }
  );

const page = { pagination: { page: 1, perPage: 10 }, filter: {} };
const byName = { field: 'name', order: 'ASC' } as const;

describe('raProcedures', () => {
  it('lists, sorts, filters and pages over the app procedure', async () => {
    const { data, total } = await providerOf(appRouter).getList('users', {
      pagination: { page: 1, perPage: 1 },
      sort: { field: 'name', order: 'DESC' },
      filter: { teamId: 1 },
    });

    expect(data).toEqual([USERS[2]]);
    expect(total).toBe(2);
  });

  it('answers getManyReference from a list whose filter names the target', async () => {
    const { data } = await providerOf(appRouter).getManyReference('members', {
      target: 'teamId',
      id: 2,
      ...page,
      sort: byName,
    });

    expect(data).toEqual([USERS[1]]);
  });

  it('refuses a reference list without its target with 400 on the filter', async () => {
    const failure = await failureOf(
      providerOf(appRouter).getList('members', { ...page, sort: byName })
    );

    expect(failure.status).toBe(400);
    expect(failure.body.errors).toHaveProperty(['filter.teamId']);
  });

  it('gets one, and many as one get each', async () => {
    const provider = providerOf(appRouter);

    await expect(
      provider.getOne('users', { id: 'bob@example.com' })
    ).resolves.toEqual({ data: USERS[1] });
    await expect(
      provider.getMany('users', { ids: ['cy@example.com', 'ann@example.com'] })
    ).resolves.toEqual({ data: [USERS[2], USERS[0]] });
  });

  it('answers 404 with react-admin’s own message for a missing record', async () => {
    const failure = await failureOf(
      providerOf(appRouter).getOne('users', { id: 'nobody@example.com' })
    );

    expect(failure).toMatchObject({
      status: 404,
      message: 'ra.notification.item_doesnt_exist',
    });
  });

  it('refuses an id its schema rejects with 400', async () => {
    const failure = await failureOf(
      providerOf(appRouter).getOne('users', { id: 'not-an-email' })
    );

    expect(failure.status).toBe(400);
  });

  it('puts an invalid value of the form under its field', async () => {
    const failure = await failureOf(
      providerOf(appRouter).create('users', {
        data: { email: 'dan@example.com', name: '', teamId: 1 },
      })
    );

    expect(failure.status).toBe(400);
    expect(Object.keys(failure.body.errors ?? {})).toEqual(['name']);
  });

  it('puts a RaError with a field under that field, with its key and code', async () => {
    const failure = await failureOf(
      providerOf(appRouter).create('users', {
        data: { email: 'ann@example.com', name: 'Ann', teamId: 1 },
      })
    );

    expect(failure).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT', errors: { email: 'users.email_taken' } },
    });
  });

  it('answers a RaError without a field with its key as the message, through the root formatter', async () => {
    const failure = await failureOf(
      providerOf(appRouter).delete('users', {
        id: 'cy@example.com',
        previousData: USERS[2],
      })
    );

    expect(failure).toMatchObject({
      status: 412,
      message: 'users.last_admin',
      body: { code: 'PRECONDITION_FAILED', data: { root: true } },
    });
    expect(failure.body.errors).toBeUndefined();
  });

  it('creates and updates with only the fields `data` keeps', async () => {
    const provider = providerOf(appRouter);

    await expect(
      provider.create('users', {
        data: { email: 'dan@example.com', name: 'Dan', teamId: 3, admin: true },
      })
    ).resolves.toEqual({
      data: { id: 'dan@example.com', name: 'Dan', teamId: 3 },
    });
    await expect(
      provider.update('users', {
        id: 'ann@example.com',
        data: { ...USERS[0], name: 'Anne', teamId: 9 },
        previousData: USERS[0],
      })
    ).resolves.toEqual({ data: { ...USERS[0], name: 'Anne' } });
  });

  it('updates many as one update each, and answers the ids', async () => {
    await expect(
      providerOf(appRouter).updateMany('users', {
        ids: ['ann@example.com', 'bob@example.com'],
        data: { name: 'Same' },
      })
    ).resolves.toEqual({ data: ['ann@example.com', 'bob@example.com'] });
  });

  it('deletes many one at a time, and stops at the first refusal', async () => {
    removed.mockClear();

    const failure = await failureOf(
      providerOf(appRouter).deleteMany('users', {
        ids: ['ann@example.com', 'cy@example.com', 'bob@example.com'],
      })
    );

    expect(failure.status).toBe(412);
    expect(removed.mock.calls).toEqual([['ann@example.com']]);
  });

  it('runs the app procedure’s middlewares first', async () => {
    const failure = await failureOf(
      providerOf(appRouter, false).getList('users', { ...page, sort: byName })
    );

    expect(failure.status).toBe(401);
  });
});

describe('RaError', () => {
  it('is a TRPCError whose message is its key', () => {
    const error = new RaError({
      code: 'CONFLICT',
      key: 'users.email_taken',
      field: 'email',
    });

    expect(error).toBeInstanceOf(TRPCError);
    expect(error).toMatchObject({
      code: 'CONFLICT',
      message: 'users.email_taken',
      key: 'users.email_taken',
      field: 'email',
    });
  });
});
