import { initTRPC } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { raResource } from './raResource.ts';

const Event = z.object({ id: z.number(), at: z.number() });

type Event = z.infer<typeof Event>;

const t = initTRPC.create();

/** Seven events, newest first, read as a keyset source does: from the id after the cursor, `limit` at a time. */
const EVENTS: ReadonlyArray<Event> = [7, 6, 5, 4, 3, 2, 1].map((id) => ({
  id,
  at: id * 10,
}));

const pageOf = vi.fn(
  ({ cursor, limit }: { cursor: string | undefined; limit: number }) => {
    const from =
      cursor === undefined
        ? 0
        : EVENTS.findIndex(({ id }) => String(id) === cursor);
    const data = EVENTS.slice(from, from + limit);
    const next = EVENTS[from + limit];
    return {
      data,
      nextCursor: next === undefined ? undefined : String(next.id),
    };
  }
);

const events = raResource(t.procedure, {
  record: Event,
  id: z.number(),
  page: ({ cursor, limit }) => pageOf({ cursor, limit }),
  one: ({ id }) => ({ id, at: id * 10 }),
});

const caller = t.createCallerFactory(
  t.router({ events: t.router({ ...events.list(), ...events.get() }) })
)({});

const query = (page: number, cursor?: string) => ({
  pagination: { page, perPage: 3 },
  sort: { field: 'at', order: 'DESC' } as const,
  filter: {},
  cursor,
});

describe('raResource with `page`', () => {
  it('answers a page with pageInfo and the next cursor, and no total', async () => {
    pageOf.mockClear();

    await expect(caller.events.list(query(1))).resolves.toEqual({
      data: [7, 6, 5].map((id) => ({ id, at: id * 10 })),
      pageInfo: { hasNextPage: true, hasPreviousPage: false },
      nextCursor: '4',
    });
    expect(pageOf).toHaveBeenCalledTimes(1);
  });

  it('reads one page from the cursor it is given', async () => {
    pageOf.mockClear();

    await expect(caller.events.list(query(3, '1'))).resolves.toEqual({
      data: [{ id: 1, at: 10 }],
      pageInfo: { hasNextPage: false, hasPreviousPage: true },
    });
    expect(pageOf).toHaveBeenCalledTimes(1);
  });

  it('without the cursor, reads the pages before to find the page', async () => {
    pageOf.mockClear();

    await expect(caller.events.list(query(2))).resolves.toEqual({
      data: [4, 3, 2].map((id) => ({ id, at: id * 10 })),
      pageInfo: { hasNextPage: true, hasPreviousPage: true },
      nextCursor: '1',
    });
    expect(pageOf.mock.calls.map(([{ cursor }]) => cursor)).toEqual([
      undefined,
      '4',
    ]);
  });

  it('answers an empty page past the end', async () => {
    await expect(caller.events.list(query(5))).resolves.toEqual({
      data: [],
      pageInfo: { hasNextPage: false, hasPreviousPage: true },
    });
  });

  it('gets one by `one`', async () => {
    await expect(caller.events.get({ id: 4 })).resolves.toEqual({
      id: 4,
      at: 40,
    });
  });

  it('without `one`, lists and answers NOT_FOUND to `get`', async () => {
    const listOnly = raResource(t.procedure, {
      record: Event,
      id: z.number(),
      page: ({ cursor, limit }) => pageOf({ cursor, limit }),
    });
    const listOnlyCaller = t.createCallerFactory(
      t.router({
        listOnly: t.router({ ...listOnly.list(), ...listOnly.get() }),
      })
    )({});

    await expect(listOnlyCaller.listOnly.list(query(1))).resolves.toMatchObject(
      { data: [{ id: 7 }, { id: 6 }, { id: 5 }] }
    );
    await expect(listOnlyCaller.listOnly.get({ id: 4 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
