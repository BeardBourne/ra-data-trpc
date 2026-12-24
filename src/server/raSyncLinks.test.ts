import { initTRPC } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { raResource } from './raResource.ts';
import { raSyncLinks } from './raSyncLinks.ts';

const setup = (current: Array<string>) => {
  const rows = new Set(current);
  const calls: Array<string> = [];
  const link = vi.fn((ids: Array<string>) => {
    calls.push('link');
    ids.forEach((id) => rows.add(id));
  });
  const unlink = vi.fn((ids: Array<string>) => {
    calls.push('unlink');
    ids.forEach((id) => rows.delete(id));
  });
  return { rows, calls, link, unlink };
};

describe('raSyncLinks', () => {
  it('unlinks what is no longer wanted, then links what is new, and answers both', async () => {
    const { rows, calls, link, unlink } = setup(['ann', 'bob']);
    const changes = await raSyncLinks({
      current: ['ann', 'bob'],
      desired: ['bob', 'cid', 'dan'],
      link,
      unlink,
    });

    expect(changes).toEqual({ linked: ['cid', 'dan'], unlinked: ['ann'] });
    expect(unlink).toHaveBeenCalledExactlyOnceWith(['ann']);
    expect(link).toHaveBeenCalledExactlyOnceWith(['cid', 'dan']);
    expect(calls).toEqual(['unlink', 'link']);
    expect(rows).toEqual(new Set(['bob', 'cid', 'dan']));
  });

  it('calls neither when the links are already as wanted, whatever their order', async () => {
    const { link, unlink } = setup(['ann', 'bob']);
    const changes = await raSyncLinks({
      current: ['ann', 'bob'],
      desired: ['bob', 'ann', 'bob'],
      link,
      unlink,
    });

    expect(changes).toEqual({ linked: [], unlinked: [] });
    expect(link).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
  });

  it('links each new id once, even when it is sent twice', async () => {
    const { link, unlink } = setup([]);
    await raSyncLinks({ current: [], desired: ['ann', 'ann'], link, unlink });

    expect(link).toHaveBeenCalledExactlyOnceWith(['ann']);
    expect(unlink).not.toHaveBeenCalled();
  });

  it('waits for the source, and rejects with its failure without linking', async () => {
    const failure = new Error('unlink failed');
    const link = vi.fn();
    await expect(
      raSyncLinks({
        current: [1, 2],
        desired: [3],
        link,
        unlink: () => Promise.reject(failure),
      })
    ).rejects.toBe(failure);
    expect(link).not.toHaveBeenCalled();
  });
});

const Project = z.object({
  id: z.number(),
  name: z.string(),
  customerIds: z.array(z.string()),
});

type Project = z.infer<typeof Project>;

// Projects and their customers, joined by rows of their own; the record shows its links as ids.
const sourceOf = () => {
  const projects = new Map([[1, 'Harbor']]);
  const links = [{ projectId: 1, customerId: 'ann' }];
  const customerIdsOf = (projectId: number) =>
    links
      .filter((link) => link.projectId === projectId)
      .map((link) => link.customerId);
  return {
    links,
    projects: (): Array<Project> =>
      [...projects].map(([id, name]) => ({
        id,
        name,
        customerIds: customerIdsOf(id),
      })),
    rename: (id: number, name: string) => projects.set(id, name),
    customerIdsOf,
    link: vi.fn((projectId: number, customerIds: Array<string>) =>
      links.push(
        ...customerIds.map((customerId) => ({ projectId, customerId }))
      )
    ),
    unlink: vi.fn((projectId: number, customerIds: Array<string>) =>
      links
        .filter(
          (link) =>
            link.projectId === projectId &&
            customerIds.includes(link.customerId)
        )
        .forEach((link) => links.splice(links.indexOf(link), 1))
    ),
  };
};

const t = initTRPC.context<{ source: ReturnType<typeof sourceOf> }>().create();

const projects = raResource(t.procedure, {
  record: Project,
  id: z.number(),
  all: ({ ctx }) => ctx.source.projects(),
});

const router = t.router({
  projects: t.router(
    projects.update(
      Project.omit({ id: true }),
      ({ ctx: { source }, id, data: { customerIds, name } }) => {
        source.rename(id, name);
        return raSyncLinks({
          current: source.customerIdsOf(id),
          desired: customerIds,
          link: (ids) => source.link(id, ids),
          unlink: (ids) => source.unlink(id, ids),
        });
      }
    )
  ),
});

describe('raSyncLinks in an update of raResource', () => {
  const previousData = { id: 1, name: 'Harbor', customerIds: ['ann'] };

  it('saves the links with the record, in its one update', async () => {
    const source = sourceOf();
    const caller = t.createCallerFactory(router)({ source });

    await expect(
      caller.projects.update({
        id: 1,
        data: { ...previousData, customerIds: ['bob'] },
        previousData,
      })
    ).resolves.toEqual({ id: 1, name: 'Harbor', customerIds: ['bob'] });
    expect(source.links).toEqual([{ projectId: 1, customerId: 'bob' }]);
  });

  it('skips the update when neither the record nor its links change', async () => {
    const source = sourceOf();
    const caller = t.createCallerFactory(router)({ source });

    await caller.projects.update({ id: 1, data: previousData, previousData });
    expect(source.link).not.toHaveBeenCalled();
    expect(source.unlink).not.toHaveBeenCalled();
  });
});
