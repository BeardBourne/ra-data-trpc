import type {
  AnyRouter,
  inferRouterInputs,
  inferRouterOutputs,
} from '@trpc/server';

type Leaf =
  | string
  | number
  | boolean
  | bigint
  | symbol
  | null
  | undefined
  | Date
  | ReadonlyArray<unknown>
  | ((...args: never) => unknown);

/** One less depth; `never` ends the descent. */
type Shallower = [never, 0, 1, 2, 3];

/** The keys of `T` but its index signatures. */
type KnownKeys<T> = keyof {
  [K in keyof T as string extends K ? never : K]: unknown;
} &
  string;

/**
 * The paths of `T`'s fields: its keys, and the dotted paths into the objects below them (`author.name`), at most
 * `Depth` levels further down. Arrays end a path, as react-admin's array inputs read their items relative to it.
 * Index signatures (`Record<string, unknown>`) give no path, so a plain `string` is never one.
 */
export type FieldPath<T, Depth extends number = 2> = [Depth] extends [never]
  ? never
  : T extends Leaf
    ? never
    : {
        [K in KnownKeys<T>]:
          | K
          | `${K}.${FieldPath<NonNullable<T[K & keyof T]>, Shallower[Depth]>}`;
      }[KnownKeys<T>];

type At<T, Path extends string> = Path extends ''
  ? T
  : Path extends `${infer Head}.${infer Rest}`
    ? Head extends keyof T
      ? At<T[Head], Rest>
      : never
    : Path extends keyof T
      ? T[Path]
      : never;

/** A sub-router with at least one procedure in ra-data-trpc's shape (see `createTrpcDataProvider`). */
type IsResource<Out, In> = Out extends {
  list: { data: ReadonlyArray<unknown> } & (
    | { total: number }
    | { pageInfo: unknown }
  );
}
  ? true
  : In extends { get: { id: unknown } }
    ? true
    : In extends { create: { data: unknown } }
      ? true
      : In extends { update: { id: unknown; data: unknown } }
        ? true
        : In extends { delete: { id: unknown } }
          ? true
          : false;

/** `get`'s answer; else an item of `list`'s page; else what a change answers. */
type RecordOfOutputs<Out> = Out extends { get: infer R }
  ? R
  : Out extends { list: { data: ReadonlyArray<infer R> } }
    ? R
    : Out extends { create: infer R }
      ? R
      : Out extends { update: infer R }
        ? R
        : Out extends { delete: infer R }
          ? R
          : never;

type DataOf<In, Procedure extends 'create' | 'update'> =
  In extends Record<Procedure, { data: infer D }> ? D : never;

type FilterOf<In> = In extends { list: { filter: infer F } } ? F : never;

/** What a resource's procedures take and answer; `never` where it has no such procedure. */
type ResourceTypes<Out, In> = {
  /** What `get` answers (or `list`'s items, or a change's answer). */
  record: RecordOfOutputs<Out>;
  /** `create`'s `data`: the create form's values. */
  createData: DataOf<In, 'create'>;
  /** `update`'s `data`: the edit form's values. */
  updateData: DataOf<In, 'update'>;
  /** `list`'s `filter`. */
  filter: FilterOf<In>;
};

/**
 * The resources of `TRouter` (of its sub-router at the dotted `Path`, when the data provider's paths start there), by
 * name, with their types: `TypedResources<AppRouter>['posts']['record']`.
 */
export type TypedResources<
  TRouter extends AnyRouter,
  Path extends string = '',
> = {
  [
    Name in keyof At<inferRouterOutputs<TRouter>, Path> & string as IsResource<
      At<inferRouterOutputs<TRouter>, Path>[Name],
      At<inferRouterInputs<TRouter>, Path>[Name]
    > extends true
      ? Name
      : never
  ]: ResourceTypes<
    At<inferRouterOutputs<TRouter>, Path>[Name],
    At<inferRouterInputs<TRouter>, Path>[Name]
  >;
};

/** The names of `TRouter`'s resources (under the sub-router `Path`). */
export type ResourceName<
  TRouter extends AnyRouter,
  Path extends string = '',
> = keyof TypedResources<TRouter, Path> & string;

/**
 * The record of a resource, from what its procedures answer: `RecordOf<AppRouter, 'posts'>` is `get`'s output (else
 * `list`'s items, else a change's answer). Same as `TypedResources<AppRouter>['posts']['record']`.
 */
export type RecordOf<
  TRouter extends AnyRouter,
  Name extends ResourceName<TRouter, Path>,
  Path extends string = '',
> = TypedResources<TRouter, Path>[Name]['record'];

/** A field path of `T`, checked: `fieldsOf<Post>()('title')` is `'title'`, and `'titel'` doesn't compile. */
export const fieldsOf =
  <T>() =>
  <const P extends FieldPath<T>>(path: P): P =>
    path;

/** One resource: its name, and its field paths, checked against what its procedures answer and take. */
export type TypedResource<
  Name extends string,
  Types extends ResourceTypes<unknown, unknown>,
> = {
  readonly name: Name;
  /** A path of the record, e.g. a column's or a sort's `source`. */
  readonly field: <const P extends FieldPath<Types['record']>>(path: P) => P;
  /** A path of `create`'s `data`, e.g. a create form's input. */
  readonly createField: <const P extends FieldPath<Types['createData']>>(
    path: P
  ) => P;
  /** A path of `update`'s `data`, e.g. an edit form's input. */
  readonly updateField: <const P extends FieldPath<Types['updateData']>>(
    path: P
  ) => P;
  /** A key of `list`'s `filter`, when the procedure declares them. */
  readonly filterField: <const P extends FieldPath<Types['filter']>>(
    path: P
  ) => P;
};

/**
 * The resources of a router, checked at compile time: `resource('posts')` exists only if the router has a `posts`
 * resource in ra-data-trpc's shape, and its `field('title')` only if its record has `title`. Strings are passed
 * through unchanged; only the types are new.
 *
 * ```ts
 * export const resource = createTypedResources<AppRouter>();
 * const posts = resource('posts');
 * <DataTable.Col source={posts.field('title')} />;
 * ```
 *
 * `Path` is the sub-router the resources are under, for a data provider whose paths start there (`resolvePath`).
 */
export const createTypedResources =
  <TRouter extends AnyRouter, Path extends string = ''>() =>
  <const Name extends keyof TypedResources<TRouter, Path> & string>(
    name: Name
  ): TypedResource<Name, TypedResources<TRouter, Path>[Name]> => ({
    name,
    field: (path) => path,
    createField: (path) => path,
    updateField: (path) => path,
    filterField: (path) => path,
  });
