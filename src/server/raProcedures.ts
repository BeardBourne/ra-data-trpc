import type {
  inferProcedureBuilderResolverOptions,
  TRPCProcedureBuilder,
  TRPCUnsetMarker,
} from '@trpc/server';
import { TRPCError } from '@trpc/server';
import type { raPageInfo, raPagination, raSort } from '../schemas.ts';
import { raAnyListOutput, raFilter, raListInput } from '../schemas.ts';
import { z } from 'zod';
import { raErrorFormatter } from './raError.ts';

/**
 * The app's base procedure (its tRPC instance's procedure with the auth middleware), before any input or output: each
 * procedure here builds on it, so it runs the app's middlewares and its resolver gets the app's context.
 */
export type BaseProcedure<TContext, TMeta, TOverrides, TErrorShape> =
  TRPCProcedureBuilder<
    TContext,
    TMeta,
    TOverrides,
    TRPCUnsetMarker,
    TRPCUnsetMarker,
    TRPCUnsetMarker,
    TRPCUnsetMarker,
    false,
    TErrorShape
  >;

type MaybePromise<T> = T | Promise<T>;

/** react-admin's identifiers. */
type Identifier = string | number;

/**
 * What `list` is asked: a page, an order and a filter, as react-admin sends them, and, for a list that pages by cursor,
 * the cursor it answered for this page, when the client has it.
 */
export type RaListQuery<Filter> = {
  pagination: z.infer<typeof raPagination>;
  sort: z.infer<typeof raSort>;
  filter: Filter;
  cursor?: string | undefined;
};

/**
 * A page of records and the count of every match; or, for a source that pages by cursor and doesn't count, whether
 * there are pages around it and the cursor of the next.
 */
export type RaListResult<R> =
  | { data: Array<R>; total: number }
  | {
      data: Array<R>;
      pageInfo: z.infer<typeof raPageInfo>;
      nextCursor?: string | undefined;
    };

/** The resource's record (what every procedure but `create` may answer more than) and its id. */
type ResourceSchemas<R, Id> = { record: z.ZodType<R>; id: z.ZodType<Id> };

export type Ctx<TContext, TMeta, TOverrides, TErrorShape> =
  inferProcedureBuilderResolverOptions<
    BaseProcedure<TContext, TMeta, TOverrides, TErrorShape>
  >['ctx'];

/** react-admin's `previousData`, which it sends with `update` and `delete`: the record as the page had it. */
const previousData = z.record(z.string(), z.unknown()).optional();

/** In order, so that a failure leaves the records after it untouched, as one at a time would. */
const eachInTurn = <Id>(
  ids: ReadonlyArray<Id>,
  run: (id: Id) => unknown
): Promise<Array<Id>> =>
  ids
    .reduce<Promise<unknown>>(
      (previous, id) => previous.then(() => run(id)),
      Promise.resolve()
    )
    .then(() => [...ids]);

const readersOf = <
  TContext,
  TMeta,
  TOverrides,
  TErrorShape,
  R extends { id: Identifier },
  Id extends Identifier,
>(
  procedure: BaseProcedure<TContext, TMeta, TOverrides, TErrorShape>,
  { record, id }: ResourceSchemas<R, Id>
) => {
  type C = Ctx<TContext, TMeta, TOverrides, TErrorShape>;
  type ListHandler<Filter> = (
    args: RaListQuery<Filter> & { ctx: C }
  ) => MaybePromise<RaListResult<R>>;

  // Before the input, so that it formats input validation errors too.
  const base = procedure.errors(raErrorFormatter);

  const listBy = <Filter, FilterInput = Filter>(
    filter: z.ZodType<Filter, FilterInput>,
    handler: ListHandler<Filter>
  ) => ({
    list: base
      .input(raListInput.extend({ filter }))
      .output(raAnyListOutput(record))
      .query(({ ctx, input }) => handler({ ctx, ...input })),
  });

  const getMany = (
    handler: (args: { ctx: C; ids: Array<Id> }) => MaybePromise<Array<R>>
  ) => ({
    getMany: base
      .input(z.object({ ids: z.array(id) }))
      .output(z.array(record))
      .query(({ ctx, input }) => handler({ ctx, ids: input.ids })),
  });

  const get = (handler: (args: { ctx: C; id: Id }) => MaybePromise<R>) => ({
    get: base
      .input(z.object({ id }))
      .output(record)
      .query(({ ctx, input }) => handler({ ctx, id: input.id })),
    ...getMany(({ ctx, ids }) =>
      Promise.all(ids.map((one) => Promise.resolve(handler({ ctx, id: one }))))
    ),
  });

  return {
    /**
     * `list`, and `getManyReference` (its target is a key of `filter`): react-admin's `{ pagination, sort, filter }`.
     * The handler answers a total, or a page by cursor (`pageInfo`, `nextCursor`).
     */
    list: (handler: ListHandler<Record<string, unknown>>) =>
      listBy(raFilter, handler),
    /**
     * `list` whose filter must match `filter`, e.g. `z.looseObject({ postId: PostId })` for a list that only answers
     * `getManyReference('comments', { target: 'postId' })`. A filter that doesn't match answers 400.
     */
    listBy,
    /** `get`, and `getMany` as a `get` per id. */
    get,
    /** `getMany` in one call, when the source can read many at once; spread it after `get`. */
    getMany,
  };
};

