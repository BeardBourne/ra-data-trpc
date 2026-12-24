# ra-data-trpc

[![CI](https://github.com/BeardBourne/ra-data-trpc/actions/workflows/ci.yml/badge.svg)](https://github.com/BeardBourne/ra-data-trpc/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/ra-data-trpc.svg)](https://www.npmjs.com/package/ra-data-trpc)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

A [react-admin](https://marmelab.com/react-admin/) `dataProvider` for
[tRPC](https://trpc.io) v11 routers, and the server helpers that build those
routers. The client implements all nine `DataProvider` methods on top of a plain
router convention, and validates every response with [Zod](https://zod.dev) so a
misbehaving procedure fails with a clear error. The server side builds
procedures in exactly that shape from your record's Zod schema and a handler per
method, so your API needs no client-side adapter: the provider calls it as it
is. Both sides ship in one package, so they always agree on one version of the
convention.

**Related:** if you're also choosing a UI kit, [`park-ui-admin-kit`](https://github.com/BeardBourne/park-ui-admin-kit) (by the same author) is a react-admin admin kit built on [Park UI](https://park-ui.com) 1.x recipes — a port of Marmelab's [Shadcn Admin Kit](https://github.com/marmelab/shadcn-admin-kit).

## Install

```sh
pnpm add ra-data-trpc zod
```

| Entry point                           | What it is                                                              | Peers it needs                         |
| ------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------- |
| `ra-data-trpc`              | the client: `createTrpcDataProvider`, schemas, `listInMemory`           | `ra-core` (>=5), `@trpc/client` (>=11) |
| `ra-data-trpc/server`       | the server helpers: `raProcedures`, `raResource`, `raSyncLinks`, errors | `@trpc/server` (>=11.32)               |
| `ra-data-trpc/fields`       | Zod schemas for records and form values, for either side                | none                                   |
| `ra-data-trpc/schemas`      | the convention's Zod schemas, for either side                           | none                                   |
| `ra-data-trpc/listInMemory` | `listInMemory`, without ra-core                                         | none                                   |
| `ra-data-trpc/contract`     | the `DataProvider` contract suite, for your own server's tests          | `vitest` (>=3)                         |
| `ra-data-trpc/typed`        | resource and field names checked against your router's types            | `@trpc/server` (>=11.32), types only   |
| `ra-data-trpc/typedHooks`   | ra-core's record hooks, typed with a resource's record from your router | `ra-core` (>=5), `@trpc/server` types  |

Every peer is optional: install the ones of the entry points you import. The
client entry never imports `@trpc/server`, and `./server` never imports ra-core
or `@trpc/client`, so neither side's bundle carries the other's.

Everything is published as compiled ES modules with type declarations, so Node
runs `ra-data-trpc/server` as it is, without a bundler or a TypeScript loader.

## Client

```ts
import { createTRPCUntypedClient, httpBatchLink } from '@trpc/client';
import { createTrpcDataProvider } from 'ra-data-trpc';

const client = createTRPCUntypedClient({
  links: [httpBatchLink({ url: '/trpc' })],
});
export const dataProvider = createTrpcDataProvider(client);
```

The provider needs only `{ query(path, input, opts?), mutation(path, input, opts?) }`
(`TrpcTransport`), because procedure paths are built at runtime. A
`TRPCUntypedClient` satisfies it directly; so does any object you write.

### Overrides

```ts
createTrpcDataProvider(client, {
  routerPaths: { devices: 'admin.device' }, // resource -> router path (may be nested)
  procedures: { posts: { list: 'search' } }, // rename a procedure for one resource
  resolvePath: (resource, procedure) =>
    // full control; return undefined to fall back
    resource === 'legacy' ? `old.${resource}_${procedure}` : undefined,
});
```

### Paging by cursor

A list may answer react-admin's partial pagination instead of a total: `{ data, pageInfo: { hasNextPage,
hasPreviousPage }, nextCursor? }` (`raCursorListOutput`). Nothing to configure on the client: it reads whichever shape
the procedure answers, and passes `pageInfo` on to react-admin, whose pagers then offer "next" without a page count.
Use it for a source that can't count every match cheaply, or pages natively (a DynamoDB Query, a SQL keyset).

react-admin asks for pages by number, so the provider remembers the `nextCursor` each page answered, per resource,
sort, filter and page size, and sends it back as `cursor` with the next page's request. A page it has no cursor for
(after a reload, or from a link) is asked by its number alone: the server then finds its start itself, as
[`raResource`'s `page`](#sources-that-page-by-cursor-page) does. A list that answers a total is called exactly as
before.

So switching a list from a total to a cursor is a server change only: give `raResource` a `page` loader instead of
`all` ([below](#sources-that-page-by-cursor-page)). The client, the `<List>` and its pagination stay as they are;
react-admin's pagers show "previous" / "next" instead of page numbers. `src/raCoreList.test.ts` runs ra-core's list
controller over such a list, end to end.

### Checking filters and sorts from the URL: `listParams`

react-admin keeps a list's `filter` and `sort` in the URL, so an old bookmark or a hand-edited link can ask for a
field the server no longer filters or sorts by, and the list fails. Give a resource's schemas in `listParams`
(`TrpcListParams`) and the provider drops what they reject before calling `list` (and `getManyReference`):

```ts
createTrpcDataProvider(client, {
  listParams: {
    posts: {
      // Each key checked on its own: `{ q: 'x', views_gte: 'lots' }` is sent as `{ q: 'x' }`.
      filter: z.object({
        q: z.string().optional(),
        views_gte: z.number().optional(),
      }),
      // A sort it rejects becomes `.catch`'s (else the provider's default, `{ field: 'id', order: 'ASC' }`).
      sort: z
        .object({
          field: z.literal(['title', 'publishedAt']),
          order: z.literal(['ASC', 'DESC']),
        })
        .catch({ field: 'publishedAt', order: 'DESC' }),
    },
  },
});
```

- An object `filter` schema is checked key by key: a key it doesn't declare (unless it is a `z.looseObject`) or whose
  value fails is dropped; the rest is sent as the schema outputs it. Any other schema is checked whole, and a filter
  it rejects is sent as `{}`.
- `getManyReference`'s target (`postId: 7`) is added after the check.
- The server's `list` input is the natural source: reuse the schema you give `raResource`'s `filter` (or `listBy`)
  on the client.

Resources it doesn't name, and every resource without the option, get ra-core's values as before.

### Refreshing other caches: `onMutated`

react-admin refreshes its own queries after a write. Anything else that caches the same records (your app's other
screens, a tRPC React Query cache, a search index) doesn't know about it. `onMutated` is told after each successful
write:

```ts
createTrpcDataProvider(client, {
  onMutated: ({ resource, procedure, path, ids }) =>
    // e.g. resource 'posts', procedure 'update', path 'posts.update', ids [7]
    myCache.forget(path.split('.').slice(0, -1).join('.'), ids),
});
```

`path` is the procedure as called, after `routerPaths`, `procedures` and `resolvePath`. `ids` are the created,
updated or deleted record's id, or the ids `updateMany` / `deleteMany` answered. It runs after an undoable change is
actually sent (once its Undo has passed), never for a failed write, and it is not awaited: its failure is logged and
fails no write.

### Errors

A call the server answered with an error rejects with react-admin's
[`HttpError`](https://marmelab.com/react-admin/DataProviderWriting.html#error-format)
`(message, status, body)`, so react-admin shows the right thing without app
code:

- **`status`** is `data.httpStatus`, else the HTTP status of `data.code`, else
  the status of the HTTP response (for a gateway's `401` that isn't in tRPC's
  shape). `401` and `403` thus reach your `authProvider.checkError`, for queries
  and mutations alike.
- **`message`** is the server's own message. When there is none worth showing
  (tRPC uses the code, e.g. `"FORBIDDEN"`, if `TRPCError` got no message; or the
  response wasn't tRPC's) it is a react-admin translation key:
  `ra.notification.not_authorized` (401, 403),
  `ra.notification.item_doesnt_exist` (404), `ra.notification.http_error`
  (others), or `ra.message.invalid_form` when there are validation errors.
- **`body`** is `{ code, kind, data, errors? }`: the tRPC code, its
  [kind](#error-kinds), `TRPCClientError.data` as your `errorFormatter` shaped
  it, and the validation errors below.

Anything else (an aborted or failed `fetch`, an error thrown by your own
transport without `data`) is rethrown untouched.

#### Error kinds

`body.kind` (`TrpcErrorKind`) sorts failures into a few kinds an app can `switch` on, from the error's final status
(after `mapError`, which may also set `kind`):

| `kind`         | tRPC codes (status)                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `unauthorized` | `UNAUTHORIZED` (401)                                                                                                                |
| `forbidden`    | `FORBIDDEN` (403)                                                                                                                   |
| `notFound`     | `NOT_FOUND` (404)                                                                                                                   |
| `conflict`     | `CONFLICT` (409), `PRECONDITION_FAILED` (412)                                                                                       |
| `invalid`      | `BAD_REQUEST`, `PARSE_ERROR` (400), `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `UNPROCESSABLE_CONTENT`, `PRECONDITION_REQUIRED` |
| `tooMany`      | `TOO_MANY_REQUESTS` (429)                                                                                                           |
| `unavailable`  | `TIMEOUT` (408), `BAD_GATEWAY`, `SERVICE_UNAVAILABLE`, `GATEWAY_TIMEOUT` (502–504)                                                  |
| `network`      | no response at all (offline, DNS, CORS): `fetch`'s `TypeError`, passed on untouched as before                                       |
| `unknown`      | anything else (`INTERNAL_SERVER_ERROR`, `NOT_IMPLEMENTED`, …)                                                                       |

`errorKindOf(error)` reads the kind of anything the provider rejected with, `network` failures included (they are not
`HttpError`s), and of an `HttpError` from elsewhere by its status. It also reads the `TRPCClientError` of a call you make
with your tRPC client yourself, for a [record action or a custom
procedure](#beyond-crud-record-actions-and-custom-procedures). `isTrpcErrorKind(value)` checks a value:

```ts
import { errorKindOf } from 'ra-data-trpc';

const notifyFailure = (error: unknown) => {
  switch (errorKindOf(error)) {
    case 'conflict':
      return notify('app.error.saved_elsewhere', { type: 'warning' });
    case 'network':
    case 'unavailable':
      return notify('app.error.offline', { type: 'error' });
    default:
      return notify('ra.notification.http_error', { type: 'error' });
  }
};
```

#### Validation errors under the fields

react-admin's `<Form>` (in `<EditBase>` / `<CreateBase>` and every UI kit's
forms) puts `body.errors` under the inputs: `{ [field]: message, root?: {
serverError: message } }`. Nested fields use dotted paths (`author.name`,
`tags.1`); `root.serverError` is the form-level message the form notifies
instead of `ra.message.invalid_form`.

tRPC's default `errorFormatter` sends no validation details. Procedures built
with [the server helpers](#server-helpers) add them on their own (see
[Server errors](#server-errors)); for procedures of your own, add them to the
router's `errorFormatter`:

```ts
import { initTRPC } from '@trpc/server';
import { z, ZodError } from 'zod';

const t = initTRPC.create({
  errorFormatter: ({ shape, error }) => ({
    ...shape,
    data: {
      ...shape.data,
      zodError:
        error.code === 'BAD_REQUEST' && error.cause instanceof ZodError
          ? z.treeifyError(error.cause)
          : null,
    },
  }),
});
```

`data.zodError` may be any of:

| Server sends                                | Paths kept               |
| ------------------------------------------- | ------------------------ |
| `z.treeifyError(error)` (zod 4)             | all, nested              |
| `error.issues`                              | all, nested              |
| `z.flattenError(error)` / `error.flatten()` | first level of the input |

The first message per field wins. A leading `data` segment is dropped, because
`create` / `update` / `updateMany` send the form's values as `{ data }`: an
issue at `data.title` is the form's `title`. Issues on the whole input (or on
`data` itself) become `root.serverError`. As `flattenError` keeps only the
first level, use `treeifyError` or `issues` when the procedure takes the
conventional `{ data }` input.

react-admin only marks the form when the save waits for the server:
`<EditBase mutationMode="pessimistic">` (`<CreateBase>` always does). In the
default `undoable` mode it notifies the error instead.

#### `mapError`: your own codes and wording

`mapError(failure, call)` runs for each failure the server answered. Return the
parts to change, an `Error` to reject with as it is (a complete `HttpError`,
or `failure.error` to keep the transport's own error), or `undefined` for the
default:

```ts
import { mapValues } from 'es-toolkit';

createTrpcDataProvider(client, {
  mapError: ({ code, fieldErrors }, { resource, procedure }) => {
    switch (code) {
      case 'CONFLICT':
        return resource === 'users' && procedure === 'create'
          ? { fieldErrors: { email: 'app.users.email_taken' } }
          : { message: 'app.error.conflict' };
      case 'BAD_REQUEST':
        // the server's English zod messages, swapped for your own key
        return {
          fieldErrors: mapValues(fieldErrors, () => 'app.error.invalid'),
        };
      default:
        return undefined;
    }
  },
});
```

`failure` (`TrpcFailure`) has `code` (one of tRPC's codes, typed as
`TrpcErrorCode`), `status`, `message` (the server's), `fieldErrors`,
`formError`, `data` (for fields your `errorFormatter` adds) and `error` (what
the transport rejected with). `call` (`TrpcCall`) is `{ resource, procedure,
path }`. The override (`TrpcErrorOverride`) may set `message`, `status`, `kind`,
`fieldErrors` and `formError` (`formError: undefined` drops it).

Code that read `TRPCClientError` off the provider's rejections (in `onError`, or
a query's `error`) now gets the `HttpError`: read `error.status`,
`error.body.code` and `error.body.data` instead, or keep the old rejections
with `mapError: ({ error }) => (error instanceof Error ? error : undefined)`.

Messages go through react-admin's `translate`, so return translation keys: the
notification and the field errors show in the user's language. With field
errors (or a `formError`) and no `message`, the message is
`ra.message.invalid_form`.

## Typed resources

The provider takes resource and field names as strings, and ra-core types
`source` as a hint: a misspelled field, or one the router renamed, still
compiles. `ra-data-trpc/typed` reads them back from your router's
types (tRPC's `inferRouterOutputs` / `inferRouterInputs`), so they don't:

```ts
import {
  createTypedResources,
  type TypedResources,
} from 'ra-data-trpc/typed';
import type { AppRouter } from '../server/router';

export const resource = createTypedResources<AppRouter>();
export type Resources = TypedResources<AppRouter>;
```

```tsx
const posts = resource('posts'); // 'post' doesn't compile

<Resource
  name={posts.name}
  list={PostList}
  recordRepresentation={posts.field('title')}
/>;

<List sort={{ field: posts.field('publishedAt'), order: 'DESC' }}>
  <DataTable<Resources['posts']['record']>>
    <DataTable.Col source={posts.field('title')} />
    <DataTable.Col source={posts.field('author.name')} />
  </DataTable>
</List>;

<SimpleForm>
  <TextInput source={posts.updateField('title')} />
</SimpleForm>;
```

A resource is a sub-router with at least one procedure in [the convention's
shape](#router-convention); other routers and procedures are not resources.

| `resource('posts')`  | Accepts                                                    |
| -------------------- | ---------------------------------------------------------- |
| `.name`              | `'posts'`, as a literal                                    |
| `.field(path)`       | a path of the record (`get`'s answer, else `list`'s items) |
| `.createField(path)` | a path of `create`'s `data`                                |
| `.updateField(path)` | a path of `update`'s `data`                                |
| `.filterField(path)` | a key of `list`'s `filter`, when it declares them          |

`TypedResources<AppRouter>['posts']` has the same four types: `record`,
`createData`, `updateData` and `filter` (`never` where the resource has no such
procedure). A path is a key or a dotted path into nested objects
(`author.name`), up to three levels; arrays end a path, as array inputs read
their items relative to it. A plain `string`, or a key the record only has
through an index signature, is not a path. For any other shape (an array's
items, a form's own fields), `fieldsOf<T>()` gives the same check:
`fieldsOf<Post['tags'][number]>()`.

Everything returns its argument unchanged: nothing is added at runtime, and
plain strings keep working wherever you don't use it. When the provider's
paths start below the root (a `resolvePath` answering `admin.<resource>.<procedure>`),
name that sub-router: `createTypedResources<AppRouter, 'admin'>()`.

The input types come from your Zod schemas' input types: with the [server
helpers](#server-helpers), `create` and `update` keep them, so `createField`
and `updateField` follow the schema you pass them.

### Typed records

`RecordOf<AppRouter, 'posts'>` is a resource's record (the same as `TypedResources<AppRouter>['posts']['record']`), and
`ResourceName<AppRouter>` the names of the resources; both take the sub-router `Path` last. `createTypedHooks` from
`ra-data-trpc/typedHooks` gives ra-core's record hooks with that type, so a component reads the record its
procedures answer without naming the type:

```tsx
import { createTypedHooks } from 'ra-data-trpc/typedHooks';

export const hooksOf = createTypedHooks<AppRouter>();
const posts = hooksOf('posts'); // 'post' doesn't compile

const PostTitle = () => {
  const post = posts.useRecordContext(); // RecordOf<AppRouter, 'posts'> | undefined
  return <>{post?.title}</>;
};

const LatestPosts = () => {
  const { data } = posts.useGetList({ pagination: { page: 1, perPage: 5 } }); // asks 'posts'
  return (
    <ul>
      {data?.map((post) => (
        <li key={post.id}>{post.title}</li>
      ))}
    </ul>
  );
};
```

| `hooksOf('posts')`               | Is ra-core's                                 |
| -------------------------------- | -------------------------------------------- |
| `.useRecordContext(props?)`      | `useRecordContext<Post>(props)`              |
| `.useListContext()`              | `useListContext<Post>()`                     |
| `.useGetList(params?, options?)` | `useGetList<Post>('posts', params, options)` |
| `.useGetOne(params, options?)`   | `useGetOne<Post>('posts', params, options)`  |
| `.useGetMany(params, options?)`  | `useGetMany<Post>('posts', params, options)` |

They are ra-core's hooks called as they are, so the rules of hooks apply; a resource whose record has no `id` gets
`never`. The context hooks trust that the surrounding context is that resource's, as ra-core's own generics do.

## Server

### Router convention

Resource `posts` maps to the router `posts`:

| DataProvider method | Procedure          | Kind     | Input                                                           | Output             |
| ------------------- | ------------------ | -------- | --------------------------------------------------------------- | ------------------ |
| `getList`           | `posts.list`       | query    | `{ pagination: {page, perPage}, sort: {field, order}, filter }` | `{ data, total }`¹ |
| `getOne`            | `posts.get`        | query    | `{ id }`                                                        | record             |
| `getMany`           | `posts.getMany`    | query    | `{ ids }`                                                       | record[]           |
| `getManyReference`  | `posts.list`       | query    | as `list`, with `[target]: id` added to `filter`                | `{ data, total }`¹ |
| `create`            | `posts.create`     | mutation | `{ data }`                                                      | record             |
| `update`            | `posts.update`     | mutation | `{ id, data, previousData }`                                    | record             |
| `updateMany`        | `posts.updateMany` | mutation | `{ ids, data }`                                                 | ids                |
| `delete`            | `posts.delete`     | mutation | `{ id, previousData }`                                          | the deleted record |
| `deleteMany`        | `posts.deleteMany` | mutation | `{ ids }`                                                       | ids                |

¹ Or, for a list that [pages by cursor](#paging-by-cursor), `{ data, pageInfo, nextCursor? }`; its input then has
`cursor` too, when the client holds the one the page before answered.

`order` is `'ASC' | 'DESC'`. Missing `pagination`/`sort`/`filter` default to
`{page:1, perPage:10}`, `{field:'id', order:'ASC'}` and `{}` (as in
`ra-data-simple-rest`). `meta` is not forwarded. The abort `signal` is passed to
queries.

#### Filters

The provider passes `filter` through untouched; the server decides what it
means (`q`, `_gte`, ...). Mirror `ra-data-fakerest` if you want the same
dialect. `listInMemory(records, { pagination, sort, filter })` implements it
(equality, array membership, the `_gte/_gt/_lte/_lt/_neq` suffixes, `q`, and
dotted paths such as `author.name` to sort and filter by) over a whole
collection, in the browser or on the server; import it from
`ra-data-trpc/listInMemory` to leave ra-core out of a server bundle.

#### By hand

The convention's Zod schemas are exported for writing procedures yourself:
`raIdentifier`, `raRecord`, `raPagination`, `raSort`, `raFilter`,
`raListInput`, `raListOutput(recordSchema)`, `raCursorListOutput(recordSchema)`,
`raAnyListOutput(recordSchema)` (either), `raPageInfo`, `raGetInput`, `raGetManyInput`,
`raCreateInput`, `raUpdateInput`, `raUpdateManyInput`, `raDeleteInput`,
`raDeleteManyInput`, `raIdsOutput`. Import them from
`ra-data-trpc/schemas`, which needs neither ra-core nor
`@trpc/client`:

```ts
import { initTRPC } from '@trpc/server';
import {
  raGetInput,
  raListInput,
  raListOutput,
  raRecord,
} from 'ra-data-trpc/schemas';

const t = initTRPC.create();

const posts = t.router({
  list: t.procedure
    .input(raListInput)
    .output(raListOutput(raRecord))
    .query(({ input }) => db.posts.list(input)),
  get: t.procedure
    .input(raGetInput)
    .output(raRecord)
    .query(({ input }) => db.posts.get(input.id)),
  // getMany, create, update, updateMany, delete, deleteMany ...
});

export const appRouter = t.router({ posts });
```

Swap `raRecord` for your own record schema (it must contain `id: string | number`).
The helpers below do this for you.

### Server helpers

`ra-data-trpc/server` creates no tRPC instance of its own. You pass
your app's base procedure (with your auth and logging middlewares), and every
procedure it builds runs them and gets your context.

#### `raProcedures`

```ts
import { initTRPC } from '@trpc/server';
import { raError, raProcedures } from 'ra-data-trpc/server';
import { z } from 'zod';

const t = initTRPC.context<Context>().create();
const authed = t.procedure.use(requireSession);

const Post = z.object({ id: PostId, title: z.string(), authorId: AuthorId });
const PostFields = Post.pick({ title: true, authorId: true });

const posts = raProcedures(authed, { record: Post, id: PostId });

export const appRouter = t.router({
  posts: t.router({
    ...posts.list(({ ctx, pagination, sort, filter }) =>
      ctx.db.posts.page({ pagination, sort, filter })
    ),
    ...posts.get(({ ctx, id }) => ctx.db.posts.get(id)),
    ...posts.create(PostFields, ({ ctx, data }) =>
      ctx.db.posts.titleTaken(data.title)
        ? raError('CONFLICT', 'posts.title_taken', 'title')
        : ctx.db.posts.insert(data)
    ),
    ...posts.update(PostFields, ({ ctx, id, data }) =>
      ctx.db.posts.update(id, data)
    ),
    ...posts.delete(({ ctx, id }) => ctx.db.posts.delete(id)),
    // Procedures of your own sit next to them.
    publish: authed.input(z.object({ id: PostId })).mutation(/* ... */),
  }),
});
```

Each builder answers a router fragment; spread the ones the resource offers.

| Builder                    | Procedures             | Handler gets                                       |
| -------------------------- | ---------------------- | -------------------------------------------------- |
| `list(handler)`            | `list`                 | `{ ctx, pagination, sort, filter }`                |
| `listBy(filterSchema, h)`  | `list`                 | as `list`, `filter` parsed with `filterSchema`     |
| `get(handler)`             | `get`, `getMany`       | `{ ctx, id }`; `getMany` is a `get` per id         |
| `getMany(handler)`         | `getMany`              | `{ ctx, ids }`, for a source that reads many       |
| `create(data, h, output?)` | `create`               | `{ ctx, data }`                                    |
| `update(data, handler)`    | `update`, `updateMany` | `{ ctx, id, data, previousData? }`, one id at once |
| `delete(handler)`          | `delete`, `deleteMany` | `{ ctx, id, previousData? }`, one id at once       |

`id` is parsed with your id schema, so a malformed id answers 400. `data` is
parsed with the schema you give `create` / `update`: react-admin sends the whole
record on save, and the schema keeps the fields the form edits. `create`'s
optional `output` schema is for an answer that holds more than the record (a
secret shown once). The handlers' query types are exported as `RaListQuery`
and `RaListResult`.

#### `getManyReference`

The client sends `getManyReference` to `list` with the target in `filter`.
For a resource that is only ever listed by a reference (a join table, say),
make the target required:

```ts
...comments.listBy(z.looseObject({ postId: PostId }), ({ ctx, filter, ...query }) =>
  ctx.db.comments.page(filter.postId, query)
),
```

A list without `postId` then answers 400.

#### Sources that return everything: `raResource`

Many internal sources read a whole collection (a few hundred rows) and change
one record at a time. `raResource(procedure, definition)` declares such a
resource, and its builders need little more than the source's calls:

```ts
import { raResource } from 'ra-data-trpc/server';

const comments = raResource(authed, {
  record: Comment,
  id: CommentId,
  // Listed only by post: `getManyReference('comments', { target: 'postId' })`.
  filter: z.looseObject({ postId: PostId }),
  all: ({ ctx, filter }) => ctx.db.comments.byPost(filter.postId),
  // The post whose comments `get` reads to find one.
  filterOf: (id) => ({ postId: postIdOf(id) }),
  refusals: { CONFLICT: { key: 'comments.duplicate', field: 'body' } },
});

export const appRouter = t.router({
  comments: t.router({
    ...comments.list(),
    ...comments.get(),
    ...comments.create(CommentFields, ({ ctx, data }) =>
      ctx.db.comments.insert(data)
    ),
    ...comments.update(CommentFields, ({ ctx, id, data }) =>
      ctx.db.comments.update(id, data)
    ),
    ...comments.delete(({ ctx, id }) => ctx.db.comments.remove(id)),
  }),
});
```

| Definition | What it is                                                                     |
| ---------- | ------------------------------------------------------------------------------ |
| `all`      | `({ ctx, filter }) => records`: every record (of `filter`'s target)            |
| `filter`   | optional: what `list` must be asked; else any react-admin filter               |
| `one`      | optional: `({ ctx, id }) => record`, when the source reads one by id           |
| `filterOf` | optional: the filter `get` reads `all` with, for a list that needs one         |
| `refusals` | optional: the source's refusals of a change by tRPC code, as `{ key, field? }` |

- `list()` filters, sorts and pages `all` in memory with `listInMemory` (see
  [Filters](#filters)).
- `get()` (and `getMany`) reads `one`, else finds the id in `all`; else
  `NOT_FOUND`.
- `create(data, run, output?)`: `run` answers the new record, or its id, which
  is then read back.
- `update(data, run)` reads the record back after `run`, and skips `run` when
  `data` would change nothing (react-admin saves the whole form).
- `delete(run)` reads the record first, to answer it.
- Every change maps the source's refusals (a server's `code` or a tRPC client's
  `data.code`) to `RaError`s with your keys; any other failure passes on.
  `raRefusing(refusals)(call)` does the same for a procedure of your own; its
  argument's type is `RaRefusals`.

#### Sources that page by cursor: `page`

Give `raResource` a `page` loader instead of `all` when the source pages natively. `list()` then reads one page and
answers react-admin's `pageInfo` and the next cursor, without a total; `get()`, and the changes' read-backs, read
`one` (without it, they answer `NOT_FOUND`).

```ts
const events = raResource(authed, {
  record: Event,
  id: EventId,
  filter: z.looseObject({ postId: PostId }),
  // Up to `limit` events from `cursor`, newest first, and the cursor after them (none at the end).
  page: ({ ctx, filter, sort, cursor, limit }) =>
    ctx.db.events.byPost(filter.postId, { after: cursor, limit }),
  one: ({ ctx, id }) => ctx.db.events.get(id),
});
```

| `page` gets | What it is                                                                   |
| ----------- | ---------------------------------------------------------------------------- |
| `filter`    | the list's filter, as `filter` parsed it                                     |
| `sort`      | react-admin's `{ field, order }`: refuse (e.g. `raError`) the ones you can't |
| `cursor`    | the `nextCursor` the page before answered; `undefined` for the first page    |
| `limit`     | the page size                                                                |

The source decides which sorts and filters it can answer: a cursor only follows the order the source keeps. Asked
for a page without its cursor (a reload, a link), `list()` reads the pages before it to find it. `listFromPages(page)`
is the same `list` handler, for `raProcedures`' `list` / `listBy`.

Switching a resource from `all` to `page` changes only its definition: replace `all` (and `filterOf`) with `page`, and
give `one` so `get` and the changes' read-backs still find a record. Its `list` then answers `pageInfo` instead of
`total`, which the client [reads on its own](#paging-by-cursor); nothing changes in the app.

```diff
 const events = raResource(authed, {
   record: Event,
   id: EventId,
-  all: ({ ctx }) => ctx.db.events.all(),
+  page: ({ ctx, cursor, limit }) => ctx.db.events.page({ after: cursor, limit }),
+  one: ({ ctx, id }) => ctx.db.events.get(id),
 });
```

#### Many-to-many links: `raSyncLinks`

Links to other records (rows of a join table) are best saved as a field of the
record itself: its `get` answers the linked ids (`customerIds: ['ann', 'bob']`),
the form edits them with `ReferenceArrayInput`, and its `update` makes the join
rows match. The links then change in the record's one call, in one transaction
when the source has them, and react-admin's undoable save undoes them too.

`raSyncLinks({ current, desired, link, unlink })` does the matching: `unlink`
gets the ids no longer in `desired`, then `link` the new ones (each called once,
and not at all with nothing to do). It answers `{ linked, unlinked }`, e.g. to
record who linked what; a failure rejects.

```ts
import { raSyncLinks } from 'ra-data-trpc/server';

...projects.update(ProjectFields, ({ ctx, id, data: { customerIds, ...fields } }) =>
  ctx.db.transaction(async (tx) => {
    await tx.projects.update(id, fields);
    await raSyncLinks({
      current: await tx.projectCustomers.customerIdsOf(id),
      desired: customerIds,
      link: (ids) => tx.projectCustomers.insert(id, ids),
      unlink: (ids) => tx.projectCustomers.remove(id, ids),
    });
  })
),
```

With `raResource`, the record's ids also let `update` skip a save that changes
neither the record nor its links.

### Field schemas: `ra-data-trpc/fields`

Zod alone, so the client can import them too:

- `raOptional(schema)`: an optional form value; react-admin's cleared input
  (`null`, or only spaces) is absent.
- `raCompositeId(parts, separator = ':')`: the id of a record named by its
  parts, such as a link between two records. `.id` validates one, `.of(parts)`
  joins and `.partsOf(id)` splits. The last part may hold the separator.

```ts
import { raCompositeId } from 'ra-data-trpc/fields';

const likeId = raCompositeId(
  z.object({ postId: z.coerce.number(), email: z.email() })
);
likeId.of({ postId: 1, email: 'ann@example.com' }); // '1:ann@example.com'
```

### Server errors

Every procedure the helpers build gets its own error formatter
(`raErrorFormatter`, set with `.errors()`), so you need not change your
router's `errorFormatter`:

- **Input validation** (`BAD_REQUEST` from Zod) answers `data.zodError` as
  `z.treeifyError`. The client drops the leading `data` of `create` and
  `update`, so an issue at `data.title` lands under the form's `title` input.
- **`raError(code, key, field?)`** throws a `RaError`: a `TRPCError` with your
  stable `code`, the `key` as its message (for the client to translate), and,
  with a `field`, that field in `data.zodError` so the message lands under the
  input. `new RaError({ code, key, field, cause })` keeps a cause.
- **`raNotFound()`** throws `NOT_FOUND` without a message, so the client shows
  react-admin's own "no such record".

Any other error goes to your router's `errorFormatter` as before.

## Beyond CRUD: record actions and custom procedures

Not everything an admin does is a create, read, update or delete, and nothing here asks you to make it one. The
resource's router is an ordinary tRPC router: put any procedure next to the convention's (`posts.publish` beside
`posts.update`), and call it with your tRPC client. [`errorKindOf`](#error-kinds) says why such a call failed, as it does
for the provider's.

- **A record action** is an operation on one record that isn't an edit of its fields: "publish", "issue a temporary
  password", "send the invoice again". Make it a procedure of the record's router taking its `id`, and call it from a
  button on the record's page or row (with `useRecordAction` from
  [`park-ui-admin-kit`](https://github.com/BeardBourne/park-ui-admin-kit#record-actions), or ra-core's `useMutation`). Refresh the resource
  afterwards if the action changed it. Don't model it as an `update` with a magic field: the form would send it with
  every save, and undo would "undo" an email that has gone.
- **A custom procedure** is anything that isn't about one record of a resource: a report, a dashboard's figures, an
  import, a search across resources, a bulk job. Call it with your tRPC client (or its React Query hooks) on a page
  of your own (`<CustomRoutes>`). Don't wrap it as a fake resource with a `list` that ignores pagination, or a
  `create` that starts a job: react-admin will cache, page and undo it as if it were records.
- **A resource** is worth it when users list, open and edit the records one by one. Then the convention gives you
  every screen, its cache and its undo for free; and a link between records (a join table) is still best saved as a
  field of the record (see [`raSyncLinks`](#many-to-many-links-rasynclinks)).

## Contract tests

`src/contract.test.ts` runs one suite (`describeDataProviderContract` over
`contractSeed`, exported from `ra-data-trpc/contract` for vitest)
against `ra-data-fakerest` (the oracle) and against this provider talking,
in-process, to an in-memory tRPC router (`httpLink` with a `fetch` that calls
`fetchRequestHandler`). Both must give the same results for every method,
including sort, filter, pagination, `getManyReference`, `updateMany` and
`deleteMany`. `src/server/contract.test.ts` runs the same suite against routers
built with `raProcedures`, and with `raResource`, over in-memory tables, behind
an auth-like middleware. Run it against your own server the same way:

```ts
import {
  contractSeed,
  describeDataProviderContract,
} from 'ra-data-trpc/contract';

describeDataProviderContract('my router', () =>
  providerOverRouterSeededWith(contractSeed)
);
```

`src/httpErrorOf.test.ts` covers the error mapping against a real router (`src/errorKind.test.ts` its kinds),
`src/raCoreList.test.ts` runs ra-core's list controller over a list that pages by cursor, and
`src/raCoreForm.test.ts` renders ra-core's `<EditBase>` and `<Form>` with a bare
`useInput` to show the server's message under the input after a failed save.
`src/server/raProcedures.test.ts` covers the builders, the field errors and the
middlewares through the provider; `src/server/raResource.test.ts` covers
`raResource`, `raRefusing` and the field schemas, and `src/server/raResourcePage.test.ts`
its paging by cursor; `src/server/raSyncLinks.test.ts`
covers `raSyncLinks`, alone and in a `raResource` update.

```sh
pnpm test
```

## Development

```sh
pnpm install
pnpm lint
pnpm tsc
pnpm test
pnpm build # dist/, which is what the package publishes
```

`src/package.test.ts` builds the package and imports its entry points in Node on
its own. Relative imports name their file with its extension (`./schemas.ts`),
which the build turns into `./schemas.js`.

## License

MIT, copyright ra-data-trpc contributors 2026.
