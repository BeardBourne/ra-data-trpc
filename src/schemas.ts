import { z } from 'zod';

/** react-admin identifiers are strings or numbers. */
export const raIdentifier = z.union([z.string(), z.number()]);

/** A react-admin record: an object with an `id`; every other key is passed through untouched. */
export const raRecord = z.looseObject({ id: raIdentifier });

export const raPagination = z.object({
  page: z.number().int().positive(),
  perPage: z.number().int().positive(),
});

export const raSort = z.object({
  field: z.string(),
  order: z.literal(['ASC', 'DESC']),
});

/** Filters are opaque to the provider: the server decides what `q`, `_gte`, ... mean. */
export const raFilter = z.record(z.string(), z.unknown());

/**
 * Input of `list` (also used for `getManyReference`, with the target merged into `filter`). `cursor` is sent only to a
 * list that pages by cursor (see `raCursorListOutput`), when the provider holds the one that list answered for the page
 * before; without it, the server finds the page from `pagination` alone.
 */
export const raListInput = z.object({
  pagination: raPagination,
  sort: raSort,
  filter: raFilter,
  cursor: z.string().optional(),
});

/** Output of `list`: build it from the schema of one record. */
export const raListOutput = <S extends z.ZodType>(record: S) =>
  z.object({ data: z.array(record), total: z.number().int().nonnegative() });

/** react-admin's partial pagination: whether there are pages after and before this one, for a list with no total. */
export const raPageInfo = z.object({
  hasNextPage: z.boolean(),
  hasPreviousPage: z.boolean(),
});

/**
 * Output of a `list` that pages by cursor, without counting every match: react-admin's `pageInfo` instead of `total`,
 * and the cursor of the next page, which the provider sends back as `cursor` for it.
 */
export const raCursorListOutput = <S extends z.ZodType>(record: S) =>
  z.object({
    data: z.array(record),
    pageInfo: raPageInfo,
    nextCursor: z.string().optional(),
  });

/** Output of `list` in either mode: a total, or a page's `pageInfo` and the next cursor. */
export const raAnyListOutput = <S extends z.ZodType>(record: S) =>
  z.union([raListOutput(record), raCursorListOutput(record)]);

export const raGetInput = z.object({ id: raIdentifier });

export const raGetManyInput = z.object({ ids: z.array(raIdentifier) });

export const raCreateInput = z.object({
  data: z.record(z.string(), z.unknown()),
});

export const raUpdateInput = z.object({
  id: raIdentifier,
  data: z.record(z.string(), z.unknown()),
  previousData: z.record(z.string(), z.unknown()).optional(),
});

export const raUpdateManyInput = z.object({
  ids: z.array(raIdentifier),
  data: z.record(z.string(), z.unknown()),
});

export const raDeleteInput = z.object({
  id: raIdentifier,
  previousData: z.record(z.string(), z.unknown()).optional(),
});

export const raDeleteManyInput = z.object({ ids: z.array(raIdentifier) });

/** Output of `updateMany` / `deleteMany`: the ids that were affected. */
export const raIdsOutput = z.array(raIdentifier);
