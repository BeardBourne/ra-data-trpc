/* oxlint-disable typescript/no-unnecessary-type-parameters -- DataProvider methods are generic over the caller's record type; the signatures must match */
import type {
  CreateParams,
  DataProvider,
  DeleteManyParams,
  DeleteParams,
  GetListParams,
  GetManyParams,
  GetManyReferenceParams,
  GetOneParams,
  Identifier,
  QueryFunctionContext,
  RaRecord,
  UpdateManyParams,
  UpdateParams,
} from 'ra-core';
import { z } from 'zod';
import { httpErrorOf, type MapTrpcError } from './httpErrorOf.ts';
import { checkedListParams, type TrpcListParams } from './listParams.ts';
import { type CursorMemory, cursorMemory } from './cursorMemory.ts';
import { raAnyListOutput, raIdsOutput, raRecord } from './schemas.ts';

type RequestOptions = { signal?: AbortSignal | undefined };

/**
 * The slice of tRPC's untyped client this package needs. `TRPCUntypedClient`
 * (from `createTRPCUntypedClient`) satisfies it as is.
 */
export type TrpcTransport = {
  query(path: string, input: unknown, opts?: RequestOptions): Promise<unknown>;
  mutation(
    path: string,
    input: unknown,
    opts?: RequestOptions
  ): Promise<unknown>;
};

export type ProcedureName =
  | 'list'
  | 'get'
  | 'getMany'
  | 'create'
  | 'update'
  | 'updateMany'
  | 'delete'
  | 'deleteMany';

/** The procedures that change records. */
export type WriteProcedureName = Extract<
  ProcedureName,
  'create' | 'update' | 'updateMany' | 'delete' | 'deleteMany'
>;

/** A write that succeeded: what `onMutated` is told. */
export type TrpcMutation = {
  resource: string;
  procedure: WriteProcedureName;
  /** The procedure's full path, as called (after `routerPaths`, `procedures` and `resolvePath`). */
  path: string;
  /** The records it changed: the created, updated or deleted one, or the ids `updateMany` / `deleteMany` answered. */
  ids: Array<Identifier>;
};

export type TrpcDataProviderOptions = {
  /** Resource name -> router path (may be nested, e.g. `{ devices: 'admin.device' }`). Default: the resource name. */
  routerPaths?: Readonly<Record<string, string>>;
  /** Per resource, rename individual procedures (e.g. `{ posts: { list: 'search' } }`). */
  procedures?: Readonly<Record<string, Partial<Record<ProcedureName, string>>>>;
  /** Full control: return the complete procedure path, or `undefined` to fall back to the options above. */
  resolvePath?: (
    resource: string,
    procedure: ProcedureName
  ) => string | undefined;
  /**
   * Adjust the `HttpError` a failed call rejects with: return the fields to
   * change (`message`, `status`, `fieldErrors`, `formError`), an `Error` to
   * reject with as is (e.g. an `HttpError`), or `undefined` for the default. Called only for errors the
   * server answered (see `TrpcFailure`).
   */
  mapError?: MapTrpcError;
  /**
   * Called after each successful write, e.g. to refresh other caches of the same records (react-admin refreshes its
   * own). Not awaited, and its failure doesn't fail the write: it is logged.
   */
  onMutated?: (mutation: TrpcMutation) => unknown;
  /** Per resource, check the `filter` and `sort` of `getList` and `getManyReference` (see `TrpcListParams`). Opt-in. */
  listParams?: Readonly<Record<string, TrpcListParams>>;
};

const recordOf = <R extends RaRecord>() =>
  z.custom<R>((value) => raRecord.safeParse(value).success, {
    error: 'expected an object with a string or number `id`',
  });

const parseResponse = <S extends z.ZodType>(
  path: string,
  schema: S,
  value: unknown
): z.output<S> => {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(
      `ra-data-trpc: procedure "${path}" returned an unexpected shape:\n${z.prettifyError(result.error)}`
    );
  }
  return result.data;
};

const DEFAULT_PAGINATION = { page: 1, perPage: 10 } as const;
const DEFAULT_SORT = { field: 'id', order: 'ASC' } as const;

const listInput = (
  pagination: GetListParams['pagination'],
  sort: GetListParams['sort'],
  filter: unknown
) => ({
  pagination: pagination ?? DEFAULT_PAGINATION,
  sort: sort ?? DEFAULT_SORT,
  filter: filter ?? {},
});

type ListInput = ReturnType<typeof listInput>;

/** `list`'s input, from ra-core's params once `listParams` checked them; a reference's target is added after. */
const checkedListInput = (
  listParams: TrpcListParams | undefined,
  {
    pagination,
    sort,
    filter,
  }: Pick<GetListParams, 'pagination' | 'sort' | 'filter'>,
  target?: Record<string, Identifier>
) => {
  const checked = checkedListParams(listParams, sort, filter);
  return listInput(
    pagination,
    checked.sort,
    target === undefined ? checked.filter : { ...checked.filter, ...target }
  );
};

const updateInput = (id: unknown, data: unknown, previousData: unknown) => ({
  id,
  data,
  previousData,
});

const deleteInput = (id: unknown, previousData: unknown) => ({
  id,
  previousData,
});

type Call = <S extends z.ZodType>(
  resource: string,
  procedure: ProcedureName,
  input: unknown,
  schema: S,
  signal?: AbortSignal
) => Promise<z.output<S>>;

