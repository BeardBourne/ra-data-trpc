import { initTRPC } from '@trpc/server';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { raProcedures, raResource } from './server/index.ts';
import {
  createTypedResources,
  type FieldPath,
  fieldsOf,
  type RecordOf,
  type ResourceName,
  type TypedResources,
} from './typed.ts';

const t = initTRPC.create();

const Post = z.object({
  id: z.number(),
  title: z.string(),
  tags: z.array(z.string()),
  author: z.object({
    name: z.string(),
    address: z.object({ city: z.string() }),
  }),
  publishedAt: z.string().optional(),
});
const PostFields = Post.pick({ title: true, tags: true });

const posts = raProcedures(t.procedure, { record: Post, id: z.number() });

const Secret = z.object({ id: z.string(), value: z.string() });
const secrets = raProcedures(t.procedure, { record: Secret, id: z.string() });

const Event = z.object({ id: z.string(), at: z.number() });
const events = raResource(t.procedure, {
  record: Event,
  id: z.string(),
  page: () => ({ data: [] }),
  one: ({ id }) => ({ id, at: 0 }),
});

const postsRouter = t.router({
  ...posts.listBy(z.object({ authorName: z.string() }), () => ({
    data: [],
    total: 0,
  })),
  ...posts.get(() => ({
    id: 1,
    title: '',
    tags: [],
    author: { name: '', address: { city: '' } },
  })),
  ...posts.create(PostFields, ({ data }) => ({
    id: 1,
    ...data,
    author: { name: '', address: { city: '' } },
  })),
  ...posts.update(PostFields.partial(), () => ({
    id: 1,
    title: '',
    tags: [],
    author: { name: '', address: { city: '' } },
  })),
  publish: t.procedure.input(z.object({ id: z.number() })).mutation(() => true),
});

const appRouter = t.router({
  posts: postsRouter,
  secrets: t.router(
    secrets.create(Secret.pick({ value: true }), ({ data }) => ({
      id: 'a',
      ...data,
    }))
  ),
  // Listed by cursor only.
  events: t.router(events.list()),
  // Not resources: a procedure, and a router of procedures in no convention.
  health: t.procedure.query(() => 'ok'),
  session: t.router({ me: t.procedure.query(() => ({ email: '' })) }),
  admin: t.router({ posts: postsRouter }),
});

type AppRouter = typeof appRouter;

const resource = createTypedResources<AppRouter>();

describe('createTypedResources', () => {
  it('passes names and paths through unchanged', () => {
    const typed = resource('posts');
    expect(typed.name).toBe('posts');
    expect(typed.field('author.name')).toBe('author.name');
    expect(typed.createField('title')).toBe('title');
  });

  it('names only the resources in the convention', () => {
    expectTypeOf<keyof TypedResources<AppRouter>>().toEqualTypeOf<
      'posts' | 'secrets' | 'events'
    >();
    expectTypeOf(resource('events').field('at')).toEqualTypeOf<'at'>();
    expectTypeOf(resource('posts').name).toEqualTypeOf<'posts'>();
    // @ts-expect-error -- no such resource
    resource('post');
    // @ts-expect-error -- a procedure, not a resource
    resource('health');
    // @ts-expect-error -- a router in no convention
    resource('session');
    // @ts-expect-error -- a router of resources, not one
    resource('admin');
  });

  it('types the record and the inputs from the router', () => {
    type Posts = TypedResources<AppRouter>['posts'];
    expectTypeOf<Posts['record']>().toEqualTypeOf<z.infer<typeof Post>>();
    expectTypeOf<Posts['createData']>().toEqualTypeOf<
      z.input<typeof PostFields>
    >();
    expectTypeOf<Posts['filter']>().toEqualTypeOf<{ authorName: string }>();
    // `create`'s answer, when there is no `get` or `list`.
    expectTypeOf<
      TypedResources<AppRouter>['secrets']['record']
    >().toEqualTypeOf<z.infer<typeof Secret>>();
    expectTypeOf<
      TypedResources<AppRouter>['secrets']['updateData']
    >().toBeNever();
  });

  it('accepts only real field paths', () => {
    const typed = resource('posts');
    expectTypeOf(typed.field('title')).toEqualTypeOf<'title'>();
    expectTypeOf(
      typed.field('author.address.city')
    ).toEqualTypeOf<'author.address.city'>();
    expectTypeOf(typed.filterField('authorName')).toEqualTypeOf<'authorName'>();
    // @ts-expect-error -- misspelled
    typed.field('titel');
    // @ts-expect-error -- not under `author`
    typed.field('author.email');
    // @ts-expect-error -- an array ends a path
    typed.field('tags.length');
    // @ts-expect-error -- the record has it, `create`'s data doesn't
    typed.createField('author');
    const title: string = 'title';
    // @ts-expect-error -- a plain string is not a path
    typed.field(title);
    // @ts-expect-error -- no `update` on `secrets`
    resource('secrets').updateField('value');
  });

  it('reads the resources under a sub-router', () => {
    const admin = createTypedResources<AppRouter, 'admin'>();
    expectTypeOf<
      keyof TypedResources<AppRouter, 'admin'>
    >().toEqualTypeOf<'posts'>();
    expectTypeOf(admin('posts').field('title')).toEqualTypeOf<'title'>();
    // @ts-expect-error -- `secrets` is at the root, not under `admin`
    admin('secrets');
  });
});

describe('RecordOf', () => {
  it('is the record a resource’s procedures answer', () => {
    expectTypeOf<RecordOf<AppRouter, 'posts'>>().toEqualTypeOf<
      z.infer<typeof Post>
    >();
    expectTypeOf<RecordOf<AppRouter, 'events'>>().toEqualTypeOf<
      z.infer<typeof Event>
    >();
    expectTypeOf<RecordOf<AppRouter, 'posts', 'admin'>>().toEqualTypeOf<
      z.infer<typeof Post>
    >();
    expectTypeOf<ResourceName<AppRouter>>().toEqualTypeOf<
      'posts' | 'secrets' | 'events'
    >();
    // @ts-expect-error -- not a resource
    expectTypeOf<RecordOf<AppRouter, 'health'>>().toBeNever();
  });
});

describe('FieldPath', () => {
  it('skips index signatures and stops at the depth', () => {
    expectTypeOf<FieldPath<Record<string, unknown>>>().toBeNever();
    expectTypeOf<
      FieldPath<{ a: string } & Record<string, unknown>>
    >().toEqualTypeOf<'a'>();
    expectTypeOf<
      FieldPath<{ a: { b: { c: { d: { e: string } } } } }>
    >().toEqualTypeOf<'a' | 'a.b' | 'a.b.c'>();
    expectTypeOf<
      FieldPath<{ kind: 'x'; x: number } | { kind: 'y'; y: number }>
    >().toEqualTypeOf<'kind' | 'x' | 'y'>();
  });

  it('checks paths of any type with fieldsOf', () => {
    const field = fieldsOf<{ key: string; value: string }>();
    expect(field('key')).toBe('key');
    // @ts-expect-error -- misspelled
    field('kye');
  });
});
