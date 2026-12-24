import {
  type GetListParams,
  type GetManyParams,
  type GetOneParams,
  type RaRecord,
  useGetList,
  useGetMany,
  useGetOne,
  useListContext,
  useRecordContext,
  type UseGetListOptions,
  type UseGetManyOptions,
  type UseGetOneOptions,
  type UseRecordContextParams,
} from 'ra-core';
import type { AnyRouter } from '@trpc/server';
import type { RecordOf, ResourceName } from './typed.ts';

/** ra-core's hooks take records with an `id`; a resource whose record has none gets `never`. */
type RaRecordOf<R> = R extends RaRecord ? R : never;

/**
 * ra-core's record hooks, typed with one resource's record from the router: what `useRecordContext`,
 * `useListContext`, `useGetList`, `useGetOne` and `useGetMany` answer is `RecordOf<TRouter, Name>`, and the data hooks
 * ask that resource. The hooks are ra-core's own, called as they are.
 */
export type TypedRecordHooks<Name extends string, R extends RaRecord> = {
  readonly name: Name;
  readonly useRecordContext: (
    props?: UseRecordContextParams<R>
  ) => R | undefined;
  readonly useListContext: () => ReturnType<typeof useListContext<R>>;
  readonly useGetList: (
    params?: Partial<GetListParams>,
    options?: UseGetListOptions<R>
  ) => ReturnType<typeof useGetList<R>>;
  readonly useGetOne: (
    params: Partial<GetOneParams<R>>,
    options?: UseGetOneOptions<R>
  ) => ReturnType<typeof useGetOne<R>>;
  readonly useGetMany: (
    params: Partial<GetManyParams<R>>,
    options?: UseGetManyOptions<R>
  ) => ReturnType<typeof useGetMany<R>>;
};

/**
 * ra-core's record hooks per resource, typed from the router's outputs:
 *
 * ```ts
 * export const hooksOf = createTypedHooks<AppRouter>();
 * const posts = hooksOf('posts');
 * const post = posts.useRecordContext(); // RecordOf<AppRouter, 'posts'> | undefined
 * const { data } = posts.useGetList({ pagination: { page: 1, perPage: 5 } });
 * ```
 *
 * `Path` is the sub-router the resources are under, as for `createTypedResources`.
 */
export const createTypedHooks =
  <TRouter extends AnyRouter, Path extends string = ''>() =>
  <const Name extends ResourceName<TRouter, Path>>(
    name: Name
  ): TypedRecordHooks<Name, RaRecordOf<RecordOf<TRouter, Name, Path>>> => ({
    name,
    useRecordContext: (props) => useRecordContext(props),
    useListContext: () => useListContext(),
    useGetList: (params, options) => useGetList(name, params, options),
    useGetOne: (params, options) => useGetOne(name, params, options),
    useGetMany: (params, options) => useGetMany(name, params, options),
  });
