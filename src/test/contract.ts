import type { DataProvider } from 'ra-core';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { raRecord } from '../schemas.ts';

type Rec = z.infer<typeof raRecord>;

/**
 * The records the contract starts from, per resource: `posts` (numeric ids 1-5, `author_id`, `views`, `published`) and
 * `comments` (`post_id`). A provider under test must hold exactly these, and number new records from the highest id.
 */
export const contractSeed = {
  posts: [
    { id: 1, title: 'Hello world', views: 10, author_id: 1, published: true },
    { id: 2, title: 'Second post', views: 50, author_id: 1, published: false },
    {
      id: 3,
      title: 'Third post about cats',
      views: 30,
      author_id: 2,
      published: true,
    },
    { id: 4, title: 'Fourth', views: 20, author_id: 2, published: true },
    {
      id: 5,
      title: 'Fifth post about dogs',
      views: 40,
      author_id: 1,
      published: false,
    },
  ],
  comments: [
    { id: 1, post_id: 1, body: 'nice' },
    { id: 2, post_id: 1, body: 'great' },
    { id: 3, post_id: 2, body: 'meh' },
  ],
};

const page = (n: number, perPage: number) => ({ page: n, perPage });

const ids = (rows: ReadonlyArray<unknown>) =>
  rows.map((r) => raRecord.parse(r).id);

/**
 * The DataProvider contract: every method, including sort, filter (in ra-data-fakerest's dialect), pagination,
 * `getManyReference`, `updateMany` and `deleteMany`, against a fresh provider over `contractSeed` each time. Run it
 * against ra-data-fakerest (the oracle) and against your own provider or server: both must pass.
 */
