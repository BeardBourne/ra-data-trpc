import type { SortPayload } from 'ra-core';
import { z } from 'zod';
import { raFilter } from './schemas.ts';

/**
 * What a resource's lists accept, to check `filter` and `sort` before they are sent: values read from the URL (an old
 * link, a hand-edited one) may no longer be what the server takes.
 */
export type TrpcListParams = {
  /**
   * The filter. An object schema is checked key by key: a key it doesn't know (unless it is loose) or whose value fails
   * its schema is dropped, and the others are sent as the schema outputs them. Any other schema is checked whole, and
   * a filter that fails it is sent as `{}`.
   */
  filter?: z.ZodType<Record<string, unknown>>;
  /**
   * The sort, as `{ field, order }`. One that fails is sent as the provider's default (`{ field: 'id', order: 'ASC' }`);
   * end the schema with `.catch(…)` to choose another.
   */
  sort?: z.ZodType<SortPayload>;
};

const validFilterKeys = (
  schema: z.ZodObject<Record<string, z.ZodType>>,
  filter: Record<string, unknown>
) =>
  Object.fromEntries(
    Object.entries(filter).flatMap(([key, value]) => {
      const valueSchema = schema.shape[key] ?? schema.def.catchall;
      const parsed =
        valueSchema === undefined ? undefined : z.safeParse(valueSchema, value);
      return parsed?.success === true ? [[key, parsed.data]] : [];
    })
  );

const validFilter = (
  schema: z.ZodType<Record<string, unknown>>,
  filter: Record<string, unknown>
) =>
  schema instanceof z.ZodObject
    ? validFilterKeys(schema, filter)
    : (schema.safeParse(filter).data ?? {});

/**
 * ra-core's `sort` and `filter`, with what `params` reject dropped (a sort it rejects is left out, for the provider's
 * default). Without `params`, both as they are.
 *
 * @package
 */
export const checkedListParams = <F>(
  params: TrpcListParams | undefined,
  sort: SortPayload | undefined,
  filter: F
): { sort: SortPayload | undefined; filter: F | Record<string, unknown> } => ({
  sort:
    params?.sort === undefined || sort === undefined
      ? sort
      : params.sort.safeParse(sort).data,
  filter:
    params?.filter === undefined
      ? filter
      : validFilter(params.filter, raFilter.safeParse(filter).data ?? {}),
});