/** A page with its total, or, from a list that pages by cursor, with react-admin's `pageInfo`. */
const listWith =
  (query: Call, cursors: CursorMemory) =>
  <R extends RaRecord>(
    resource: string,
    input: ListInput,
    signal: AbortSignal | undefined
  ) => {
    const cursor = cursors.of(resource, input);
    return query(
      resource,
      'list',
      cursor === undefined ? input : { ...input, cursor },
      raAnyListOutput(recordOf<R>()),
      signal
    ).then((result) => {
      if ('total' in result) {
        return { data: result.data, total: result.total };
      }
      cursors.rememberNext(resource, input, result.nextCursor);
      return { data: result.data, pageInfo: result.pageInfo };
    });
  };

const readMethods = (
  query: Call,
  cursors: CursorMemory,
  listParams: TrpcDataProviderOptions['listParams']
) => ({
  getList: <R extends RaRecord>(
    resource: string,
    params: GetListParams & QueryFunctionContext
  ) =>
    listWith(query, cursors)<R>(
      resource,
      checkedListInput(listParams?.[resource], params),
      params.signal
    ),

  getOne: <R extends RaRecord>(
    resource: string,
    params: GetOneParams<R> & QueryFunctionContext
  ) =>
    query(
      resource,
      'get',
      { id: params.id },
      recordOf<R>(),
      params.signal
    ).then((data) => ({ data })),

  getMany: <R extends RaRecord>(
    resource: string,
    params: GetManyParams<R> & QueryFunctionContext
  ) =>
    query(
      resource,
      'getMany',
      { ids: params.ids },
      z.array(recordOf<R>()),
      params.signal
    ).then((data) => ({ data })),

  getManyReference: <R extends RaRecord>(
    resource: string,
    params: GetManyReferenceParams & QueryFunctionContext
  ) =>
    listWith(query, cursors)<R>(
      resource,
      checkedListInput(listParams?.[resource], params, {
        [params.target]: params.id,
      }),
      params.signal
    ),
});

type Mutated = (
  resource: string,
  procedure: WriteProcedureName,
  ids: Array<Identifier>
) => void;

/** `{ data }`, once `mutated` is told which records changed. */
const answered =
  <T>(
    mutated: Mutated,
    resource: string,
    procedure: WriteProcedureName,
    ids: (data: T) => Array<Identifier>
  ) =>
  (data: T) => {
    mutated(resource, procedure, ids(data));
    return { data };
  };

const idOf = ({ id }: RaRecord) => [id];

const writeMethods = (mutate: Call, mutated: Mutated) => ({
  create: <R extends RaRecord>(resource: string, params: CreateParams) =>
    mutate(resource, 'create', { data: params.data }, recordOf<R>()).then(
      answered<R>(mutated, resource, 'create', idOf)
    ),

  update: <R extends RaRecord>(resource: string, params: UpdateParams) =>
    mutate(
      resource,
      'update',
      updateInput(params.id, params.data, params.previousData),
      recordOf<R>()
    ).then(answered<R>(mutated, resource, 'update', idOf)),

  updateMany: (resource: string, params: UpdateManyParams) =>
    mutate(
      resource,
      'updateMany',
      { ids: params.ids, data: params.data },
      raIdsOutput
    ).then(
      answered<Array<Identifier>>(mutated, resource, 'updateMany', (ids) => ids)
    ),

  delete: <R extends RaRecord>(resource: string, params: DeleteParams<R>) =>
    mutate(
      resource,
      'delete',
      deleteInput(params.id, params.previousData),
      recordOf<R>()
    ).then(answered<R>(mutated, resource, 'delete', idOf)),

  deleteMany: <R extends RaRecord>(
    resource: string,
    params: DeleteManyParams<R>
  ) =>
    mutate(resource, 'deleteMany', { ids: params.ids }, raIdsOutput).then(
      answered<Array<Identifier>>(mutated, resource, 'deleteMany', (ids) => ids)
    ),
});

export const createTrpcDataProvider = (
  transport: TrpcTransport,
  options: TrpcDataProviderOptions = {}
): DataProvider => {
  const pathOf = (resource: string, procedure: ProcedureName): string =>
    options.resolvePath?.(resource, procedure) ??
    `${options.routerPaths?.[resource] ?? resource}.${options.procedures?.[resource]?.[procedure] ?? procedure}`;

  const call =
    (kind: 'query' | 'mutation'): Call =>
    (resource, procedure, input, schema, signal) => {
      const path = pathOf(resource, procedure);
      return transport[kind](path, input, { signal })
        .catch((error: unknown) =>
          Promise.reject(
            httpErrorOf(error, { resource, procedure, path }, options.mapError)
          )
        )
        .then((value) => parseResponse(path, schema, value));
    };

  // Told after the write, and never awaited: it reports a change that has already happened.
  const mutated: Mutated = (resource, procedure, ids) => {
    Promise.resolve()
      .then(() =>
        options.onMutated?.({
          resource,
          procedure,
          path: pathOf(resource, procedure),
          ids,
        })
      )
      .catch((error: unknown) => {
        console.error('ra-data-trpc: onMutated failed', error);
      });
  };

  return {
    ...readMethods(call('query'), cursorMemory(), options.listParams),
    ...writeMethods(call('mutation'), mutated),
  };
};
