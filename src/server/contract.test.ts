import { createTRPCUntypedClient, httpLink } from '@trpc/client';
import { initTRPC } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { createTrpcDataProvider } from '../createTrpcDataProvider.ts';
import {
  contractSeed,
  describeDataProviderContract,
} from '../test/contract.ts';
import { raIdentifier, raRecord } from '../schemas.ts';
import type { DataProvider } from 'ra-core';
import { z } from 'zod';
import { getFromAll, listFromAll } from './inMemory.ts';
import { raProcedures } from './raProcedures.ts';
import { raResource } from './raResource.ts';

/*
 * ra-data-trpc's DataProvider contract, against routers built with `raProcedures`, and with `raResource`, over an
 * in-memory table each, behind a middleware that puts the table in the context, as an app's auth middleware would put
 * its session.
 */

type Rec = z.infer<typeof raRecord>;

const tableOf = (seed: ReadonlyArray<Rec>) => {
  let rows = seed.map((row) => ({ ...row }));
  return {
    all: () => rows,
    insert: (row: Record<string, unknown>) => {
      const created = {
        ...row,
        id: Math.max(0, ...rows.map(({ id }) => Number(id))) + 1,
      };
      rows = [...rows, created];
      return created;
    },
    replace: (row: Rec) => {
      rows = rows.map((old) => (old.id === row.id ? row : old));
      return row;
    },
    remove: (row: Rec) => {
      rows = rows.filter(({ id }) => id !== row.id);
      return row;
    },
  };
};

type Table = ReturnType<typeof tableOf>;

const t = initTRPC.context<{ token: string }>().create();

const authed = t.procedure.use(({ ctx, next }) =>
  next({ ctx: { user: ctx.token } })
);

const resourceRouter = (table: Table) => {
  const procedures = raProcedures(
    authed.use(({ next }) => next({ ctx: { table } })),
    { record: raRecord, id: raIdentifier }
  );
  const get = getFromAll(({ ctx }: { ctx: { table: Table } }) =>
    ctx.table.all()
  );
  return t.router({
    ...procedures.list(listFromAll(({ ctx }) => ctx.table.all())),
    ...procedures.get(get),
    ...procedures.create(z.record(z.string(), z.unknown()), ({ ctx, data }) =>
      ctx.table.insert(data)
    ),
    ...procedures.update(
      z.record(z.string(), z.unknown()),
      async ({ ctx, id, data }) =>
        ctx.table.replace({ ...(await get({ ctx, id })), ...data, id })
    ),
    ...procedures.delete(async ({ ctx, id }) =>
      ctx.table.remove(await get({ ctx, id }))
    ),
  });
};

const declaredRouter = (table: Table) => {
  const resource = raResource(
    authed.use(({ next }) => next({ ctx: { table } })),
    { record: raRecord, id: raIdentifier, all: ({ ctx }) => ctx.table.all() }
  );
  const fields = z.record(z.string(), z.unknown());
  const rowOf = (id: Rec['id']) =>
    table.all().find((row) => row.id === id) ?? { id };
  return t.router({
    ...resource.list(),
    ...resource.get(),
    ...resource.create(fields, ({ ctx, data }) => ctx.table.insert(data)),
    ...resource.update(fields, ({ ctx, id, data }) =>
      ctx.table.replace({ ...rowOf(id), ...data, id })
    ),
    ...resource.delete(({ ctx, id }) => ctx.table.remove(rowOf(id))),
  });
};

const providerOf = (routerOf: typeof resourceRouter) => (): DataProvider => {
  const appRouter = t.router({
    posts: routerOf(tableOf(contractSeed.posts)),
    comments: routerOf(tableOf(contractSeed.comments)),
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
            createContext: () => ({ token: 'signed-in' }),
          }),
      }),
    ],
  });
  return createTrpcDataProvider(client);
};

describeDataProviderContract(
  'ra-data-trpc/server (raProcedures)',
  providerOf(resourceRouter)
);
describeDataProviderContract(
  'ra-data-trpc/server (raResource)',
  providerOf(declaredRouter)
);
