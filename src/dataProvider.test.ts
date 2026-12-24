import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createTrpcDataProvider,
  type TrpcMutation,
  type TrpcTransport,
} from './createTrpcDataProvider.ts';

type Call = {
  kind: 'query' | 'mutation';
  path: string;
  input: unknown;
  signal: AbortSignal | undefined;
};

const recordingTransport = (respond: (path: string) => unknown) => {
  const calls: Array<Call> = [];
  const handle =
    (kind: Call['kind']): TrpcTransport['query'] =>
    (path, input, opts) => {
      calls.push({ kind, path, input, signal: opts?.signal });
      return Promise.resolve(respond(path));
    };
  const transport: TrpcTransport = {
    query: handle('query'),
    mutation: handle('mutation'),
  };
  return { transport, calls };
};

const pagination = { page: 2, perPage: 5 };
const sort = { field: 'id', order: 'DESC' } as const;

describe('procedure paths and inputs', () => {
  it('maps every method to the conventional procedure', async () => {
    const { transport, calls } = recordingTransport((path) =>
      path.endsWith('List') || path.endsWith('.list')
        ? { data: [], total: 0 }
        : path.endsWith('getMany')
          ? []
          : path.endsWith('Many')
            ? [1]
            : { id: 1 }
    );
    const provider = createTrpcDataProvider(transport);
    await provider.getList('posts', { pagination, sort, filter: { a: 1 } });
    await provider.getOne('posts', { id: 1 });
    await provider.getMany('posts', { ids: [1] });
    await provider.getManyReference('posts', {
      target: 'author_id',
      id: 7,
      pagination,
      sort,
      filter: { a: 1 },
    });
    await provider.create('posts', { data: { t: 1 } });
    await provider.update('posts', {
      id: 1,
      data: { t: 2 },
      previousData: { id: 1, t: 1 },
    });
    await provider.updateMany('posts', { ids: [1], data: { t: 3 } });
    await provider.delete('posts', { id: 1, previousData: { id: 1 } });
    await provider.deleteMany('posts', { ids: [1] });
    expect(
      calls.map(({ kind, path, input }) => ({ kind, path, input }))
    ).toEqual([
      {
        kind: 'query',
        path: 'posts.list',
        input: { pagination, sort, filter: { a: 1 } },
      },
      { kind: 'query', path: 'posts.get', input: { id: 1 } },
      { kind: 'query', path: 'posts.getMany', input: { ids: [1] } },
      {
        kind: 'query',
        path: 'posts.list',
        input: { pagination, sort, filter: { a: 1, author_id: 7 } },
      },
      { kind: 'mutation', path: 'posts.create', input: { data: { t: 1 } } },
      {
        kind: 'mutation',
        path: 'posts.update',
        input: { id: 1, data: { t: 2 }, previousData: { id: 1, t: 1 } },
      },
      {
        kind: 'mutation',
        path: 'posts.updateMany',
        input: { ids: [1], data: { t: 3 } },
      },
      {
        kind: 'mutation',
        path: 'posts.delete',
        input: { id: 1, previousData: { id: 1 } },
      },
      { kind: 'mutation', path: 'posts.deleteMany', input: { ids: [1] } },
    ]);
  });

  it('defaults missing pagination, sort and filter like ra-data-simple-rest', async () => {
    const { transport, calls } = recordingTransport(() => ({
      data: [],
      total: 0,
    }));
    await createTrpcDataProvider(transport).getList('posts', {});
    expect(calls[0]?.input).toEqual({
      pagination: { page: 1, perPage: 10 },
      sort: { field: 'id', order: 'ASC' },
      filter: {},
    });
  });

  it('applies routerPaths and per-resource procedure renames', async () => {
    const { transport, calls } = recordingTransport(() => ({
      data: [],
      total: 0,
    }));
    const provider = createTrpcDataProvider(transport, {
      routerPaths: { devices: 'admin.device' },
      procedures: { devices: { list: 'search' } },
    });
    await provider.getList('devices', { pagination, sort, filter: {} });
    await provider.getList('posts', { pagination, sort, filter: {} });
    expect(calls.map((c) => c.path)).toEqual([
      'admin.device.search',
      'posts.list',
    ]);
  });

  it('lets resolvePath win and fall back when it returns undefined', async () => {
    const { transport, calls } = recordingTransport(() => ({
      data: [],
      total: 0,
    }));
    const provider = createTrpcDataProvider(transport, {
      resolvePath: (resource, procedure) =>
        resource === 'x' ? `custom.${procedure}` : undefined,
    });
    await provider.getList('x', { pagination, sort, filter: {} });
    await provider.getList('y', { pagination, sort, filter: {} });
    expect(calls.map((c) => c.path)).toEqual(['custom.list', 'y.list']);
  });

  it('forwards the abort signal to queries', async () => {
    const { transport, calls } = recordingTransport(() => ({ id: 1 }));
    const controller = new AbortController();
    await createTrpcDataProvider(transport).getOne('posts', {
      id: 1,
      signal: controller.signal,
    });
    expect(calls[0]?.signal).toBe(controller.signal);
  });
});

const failing = (response: unknown) =>
  createTrpcDataProvider(recordingTransport(() => response).transport);

