import { describe, expect, it } from 'vitest';
import { listInMemory } from './listInMemory.ts';

const records = [
  { id: 1, name: 'Island', status: 'viewable' },
  { id: 2, name: 'Valley', status: 'noViewerData' },
  { id: 3, name: 'islet', status: 'viewable' },
];

const idsOf = (filter: Record<string, unknown>) =>
  listInMemory(records, { filter }).data.map(({ id }) => id);

describe('listInMemory', () => {
  it('sorts, then pages, and counts every match', () => {
    expect(
      listInMemory(records, {
        sort: { field: 'name', order: 'DESC' },
        pagination: { page: 1, perPage: 2 },
      })
    ).toEqual({ data: [records[2], records[1]], total: 3 });
  });

  it('searches every text field with `q`, ignoring case', () => {
    expect(
      listInMemory(records, { filter: { q: 'ISL' } }).data.map(({ id }) => id)
    ).toEqual([1, 3]);
  });

  it('matches other keys exactly, or any value of an array', () => {
    expect(
      listInMemory(records, { filter: { status: 'viewable' } }).total
    ).toBe(2);
    expect(
      listInMemory(records, { filter: { id: [2, 3] } }).data.map(({ id }) => id)
    ).toEqual([2, 3]);
  });

  it('compares a field with the `_gte` `_gt` `_lte` `_lt` `_neq` suffixes', () => {
    expect(idsOf({ id_gte: 2 })).toEqual([2, 3]);
    expect(idsOf({ id_gt: 2 })).toEqual([3]);
    expect(idsOf({ id_lte: 2 })).toEqual([1, 2]);
    expect(idsOf({ id_lt: 2 })).toEqual([1]);
    expect(idsOf({ status_neq: 'viewable' })).toEqual([2]);
    expect(idsOf({ name_gte: 'V' })).toEqual([2, 3]);
  });

  it('matches a key that names a field even when it ends like an operator', () => {
    expect(
      listInMemory([{ id: 1, size_lt: 'x' }], { filter: { size_lt: 'x' } })
        .total
    ).toBe(1);
  });

  it('reads a nested field by its dotted path, to sort and to filter', () => {
    const nested = [
      { id: 1, viewerData: { builtAt: 20 } },
      { id: 2, viewerData: { builtAt: 30 } },
      { id: 3, 'viewerData.builtAt': 10 },
    ];
    expect(
      listInMemory(nested, {
        sort: { field: 'viewerData.builtAt', order: 'DESC' },
      }).data.map(({ id }) => id)
    ).toEqual([2, 1, 3]);
    expect(
      listInMemory(nested, { filter: { 'viewerData.builtAt_gte': 20 } }).total
    ).toBe(2);
  });

  it('ignores a cleared filter', () => {
    expect(
      listInMemory(records, { filter: { q: '', status: undefined } }).total
    ).toBe(3);
  });
});
