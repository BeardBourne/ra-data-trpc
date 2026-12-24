import { listInMemory } from '../listInMemory.ts';
import type { RaListQuery, RaListResult } from './raProcedures.ts';
import { raNotFound } from './raProcedures.ts';

type MaybePromise<T> = T | Promise<T>;

/**
 * One page of a source that pages by cursor (a DynamoDB Query's `ExclusiveStartKey`, a SQL keyset): up to `limit`
 * records from `cursor` (from the start, without one) in `sort`'s order, matching `filter`, and the cursor after them,
 * or none at the end. The source decides which sorts and filters it can answer, and refuses the others.
 */
export type RaPageLoader<Ctx, R, Filter> = (args: {
  ctx: Ctx;
  filter: Filter;
  sort: RaListQuery<Filter>['sort'];
  cursor: string | undefined;
  limit: number;
}) => MaybePromise<{ data: ReadonlyArray<R>; nextCursor?: string | undefined }>;

/**
 * A `list` handler over a source that pages by cursor: answers react-admin's `pageInfo` instead of a total, and the
 * next page's cursor, which the client sends back for it. Asked for a page without its cursor (a reload, a link), it
 * reads the pages before it to find it.
 */
export const listFromPages =
  <Ctx, R extends { id: string | number }, Filter>(
    page: RaPageLoader<Ctx, R, Filter>
  ) =>
  async ({
    ctx,
    pagination,
    sort,
    filter,
    cursor,
  }: RaListQuery<Filter> & { ctx: Ctx }): Promise<RaListResult<R>> => {
    const read = (from: string | undefined) =>
      Promise.resolve(
        page({ ctx, filter, sort, cursor: from, limit: pagination.perPage })
      );
    // `null`: the source ended before the page.
    const startOf = (
      skipped: number,
      from: string | undefined
    ): Promise<string | undefined | null> =>
      skipped === 0
        ? Promise.resolve(from)
        : read(from).then(({ nextCursor }) =>
            nextCursor === undefined ? null : startOf(skipped - 1, nextCursor)
          );
    const start = cursor ?? (await startOf(pagination.page - 1, undefined));
    const { data, nextCursor } =
      start === null ? { data: [], nextCursor: undefined } : await read(start);
    return {
      data: [...data],
      pageInfo: {
        hasNextPage: nextCursor !== undefined,
        hasPreviousPage: pagination.page > 1,
      },
      nextCursor,
    };
  };

/**
 * A `list` handler over a source that returns the whole collection: `all` reads it (for the filter's target, when it
 * is a reference list), then this filters (ra-data-fakerest's dialect: equality, arrays, `_gte` `_gt` `_lte` `_lt`
 * `_neq`, `q`), sorts and pages it in memory. Fine for the hundreds of rows an internal list holds.
 */
export const listFromAll =
  <
    Ctx,
    R extends { id: string | number },
    Filter extends Record<string, unknown>,
  >(
    all: (args: { ctx: Ctx; filter: Filter }) => MaybePromise<ReadonlyArray<R>>
  ) =>
  async ({
    ctx,
    ...query
  }: RaListQuery<Filter> & { ctx: Ctx }): Promise<RaListResult<R>> =>
    listInMemory(await all({ ctx, filter: query.filter }), query);

/** A `get` handler over a source that returns the whole collection: the record with the id, else NOT_FOUND. */
export const getFromAll =
  <Ctx, R extends { id: string | number }>(
    all: (args: { ctx: Ctx }) => MaybePromise<ReadonlyArray<R>>
  ) =>
  ({ ctx, id }: { ctx: Ctx; id: string | number }): Promise<R> =>
    Promise.resolve(all({ ctx })).then(
      (records) => records.find((record) => record.id === id) ?? raNotFound()
    );