const writersOf = <
  TContext,
  TMeta,
  TOverrides,
  TErrorShape,
  R extends { id: Identifier },
  Id extends Identifier,
>(
  procedure: BaseProcedure<TContext, TMeta, TOverrides, TErrorShape>,
  { record, id }: ResourceSchemas<R, Id>
) => {
  type C = Ctx<TContext, TMeta, TOverrides, TErrorShape>;
  type Previous = { previousData?: Record<string, unknown> | undefined };

  const base = procedure.errors(raErrorFormatter);
  const ids = z.object({ ids: z.array(id) });

  return {
    /**
     * `create`, its form's values validated with `data`. `output` is what it answers, when that is more than the
     * record (a secret shown once, say).
     */
    create: <Data, Out extends { id: Identifier } = R, DataInput = Data>(
      data: z.ZodType<Data, DataInput>,
      handler: (args: { ctx: C; data: Data }) => MaybePromise<Out>,
      output?: z.ZodType<Out>
    ) => ({
      create: base
        .input(z.object({ data }))
        .output(output ?? record)
        .mutation(({ ctx, input }) => handler({ ctx, data: input.data })),
    }),
    /**
     * `update`, and `updateMany` as an `update` per id in turn. react-admin sends the whole record; `data` keeps what
     * it edits.
     */
    update: <Data, DataInput = Data>(
      data: z.ZodType<Data, DataInput>,
      handler: (
        args: { ctx: C; id: Id; data: Data } & Previous
      ) => MaybePromise<R>
    ) => ({
      update: base
        .input(z.object({ id, data, previousData }))
        .output(record)
        .mutation(({ ctx, input }) => handler({ ctx, ...input })),
      updateMany: base
        .input(ids.extend({ data }))
        .output(z.array(id))
        .mutation(({ ctx, input }) =>
          eachInTurn(input.ids, (one) =>
            handler({ ctx, id: one, data: input.data })
          )
        ),
    }),
    /** `delete` (answering the deleted record), and `deleteMany` as a `delete` per id in turn. */
    delete: (
      handler: (args: { ctx: C; id: Id } & Previous) => MaybePromise<R>
    ) => ({
      delete: base
        .input(z.object({ id, previousData }))
        .output(record)
        .mutation(({ ctx, input }) => handler({ ctx, ...input })),
      deleteMany: base
        .input(ids)
        .output(z.array(id))
        .mutation(({ ctx, input }) =>
          eachInTurn(input.ids, (one) => handler({ ctx, id: one }))
        ),
    }),
  };
};

/**
 * Builders of a resource's procedures in ra-data-trpc's convention, over the app's own `procedure` (which runs its
 * middlewares: auth, logging) and the resource's `record` and `id` schemas. Each builder answers a router fragment, so
 * the router spreads the ones it offers next to any procedure of its own:
 *
 * ```ts
 * const posts = raProcedures(authedProcedure, { record: Post, id: PostId });
 * export const appRouter = router({
 *   posts: router({
 *     ...posts.list(({ ctx, ...query }) => ctx.db.posts.page(query)),
 *     ...posts.get(({ ctx, id }) => ctx.db.posts.get(id)),
 *     ...posts.create(PostInput, ({ ctx, data }) => ctx.db.posts.insert(data)),
 *     publish: authedProcedure.input(...).mutation(...),
 *   }),
 * });
 * ```
 *
 * Inputs are validated with the given schemas, so a `data` issue reaches the client at the record's field path. A
 * handler may throw a `RaError` for a refusal about a field.
 */
export const raProcedures = <
  TContext,
  TMeta,
  TOverrides,
  TErrorShape,
  R extends { id: Identifier },
  Id extends Identifier,
>(
  procedure: BaseProcedure<TContext, TMeta, TOverrides, TErrorShape>,
  schemas: ResourceSchemas<R, Id>
) => ({ ...readersOf(procedure, schemas), ...writersOf(procedure, schemas) });

/** NOT_FOUND without a message, so the client shows its own "no such record". */
export const raNotFound = (): never => {
  throw new TRPCError({ code: 'NOT_FOUND' });
};
