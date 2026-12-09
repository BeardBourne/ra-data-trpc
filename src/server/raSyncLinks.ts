import { difference, uniq } from 'es-toolkit';

type MaybePromise<T> = T | Promise<T>;

export type RaLinkChanges<Id> = {
  /** Newly linked, in `desired`'s order. */
  linked: Array<Id>;
  /** No longer linked, in `current`'s order. */
  unlinked: Array<Id>;
};

/**
 * Makes a record's links (rows of a join table, or ids in a list) be exactly `desired`, in the record's own `update`:
 * the form sends the linked ids as one of the record's fields, so a link change is part of the save, and an undoable
 * save undoes it too.
 *
 * `unlink` gets the ids no longer wanted, then `link` the new ones; neither is called with nothing to do. Run it in the
 * same transaction as the record's other changes when they must be all-or-nothing: a failure rejects, after whatever
 * the source already wrote. Answers what changed, e.g. to record who linked what.
 *
 * ```ts
 * ...projects.update(ProjectFields, ({ ctx, id, data: { customerIds, ...fields } }) =>
 *   ctx.db.transaction(async (tx) => {
 *     await tx.projects.update(id, fields);
 *     await raSyncLinks({
 *       current: await tx.projectCustomers.customerIdsOf(id),
 *       desired: customerIds,
 *       link: (ids) => tx.projectCustomers.insert(ids.map((customerId) => ({ projectId: id, customerId }))),
 *       unlink: (ids) => tx.projectCustomers.remove(id, ids),
 *     });
 *   })
 * )
 * ```
 */
export const raSyncLinks = <Id extends string | number>({
  current,
  desired,
  link,
  unlink,
}: {
  current: ReadonlyArray<Id>;
  desired: ReadonlyArray<Id>;
  link: (ids: Array<Id>) => MaybePromise<unknown>;
  unlink: (ids: Array<Id>) => MaybePromise<unknown>;
}): Promise<RaLinkChanges<Id>> => {
  const linked = difference(uniq(desired), current);
  const unlinked = difference(uniq(current), desired);
  return Promise.resolve(unlinked.length === 0 ? undefined : unlink(unlinked))
    .then(() => (linked.length === 0 ? undefined : link(linked)))
    .then(() => ({ linked, unlinked }));
};
