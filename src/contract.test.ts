import { createTRPCUntypedClient, httpLink } from '@trpc/client';
import { initTRPC, TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import type { DataProvider } from 'ra-core';
import fakeRestProvider from 'ra-data-fakerest';
import { z } from 'zod';
import { contractSeed, describeDataProviderContract } from './test/contract.ts';
import { createTrpcDataProvider } from './createTrpcDataProvider.ts';
import { listInMemory } from './listInMemory.ts';
import {
  raCreateInput,
  raDeleteInput,
  raDeleteManyInput,
  raGetInput,
  raGetManyInput,
  raIdsOutput,
  raListInput,
  raListOutput,
  raRecord,
  raUpdateInput,
  raUpdateManyInput,
} from './schemas.ts';

/*
 * The same contract runs against react-admin's in-memory `ra-data-fakerest`
 * (the oracle) and against this provider talking to an in-memory tRPC router,
 * which filters, sorts and pages with `listInMemory`. If both pass, they behave
 * alike for everything the contract covers.
 */

type Rec = z.infer<typeof raRecord>;

const notFound = (id: string | number) =>
  new TRPCError({ code: 'NOT_FOUND', message: `No item with id ${id}` });

const buildRouter = (initial: ReadonlyArray<Rec>) => {
  const t = initTRPC.create();
  let records = initial.map((r) => ({ ...r }));
  const find = (id: string | number) => {
    const found = records.find((r) => r.id === id);
    if (!found) {
      throw notFound(id);
    }
    return found;
  };
  return t.router({
    list: t.procedure
      .input(raListInput)
      .output(raListOutput(raRecord))
      .query(({ input }) => listInMemory(records, input)),
    get: t.procedure
      .input(raGetInput)
      .output(raRecord)
      .query(({ input }) => ({ ...find(input.id) })),
    getMany: t.procedure
      .input(raGetManyInput)
      .output(z.array(raRecord))
      .query(({ input }) => input.ids.map((id) => ({ ...find(id) }))),
    create: t.procedure
      .input(raCreateInput)
      .output(raRecord)
      .mutation(({ input }) => {
        const maxId = Math.max(
          0,
          ...records.map((r) => (typeof r.id === 'number' ? r.id : 0))
        );
        const created = { ...input.data, id: maxId + 1 };
        records = [...records, created];
        return created;
      }),
    update: t.procedure
      .input(raUpdateInput)
      .output(raRecord)
      .mutation(({ input }) => {
        const updated = { ...find(input.id), ...input.data, id: input.id };
        records = records.map((r) => (r.id === input.id ? updated : r));
        return updated;
      }),
    updateMany: t.procedure
      .input(raUpdateManyInput)
      .output(raIdsOutput)
      .mutation(({ input }) => {
        input.ids.forEach(find);
        records = records.map((r) =>
          input.ids.includes(r.id) ? { ...r, ...input.data, id: r.id } : r
        );
        return input.ids;
      }),
    delete: t.procedure
      .input(raDeleteInput)
      .output(raRecord)
      .mutation(({ input }) => {
        const removed = find(input.id);
        records = records.filter((r) => r.id !== input.id);
        return removed;
      }),
    deleteMany: t.procedure
      .input(raDeleteManyInput)
      .output(raIdsOutput)
      .mutation(({ input }) => {
        input.ids.forEach(find);
        records = records.filter((r) => !input.ids.includes(r.id));
        return input.ids;
      }),
  });
};

const makeTrpcProvider = (): DataProvider => {
  const appRouter = initTRPC
    .create()
    .router({
      posts: buildRouter(contractSeed.posts),
      comments: buildRouter(contractSeed.comments),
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
  return createTrpcDataProvider(client);
};

describeDataProviderContract('ra-data-fakerest (oracle)', () =>
  fakeRestProvider(structuredClone(contractSeed))
);
describeDataProviderContract('ra-data-trpc', makeTrpcProvider);
