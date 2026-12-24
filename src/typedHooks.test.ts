// @vitest-environment jsdom
import { initTRPC } from '@trpc/server';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { CoreAdminContext, RecordContextProvider } from 'ra-core';
import fakeRestDataProvider from 'ra-data-fakerest';
import { createElement as h, type ReactNode } from 'react';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { listInMemory } from './listInMemory.ts';
import { raProcedures } from './server/index.ts';
import { createTypedHooks } from './typedHooks.ts';

const t = initTRPC.create();

const Post = z.object({ id: z.number(), title: z.string() });
type Post = z.infer<typeof Post>;
const POSTS: ReadonlyArray<Post> = [
  { id: 1, title: 'Hello' },
  { id: 2, title: 'World' },
];

const posts = raProcedures(t.procedure, { record: Post, id: z.number() });

const appRouter = t.router({
  posts: t.router({
    ...posts.list(({ ctx: _ctx, ...query }) => listInMemory(POSTS, query)),
    ...posts.get(
      ({ id }) =>
        POSTS.find((post) => post.id === id) ??
        Promise.reject(new Error('gone'))
    ),
  }),
});

const hooksOf = createTypedHooks<typeof appRouter>();

const wrapper = ({ children }: { children: ReactNode }) =>
  h(
    CoreAdminContext,
    { dataProvider: fakeRestDataProvider({ posts: [...POSTS] }) },
    h(RecordContextProvider, { value: POSTS[0], children })
  );

afterEach(cleanup);

describe('createTypedHooks', () => {
  it('types what the hooks answer with the resource’s record', () => {
    const postHooks = hooksOf('posts');
    expectTypeOf(postHooks.name).toEqualTypeOf<'posts'>();
    expectTypeOf(postHooks.useRecordContext).returns.toEqualTypeOf<
      Post | undefined
    >();
    expectTypeOf<
      ReturnType<typeof postHooks.useListContext>['data']
    >().toEqualTypeOf<Array<Post> | undefined>();
    expectTypeOf(postHooks.useGetList)
      .returns.toHaveProperty('data')
      .toEqualTypeOf<Array<Post> | undefined>();
    expectTypeOf(postHooks.useGetOne)
      .returns.toHaveProperty('data')
      .toEqualTypeOf<Post | undefined>();
    // @ts-expect-error -- no such resource
    hooksOf('comments');
  });

  it('calls ra-core’s hooks for the resource', async () => {
    const postHooks = hooksOf('posts');
    const { result } = renderHook(
      () => ({
        record: postHooks.useRecordContext(),
        list: postHooks.useGetList({ sort: { field: 'id', order: 'ASC' } }),
        one: postHooks.useGetOne({ id: 2 }),
        many: postHooks.useGetMany({ ids: [1] }),
      }),
      { wrapper }
    );
    expect(result.current.record).toEqual({ id: 1, title: 'Hello' });
    await waitFor(() => {
      expect(result.current.list.data).toEqual(POSTS);
      expect(result.current.one.data).toEqual({ id: 2, title: 'World' });
      expect(result.current.many.data).toEqual([{ id: 1, title: 'Hello' }]);
    });
  });
});