export const describeDataProviderContract = (
  name: string,
  makeProvider: () => DataProvider
) =>
  describe(`DataProvider contract: ${name}`, () => {
    const byId = { field: 'id', order: 'ASC' } as const;

    describe('getList', () => {
      it('returns all records and the total', async () => {
        const { data, total } = await makeProvider().getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: {},
        });
        expect(ids(data)).toEqual([1, 2, 3, 4, 5]);
        expect(total).toBe(5);
        expect(data[0]).toEqual(contractSeed.posts[0]);
      });

      it('sorts ascending and descending', async () => {
        const provider = makeProvider();
        const asc = await provider.getList('posts', {
          pagination: page(1, 10),
          sort: { field: 'views', order: 'ASC' },
          filter: {},
        });
        const desc = await provider.getList('posts', {
          pagination: page(1, 10),
          sort: { field: 'views', order: 'DESC' },
          filter: {},
        });
        expect(ids(asc.data)).toEqual([1, 4, 3, 5, 2]);
        expect(ids(desc.data)).toEqual([2, 5, 3, 4, 1]);
      });

      it('sorts by a string field', async () => {
        const { data } = await makeProvider().getList('posts', {
          pagination: page(1, 10),
          sort: { field: 'title', order: 'ASC' },
          filter: {},
        });
        expect(ids(data)).toEqual([5, 4, 1, 2, 3]);
      });

      it('paginates and keeps the unpaginated total', async () => {
        const provider = makeProvider();
        const second = await provider.getList('posts', {
          pagination: page(2, 2),
          sort: byId,
          filter: {},
        });
        const last = await provider.getList('posts', {
          pagination: page(3, 2),
          sort: byId,
          filter: {},
        });
        const beyond = await provider.getList('posts', {
          pagination: page(4, 2),
          sort: byId,
          filter: {},
        });
        expect(ids(second.data)).toEqual([3, 4]);
        expect(second.total).toBe(5);
        expect(ids(last.data)).toEqual([5]);
        expect(beyond.data).toEqual([]);
        expect(beyond.total).toBe(5);
      });

      it('filters by equality, with the total reflecting the filter', async () => {
        const { data, total } = await makeProvider().getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: { author_id: 2 },
        });
        expect(ids(data)).toEqual([3, 4]);
        expect(total).toBe(2);
      });

      it('filters by boolean and combines filters with AND', async () => {
        const { data } = await makeProvider().getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: { published: true, author_id: 2 },
        });
        expect(ids(data)).toEqual([3, 4]);
      });

      it('filters by a list of values', async () => {
        const { data } = await makeProvider().getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: { id: [2, 4, 99] },
        });
        expect(ids(data)).toEqual([2, 4]);
      });

      it('supports range operators', async () => {
        const provider = makeProvider();
        const params = { pagination: page(1, 10), sort: byId };
        const gte = await provider.getList('posts', {
          ...params,
          filter: { views_gte: 30 },
        });
        const lte = await provider.getList('posts', {
          ...params,
          filter: { views_lte: 20 },
        });
        const gt = await provider.getList('posts', {
          ...params,
          filter: { views_gt: 30 },
        });
        const lt = await provider.getList('posts', {
          ...params,
          filter: { views_lt: 30 },
        });
        const neq = await provider.getList('posts', {
          ...params,
          filter: { author_id_neq: 1 },
        });
        expect(ids(gte.data)).toEqual([2, 3, 5]);
        expect(ids(lte.data)).toEqual([1, 4]);
        expect(ids(gt.data)).toEqual([2, 5]);
        expect(ids(lt.data)).toEqual([1, 4]);
        expect(ids(neq.data)).toEqual([3, 4]);
      });

      it('supports q full-text search', async () => {
        const { data, total } = await makeProvider().getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: { q: 'ABOUT' },
        });
        expect(ids(data)).toEqual([3, 5]);
        expect(total).toBe(2);
      });

      it('returns an empty page when nothing matches', async () => {
        const { data, total } = await makeProvider().getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: { author_id: 99 },
        });
        expect(data).toEqual([]);
        expect(total).toBe(0);
      });

      it('combines filter, sort and pagination', async () => {
        const { data, total } = await makeProvider().getList('posts', {
          pagination: page(2, 1),
          sort: { field: 'views', order: 'DESC' },
          filter: { published: true },
        });
        expect(ids(data)).toEqual([4]);
        expect(total).toBe(3);
      });
    });

    describe('getOne', () => {
      it('returns the record', async () => {
        const { data }: { data: unknown } = await makeProvider().getOne(
          'posts',
          { id: 3 }
        );
        expect(data).toEqual(contractSeed.posts[2]);
      });

      it('rejects for a missing id', async () => {
        await expect(
          makeProvider().getOne('posts', { id: 99 })
        ).rejects.toThrow();
      });
    });

    describe('getMany', () => {
      it('returns the records in the requested order', async () => {
        const { data } = await makeProvider().getMany('posts', {
          ids: [4, 1, 3],
        });
        expect(ids(data)).toEqual([4, 1, 3]);
        expect(data[1]).toEqual(contractSeed.posts[0]);
      });

      it('returns an empty list for no ids', async () => {
        const { data } = await makeProvider().getMany('posts', { ids: [] });
        expect(data).toEqual([]);
      });

      it('rejects when an id is missing', async () => {
        await expect(
          makeProvider().getMany('posts', { ids: [1, 99] })
        ).rejects.toThrow();
      });
    });

    describe('getManyReference', () => {
      it('returns the records pointing at the target', async () => {
        const { data, total } = await makeProvider().getManyReference(
          'comments',
          {
            target: 'post_id',
            id: 1,
            pagination: page(1, 10),
            sort: byId,
            filter: {},
          }
        );
        expect(ids(data)).toEqual([1, 2]);
        expect(total).toBe(2);
      });

      it('honours the extra filter, sort and pagination', async () => {
        const provider = makeProvider();
        const { data, total } = await provider.getManyReference('posts', {
          target: 'author_id',
          id: 1,
          pagination: page(1, 1),
          sort: { field: 'views', order: 'DESC' },
          filter: { published: false },
        });
        expect(ids(data)).toEqual([2]);
        expect(total).toBe(2);
      });
    });

    describe('create', () => {
      it('assigns an id, returns the record, and persists it', async () => {
        const provider = makeProvider();
        const { data }: { data: unknown } = await provider.create('posts', {
          data: { title: 'New', views: 0, author_id: 3 },
        });
        expect(data).toEqual({ id: 6, title: 'New', views: 0, author_id: 3 });
        const fetched = await provider.getOne('posts', { id: 6 });
        expect(fetched.data).toEqual(data);
        const list = await provider.getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: {},
        });
        expect(list.total).toBe(6);
      });
    });

    describe('update', () => {
      it('merges data into the record and persists it', async () => {
        const provider = makeProvider();
        const { data }: { data: unknown } = await provider.update('posts', {
          id: 2,
          data: { title: 'Edited' },
          previousData: contractSeed.posts[1],
        });
        expect(data).toEqual({ ...contractSeed.posts[1], title: 'Edited' });
        const fetched = await provider.getOne('posts', { id: 2 });
        expect(fetched.data).toEqual(data);
      });

      it('rejects for a missing id', async () => {
        await expect(
          makeProvider().update('posts', {
            id: 99,
            data: { title: 'x' },
            previousData: contractSeed.posts[0],
          })
        ).rejects.toThrow();
      });
    });

    describe('updateMany', () => {
      it('updates every id and returns the ids', async () => {
        const provider = makeProvider();
        const { data } = await provider.updateMany('posts', {
          ids: [1, 3],
          data: { published: false },
        });
        expect(data).toEqual([1, 3]);
        const { data: rows } = await provider.getMany<Rec>('posts', {
          ids: [1, 2, 3],
        });
        expect(rows.map((r) => r.published)).toEqual([false, false, false]);
        expect(rows.map((r) => r.title)).toEqual([
          'Hello world',
          'Second post',
          'Third post about cats',
        ]);
      });
    });

    describe('delete', () => {
      it('returns the deleted record and removes it', async () => {
        const provider = makeProvider();
        const { data } = await provider.delete('posts', {
          id: 4,
          previousData: contractSeed.posts[3],
        });
        expect(data).toEqual(contractSeed.posts[3]);
        await expect(provider.getOne('posts', { id: 4 })).rejects.toThrow();
        const list = await provider.getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: {},
        });
        expect(ids(list.data)).toEqual([1, 2, 3, 5]);
      });
    });

    describe('deleteMany', () => {
      it('removes every id and returns the ids', async () => {
        const provider = makeProvider();
        const { data } = await provider.deleteMany('posts', { ids: [2, 5] });
        expect(data).toEqual([2, 5]);
        const list = await provider.getList('posts', {
          pagination: page(1, 10),
          sort: byId,
          filter: {},
        });
        expect(ids(list.data)).toEqual([1, 3, 4]);
        expect(list.total).toBe(3);
      });
    });

    describe('resources are independent', () => {
      it('does not leak mutations across resources', async () => {
        const provider = makeProvider();
        await provider.deleteMany('posts', { ids: [1] });
        const comments = await provider.getList('comments', {
          pagination: page(1, 10),
          sort: byId,
          filter: {},
        });
        expect(comments.total).toBe(3);
      });
    });
  });
