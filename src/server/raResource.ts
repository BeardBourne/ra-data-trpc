import {
  TRPC_ERROR_CODES_BY_KEY,
  type TRPC_ERROR_CODE_KEY,
} from '@trpc/server/rpc';
import { raFilter } from '../schemas.ts';
import { isEqual } from 'es-toolkit';
import { z } from 'zod';
import {
  getFromAll,
  listFromAll,
  listFromPages,
  type RaPageLoader,
} from './inMemory.ts';
import { raError } from './raError.ts';
import {
  type BaseProcedure,
  type Ctx,
  raNotFound,
  raProcedures,
} from './raProcedures.ts';

type MaybePromise<T> = T | Promise<T>;

type Identifier = string | number;

/** A refusal of the data source, by its tRPC code, as the client's key and the field it is about. */
type Refusal = { key: string; field?: string };

export type RaRefusals = Readonly<
  Partial<Record<TRPC_ERROR_CODE_KEY, Refusal>>
>;

const TrpcCode = z.custom<TRPC_ERROR_CODE_KEY>(
  (value) =>
    typeof value === 'string' && Object.hasOwn(TRPC_ERROR_CODES_BY_KEY, value)
);

/** Read structurally: a tRPC client's error (`data.code`) or a server's (`code`). */
const codeOf = (error: unknown) =>
  z
    .union([
      z
        .object({ data: z.object({ code: TrpcCode }) })
        .transform(({ data }) => data.code),
      z.object({ code: TrpcCode }).transform(({ code }) => code),
    ])
    .safeParse(error).data;

/**
 * The source's refusals by code, as `RaError`s with the client's keys: a data source's own messages are for its logs.
 * Any other failure passes on as it is.
 */
export const raRefusing =
  (refusals: RaRefusals) =>
  <T>(call: MaybePromise<T>): Promise<T> =>
    Promise.resolve(call).catch((error: unknown) => {
      const code = codeOf(error);
      const refusal = code === undefined ? undefined : refusals[code];
      return code === undefined || refusal === undefined
        ? Promise.reject(error)
        : raError(code, refusal.key, refusal.field);
    });

type One<C, R, Id> = (args: { ctx: C; id: Id }) => MaybePromise<R>;

type CommonDefinition<R, Id, Filter, FilterInput> = {
  record: z.ZodType<R>;
  id: z.ZodType<Id>;
  /** What `list` must be asked, e.g. `z.looseObject({ postId: PostId })` for comments listed by post. */
  filter?: z.ZodType<Filter, FilterInput>;
  /** The source's refusals of a change, as the client's keys. */
  refusals?: RaRefusals;
};

/** A source that reads whole collections: `list` and `get` read `all` in memory. */
type AllDefinition<C, R, Id, Filter> = {
  /** Every record, of `filter`'s target when the list needs one; `list` and `get` read it in memory. */
  all: (args: { ctx: C; filter: Filter }) => MaybePromise<ReadonlyArray<R>>;
  page?: never;
  /** One record, when the source reads one by its id; else `get` finds it in `all`. */
  one?: One<C, R, Id>;
  /** The filter `get` reads the record's collection with, for a list that needs one. */
  filterOf?: (id: Id) => Filter;
};

/** A source that pages by cursor: `list` reads one page of it, without a total; `get` reads `one`. */
type PageDefinition<C, R, Id, Filter> = {
  /** One page, from a cursor: see `RaPageLoader`. */
  page: RaPageLoader<C, R, Filter>;
  all?: never;
  /** One record, by its id: what `get` answers, and the changes read back. Without it they answer NOT_FOUND. */
  one?: One<C, R, Id>;
  filterOf?: never;
};

type ResourceDefinition<C, R, Id, Filter, FilterInput> = CommonDefinition<
  R,
  Id,
  Filter,
  FilterInput
> &
  (AllDefinition<C, R, Id, Filter> | PageDefinition<C, R, Id, Filter>);

