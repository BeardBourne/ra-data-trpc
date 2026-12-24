// @vitest-environment jsdom
import { createTRPCUntypedClient, httpLink } from '@trpc/client';
import { initTRPC } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { CoreAdminContext, useListController } from 'ra-core';
import { createElement as h, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createTrpcDataProvider,
  type TrpcTransport,
} from './createTrpcDataProvider.ts';
import { raResource } from './server/index.ts';

/*
 * A list that pages by cursor, end to end: `raResource({ page })` on the server, a real tRPC client, the provider, and
 * ra-core's list controller, which pages it with `pageInfo` and no total.
 */

const Event = z.object({ id: z.number(), at: z.number() });

const t = initTRPC.create();

// Seven events, newest first; a page starts after the id its cursor names.
const EVENT_IDS = [7, 6, 5, 4, 3, 2, 1];

const events = raResource(t.procedure, {
  record: Event,
  id: z.number(),
  page: ({ cursor, limit }) => {
    const from = cursor === undefined ? 0 : EVENT_IDS.indexOf(Number(cursor));
    const next = EVENT_IDS[from + limit];
    return {
      data: EVENT_IDS.slice(from, from + limit).map((id) => ({
        id,
        at: id * 10,
      })),
      nextCursor: next === undefined ? undefined : String(next),
    };
  },
});

const appRouter = t.router({ events: t.router(events.list()) });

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

const query = vi.fn<TrpcTransport['query']>((path, input, opts) =>
  client.query(path, input, opts)
);

const wrapper = ({ children }: { children: ReactNode }) =>
  h(CoreAdminContext, {
    dataProvider: createTrpcDataProvider({
      query,
      mutation: (path, input) => client.mutation(path, input),
    }),
    children,
  });

afterEach(cleanup);

const idsOf = (data: ReadonlyArray<{ id: unknown }> | undefined) =>
  data?.map(({ id }) => id);

describe("ra-core's list controller over a list that pages by cursor", () => {
  it('pages next and previous from pageInfo, without a total', async () => {
    const { result } = renderHook(
      () =>
        useListController({
          resource: 'events',
          perPage: 3,
          sort: { field: 'at', order: 'DESC' },
          disableSyncWithLocation: true,
        }),
      { wrapper }
    );

    await waitFor(() => {
      expect(idsOf(result.current.data)).toEqual([7, 6, 5]);
    });
    expect(result.current.total).toBeUndefined();
    expect(result.current).toMatchObject({
      hasNextPage: true,
      hasPreviousPage: false,
    });

    act(() => {
      result.current.setPage(2);
    });
    await waitFor(() => {
      expect(idsOf(result.current.data)).toEqual([4, 3, 2]);
    });
    expect(result.current).toMatchObject({
      hasNextPage: true,
      hasPreviousPage: true,
    });
    // The cursor page 1 answered, sent back for page 2.
    expect(query.mock.lastCall?.[1]).toMatchObject({
      pagination: { page: 2 },
      cursor: '4',
    });

    act(() => {
      result.current.setPage(3);
    });
    await waitFor(() => {
      expect(idsOf(result.current.data)).toEqual([1]);
    });
    expect(result.current).toMatchObject({
      hasNextPage: false,
      hasPreviousPage: true,
    });

    act(() => {
      result.current.setPage(2);
    });
    await waitFor(() => {
      expect(idsOf(result.current.data)).toEqual([4, 3, 2]);
    });
    expect(result.current).toMatchObject({
      hasNextPage: true,
      hasPreviousPage: true,
    });
  });

  it('jumps to a page whose cursor it does not know, as after a reload or a link', async () => {
    const { result } = renderHook(
      () =>
        useListController({
          resource: 'events',
          perPage: 3,
          sort: { field: 'at', order: 'DESC' },
          filter: { reload: true },
          disableSyncWithLocation: true,
          storeKey: false,
        }),
      { wrapper }
    );
    await waitFor(() => {
      expect(idsOf(result.current.data)).toEqual([7, 6, 5]);
    });
    act(() => {
      result.current.setPage(3);
    });
    await waitFor(() => {
      expect(idsOf(result.current.data)).toEqual([1]);
    });
    expect(result.current).toMatchObject({
      hasNextPage: false,
      hasPreviousPage: true,
    });
  });
});