describe('response validation', () => {
  it('names the procedure when list returns the wrong shape', async () => {
    await expect(
      failing([{ id: 1 }]).getList('posts', { pagination, sort, filter: {} })
    ).rejects.toThrow(/"posts\.list" returned an unexpected shape/);
  });

  it('rejects a record without id', async () => {
    await expect(
      failing({ title: 'x' }).getOne('posts', { id: 1 })
    ).rejects.toThrow(/"posts\.get".*`id`/s);
  });

  it('rejects a non-array getMany result', async () => {
    await expect(
      failing({ id: 1 }).getMany('posts', { ids: [1] })
    ).rejects.toThrow(/"posts\.getMany"/);
  });

  it('rejects non-id entries from deleteMany', async () => {
    await expect(
      failing([{ id: 1 }]).deleteMany('posts', { ids: [1] })
    ).rejects.toThrow(/"posts\.deleteMany"/);
  });

  it('rejects a negative total', async () => {
    await expect(
      failing({ data: [], total: -1 }).getList('posts', {
        pagination,
        sort,
        filter: {},
      })
    ).rejects.toThrow(/total/);
  });
});

const cursorList = (input: unknown) =>
  z
    .object({ pagination: z.object({ page: z.number() }) })
    .transform(({ pagination: { page } }) => ({
      data: [{ id: page }],
      pageInfo: { hasNextPage: page < 3, hasPreviousPage: page > 1 },
      nextCursor: page < 3 ? `after-${String(page)}` : undefined,
    }))
    .parse(input);

const pageOf = (page: number) => ({
  pagination: { page, perPage: 1 },
  sort,
  filter: {},
});

const cursorTransport = () => {
  const calls: Array<{ path: string; input: unknown }> = [];
  const query: TrpcTransport['query'] = (path, input) => {
    calls.push({ path, input });
    return Promise.resolve(cursorList(input));
  };
  return { transport: { query, mutation: query }, calls };
};

describe('lists that page by cursor', () => {
  it('answers pageInfo, and sends the cursor the page before answered', async () => {
    const { transport, calls } = cursorTransport();
    const provider = createTrpcDataProvider(transport);

    await expect(provider.getList('events', pageOf(1))).resolves.toEqual({
      data: [{ id: 1 }],
      pageInfo: { hasNextPage: true, hasPreviousPage: false },
    });
    await provider.getList('events', pageOf(2));
    // Another list (its filter differs) has no cursor of its own yet.
    await provider.getList('events', { ...pageOf(2), filter: { a: 1 } });

    expect(calls.map(({ input }) => input)).toEqual([
      pageOf(1),
      { ...pageOf(2), cursor: 'after-1' },
      { ...pageOf(2), filter: { a: 1 } },
    ]);
  });

  it('asks a page without a known cursor by its number alone', async () => {
    const { transport, calls } = cursorTransport();
    const provider = createTrpcDataProvider(transport);

    await provider.getList('events', pageOf(3));

    expect(calls.map(({ input }) => input)).toEqual([pageOf(3)]);
  });
});

describe('onMutated', () => {
  it('is told each successful write, with its path and the ids it changed', async () => {
    const { transport } = recordingTransport((path) =>
      path.endsWith('Many') ? [1, 2] : { id: 1 }
    );
    const onMutated = vi.fn<(mutation: TrpcMutation) => void>();
    const provider = createTrpcDataProvider(transport, {
      routerPaths: { posts: 'admin.posts' },
      onMutated,
    });

    await provider.getOne('posts', { id: 1 });
    await provider.create('posts', { data: {} });
    await provider.update('posts', {
      id: 1,
      data: {},
      previousData: { id: 1 },
    });
    await provider.updateMany('posts', { ids: [1, 2], data: {} });
    await provider.delete('posts', { id: 1, previousData: { id: 1 } });
    await provider.deleteMany('posts', { ids: [1, 2] });

    await vi.waitFor(() => expect(onMutated).toHaveBeenCalledTimes(5));
    expect(onMutated.mock.calls.map(([mutation]) => mutation)).toEqual([
      {
        resource: 'posts',
        procedure: 'create',
        path: 'admin.posts.create',
        ids: [1],
      },
      {
        resource: 'posts',
        procedure: 'update',
        path: 'admin.posts.update',
        ids: [1],
      },
      {
        resource: 'posts',
        procedure: 'updateMany',
        path: 'admin.posts.updateMany',
        ids: [1, 2],
      },
      {
        resource: 'posts',
        procedure: 'delete',
        path: 'admin.posts.delete',
        ids: [1],
      },
      {
        resource: 'posts',
        procedure: 'deleteMany',
        path: 'admin.posts.deleteMany',
        ids: [1, 2],
      },
    ]);
  });

  it('is not told a failed write, and its own failure fails no write', async () => {
    const down: TrpcTransport = {
      query: () => Promise.reject(new Error('down')),
      mutation: () => Promise.reject(new Error('down')),
    };
    const onMutated = vi.fn();
    await expect(
      createTrpcDataProvider(down, { onMutated }).create('posts', { data: {} })
    ).rejects.toBeDefined();
    expect(onMutated).not.toHaveBeenCalled();

    const logged = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const { transport } = recordingTransport(() => ({ id: 1 }));
    const provider = createTrpcDataProvider(transport, {
      onMutated: () => {
        throw new Error('cache gone');
      },
    });
    await expect(provider.create('posts', { data: {} })).resolves.toEqual({
      data: { id: 1 },
    });
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    logged.mockRestore();
  });
});