/**
 * A resource over a source that reads whole collections (a few hundred rows), or pages by cursor (`page`), and writes
 * one record at a time, in ra-data-trpc's convention. Like `raProcedures`, each method answers a router fragment to
 * spread; here they need little more than the source's calls:
 *
 * - `list()` reads `all` in memory (filter, sort, page), or one `page` (react-admin's `pageInfo`, no total); `get()`
 *   reads `one`, else finds the id in `all` (NOT_FOUND).
 * - `create` answers the record its call returns, or reads back the id it returns.
 * - `update` reads the record back after its call, and skips the call when `data` would change nothing (react-admin
 *   saves the whole form, changed or not).
 * - `delete` reads the record first, to answer it.
 * - Every change maps the source's refusals (`refusals`) to the client's keys.
 *
 * ```ts
 * const comments = raResource(authed, {
 *   record: Comment, id: CommentId, filter: z.looseObject({ postId: PostId }),
 *   all: ({ ctx, filter }) => ctx.db.comments.byPost(filter.postId),
 *   filterOf: (id) => ({ postId: postIdOf(id) }),
 *   refusals: { CONFLICT: { key: 'comments.duplicate', field: 'body' } },
 * });
 * router({ ...comments.list(), ...comments.get(), ...comments.delete(({ ctx, id }) => ctx.db.comments.remove(id)) });
 * ```
 */
export const raResource = <
  TContext,
  TMeta,
  TOverrides,
  TErrorShape,
  R extends { id: Identifier },
  Id extends Identifier,
  Filter extends Record<string, unknown> = Record<string, unknown>,
  FilterInput = Filter,
>(
  procedure: BaseProcedure<TContext, TMeta, TOverrides, TErrorShape>,
  definition: ResourceDefinition<
    Ctx<TContext, TMeta, TOverrides, TErrorShape>,
    R,
    Id,
    Filter,
    FilterInput
  >
) => {
  type C = Ctx<TContext, TMeta, TOverrides, TErrorShape>;
  const procedures = raProcedures(procedure, definition);
  const filter: z.ZodType<Filter, Filter | FilterInput> =
    definition.filter ??
    z.custom<Filter>((value) => raFilter.safeParse(value).success);
  const refusing = raRefusing(definition.refusals ?? {});
  const fromAll = (all: AllDefinition<C, R, Id, Filter>['all'], id: Id) =>
    getFromAll(({ ctx: own }: { ctx: C }) =>
      all({ ctx: own, filter: definition.filterOf?.(id) ?? filter.parse({}) })
    );
  const read = ({ ctx, id }: { ctx: C; id: Id }): Promise<R> =>
    definition.one !== undefined
      ? Promise.resolve(definition.one({ ctx, id }))
      : definition.page === undefined
        ? fromAll(definition.all, id)({ ctx, id })
        : Promise.resolve().then(raNotFound);

  return {
    list: () =>
      procedures.listBy(
        filter,
        definition.page === undefined
          ? listFromAll(definition.all)
          : listFromPages(definition.page)
      ),
    /** `get` and `getMany`. */
    get: () => procedures.get(read),
    /**
     * `create`, its form's values validated with `data`: `run` answers the new record (`output`, when it is more than
     * the record) or its id, which is then read.
     */
    create: <Data, Out extends { id: Identifier } = R, DataInput = Data>(
      data: z.ZodType<Data, DataInput>,
      run: (args: { ctx: C; data: Data }) => MaybePromise<Out | Id>,
      output?: z.ZodType<Out>
    ) =>
      procedures.create<Data, Out | R, DataInput>(
        data,
        ({ ctx, data: values }) =>
          refusing(run({ ctx, data: values })).then(
            (created): MaybePromise<Out | R> =>
              typeof created === 'object' ? created : read({ ctx, id: created })
          ),
        output
      ),
    /** `update` (and `updateMany`), its form's values validated with `data`. */
    update: <Data, DataInput = Data>(
      data: z.ZodType<Data, DataInput>,
      run: (args: { ctx: C; id: Id; data: Data }) => unknown
    ) =>
      procedures.update(data, ({ ctx, id, data: values, previousData }) =>
        (isEqual(values, data.safeParse(previousData).data)
          ? Promise.resolve()
          : refusing(run({ ctx, id, data: values }))
        ).then(() => read({ ctx, id }))
      ),
    /** `delete` (and `deleteMany`). */
    delete: (run: (args: { ctx: C; id: Id }) => unknown) =>
      procedures.delete(({ ctx, id }) =>
        read({ ctx, id }).then((record) =>
          refusing(run({ ctx, id })).then(() => record)
        )
      ),
  };
};
