import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createTrpcDataProvider,
  type TrpcDataProviderOptions,
  type TrpcTransport,
} from './createTrpcDataProvider.ts';

const recordingTransport = () => {
  const query = vi.fn<TrpcTransport['query']>(() =>
    Promise.resolve({ data: [], total: 0 })
  );
  return {
    transport: { query, mutation: () => Promise.reject(new Error('unused')) },
    sentInput: () => query.mock.lastCall?.[1],
  };
};

const listParams: TrpcDataProviderOptions['listParams'] = {
  posts: {
    filter: z.object({
      q: z.string().optional(),
      published: z.boolean().optional(),
      views_gte: z.coerce.number().optional(),
    }),
    sort: z.object({
      field: z.literal(['title', 'publishedAt']),
      order: z.literal(['ASC', 'DESC']),
    }),
  },
  comments: {
    filter: z.looseObject({ status: z.literal(['open', 'closed']).optional() }),
    sort: z
      .object({
        field: z.literal('createdAt'),
        order: z.literal(['ASC', 'DESC']),
      })
      .catch({ field: 'createdAt', order: 'DESC' }),
  },
};

const pagination = { page: 1, perPage: 10 };

describe('listParams', () => {
  it('drops the filter keys and the sort the schemas reject', async () => {
    const { transport, sentInput } = recordingTransport();
    await createTrpcDataProvider(transport, { listParams }).getList('posts', {
      pagination,
      sort: { field: 'secret', order: 'ASC' },
      filter: { q: 'hello', published: 'yes', views_gte: '10', unknown: 1 },
    });
    expect(sentInput()).toEqual({
      pagination,
      sort: { field: 'id', order: 'ASC' },
      filter: { q: 'hello', views_gte: 10 },
    });
  });

  it('sends what the schemas accept as it is', async () => {
    const { transport, sentInput } = recordingTransport();
    await createTrpcDataProvider(transport, { listParams }).getList('posts', {
      pagination,
      sort: { field: 'title', order: 'DESC' },
      filter: { q: 'hello', published: true },
    });
    expect(sentInput()).toEqual({
      pagination,
      sort: { field: 'title', order: 'DESC' },
      filter: { q: 'hello', published: true },
    });
  });

  it('keeps unknown keys of a loose schema, and falls back to the sort its .catch gives', async () => {
    const { transport, sentInput } = recordingTransport();
    await createTrpcDataProvider(transport, { listParams }).getList(
      'comments',
      {
        pagination,
        sort: { field: 'title', order: 'ASC' },
        filter: { status: 'gone', postId: 7 },
      }
    );
    expect(sentInput()).toEqual({
      pagination,
      sort: { field: 'createdAt', order: 'DESC' },
      filter: { postId: 7 },
    });
  });

  it('checks a non-object filter schema whole', async () => {
    const { transport, sentInput } = recordingTransport();
    const filter = z.union([
      z.object({ q: z.string() }),
      z.object({ ids: z.array(z.number()) }),
    ]);
    const provider = createTrpcDataProvider(transport, {
      listParams: { posts: { filter } },
    });
    await provider.getList('posts', {
      pagination,
      sort: { field: 'id', order: 'ASC' },
      filter: { q: 1 },
    });
    expect(sentInput()).toMatchObject({ filter: {} });
    await provider.getList('posts', {
      pagination,
      sort: { field: 'id', order: 'ASC' },
      filter: { ids: [1] },
    });
    expect(sentInput()).toMatchObject({ filter: { ids: [1] } });
  });

  it('adds getManyReference’s target after the check', async () => {
    const { transport, sentInput } = recordingTransport();
    await createTrpcDataProvider(transport, { listParams }).getManyReference(
      'posts',
      {
        target: 'authorId',
        id: 3,
        pagination,
        sort: { field: 'title', order: 'ASC' },
        filter: { q: 'x', bogus: true },
      }
    );
    expect(sentInput()).toMatchObject({ filter: { q: 'x', authorId: 3 } });
  });

  it('leaves the resources it doesn’t name, and every resource without it, as they were', async () => {
    const { transport, sentInput } = recordingTransport();
    const params = {
      pagination,
      sort: { field: 'anything', order: 'ASC' },
      filter: { anything: 1 },
    } as const;
    await createTrpcDataProvider(transport, { listParams }).getList(
      'tags',
      params
    );
    expect(sentInput()).toEqual(params);
    await createTrpcDataProvider(transport).getList('posts', params);
    expect(sentInput()).toEqual(params);
  });
});
