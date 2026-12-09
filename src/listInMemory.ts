import { orderBy } from 'es-toolkit';
import { z } from 'zod';

/** Any object with an `id`, as react-admin's `RaRecord`; typed here so a server can use this without ra-core. */
type ListedRecord = { readonly id: string | number };

/** The part of react-admin's `GetListParams` a list reads; each part is optional, as there. */
type ListQuery = {
  pagination?: { page: number; perPage: number } | undefined;
  sort?: { field: string; order: 'ASC' | 'DESC' } | undefined;
  filter?: unknown;
};

// react-admin types `filter` as `any`.
const listFilter = z.record(z.string(), z.unknown());

const directions = { ASC: 'asc', DESC: 'desc' } as const;

// As ra-data-fakerest (lodash's `get`): `author.name` reads a nested field, unless the record has a field of that name.
const valueOf = (record: ListedRecord, key: string): unknown =>
  key in record
    ? Reflect.get(record, key)
    : key
        .split('.')
        .reduce<unknown>(
          (value, part) =>
            typeof value === 'object' && value !== null
              ? Reflect.get(value, part)
              : undefined,
          record
        );

const compare = (a: unknown, b: unknown): number | undefined =>
  (typeof a === 'number' && typeof b === 'number') ||
  (typeof a === 'string' && typeof b === 'string')
    ? a > b
      ? 1
      : a < b
        ? -1
        : 0
    : undefined;

// ra-data-fakerest's suffixes: `views_gte: 30` keeps the records whose `views` is 30 or more.
const OPERATORS = {
  gte: (order: number) => order >= 0,
  gt: (order: number) => order > 0,
  lte: (order: number) => order <= 0,
  lt: (order: number) => order < 0,
} as const;

const OPERATOR_SUFFIX = /^(.+)_([a-z]+)$/;

const Operator = z.literal(['gte', 'gt', 'lte', 'lt', 'neq']);

/** `views_gte` -> `views` and `gte`; `undefined` for a key that names a field of the record or has no operator. */
const comparisonOf = (record: ListedRecord, key: string) => {
  const [, field, suffix] = OPERATOR_SUFFIX.exec(key) ?? [];
  const operator = Operator.safeParse(suffix).data;
  return key in record || field === undefined || operator === undefined
    ? undefined
    : { field, operator };
};

const containsText = (record: ListedRecord, text: string): boolean =>
  Object.keys(record).some((key) => {
    const value = valueOf(record, key);
    return (
      typeof value === 'string' &&
      value.toLowerCase().includes(text.toLowerCase())
    );
  });

const matchesComparison = (
  actual: unknown,
  operator: z.infer<typeof Operator>,
  wanted: unknown
): boolean => {
  const order = compare(actual, wanted);
  return operator === 'neq'
    ? actual !== wanted
    : order !== undefined && OPERATORS[operator](order);
};

const matchesKey = (
  record: ListedRecord,
  key: string,
  wanted: unknown
): boolean => {
  const comparison = comparisonOf(record, key);
  return comparison !== undefined
    ? matchesComparison(
        valueOf(record, comparison.field),
        comparison.operator,
        wanted
      )
    : Array.isArray(wanted)
      ? wanted.includes(valueOf(record, key))
      : valueOf(record, key) === wanted;
};

// `q` is react-admin's full-text search; a key ending in `_gte` `_gt` `_lte` `_lt` `_neq` compares its field; any other
// key must equal the field, or be one of an array's values. An empty value (an input the user cleared) filters nothing.
const matches = (
  record: ListedRecord,
  [key, wanted]: [string, unknown]
): boolean =>
  wanted === undefined || wanted === ''
    ? true
    : key === 'q'
      ? typeof wanted !== 'string' || containsText(record, wanted)
      : matchesKey(record, key, wanted);

/**
 * Answers `getList` from the whole collection: filters (in ra-data-fakerest's dialect), sorts and pages in memory, as
 * react-admin's own `ra-data-fakerest` does. Fine for the hundreds of rows an internal list holds; past that, page in
 * the data source instead. Runs in the browser (over a procedure that returns everything) or on the server.
 */
export const listInMemory = <R extends ListedRecord>(
  records: ReadonlyArray<R>,
  { pagination, sort, filter }: ListQuery
): { data: Array<R>; total: number } => {
  const filterEntries = Object.entries(listFilter.parse(filter ?? {}));
  const matching = records.filter((record) =>
    filterEntries.every((entry) => matches(record, entry))
  );
  const sorted =
    sort === undefined
      ? matching
      : orderBy(
          matching,
          [(record) => valueOf(record, sort.field)],
          [directions[sort.order]]
        );
  return {
    data:
      pagination === undefined
        ? sorted
        : sorted.slice(
            (pagination.page - 1) * pagination.perPage,
            pagination.page * pagination.perPage
          ),
    total: matching.length,
  };
};
