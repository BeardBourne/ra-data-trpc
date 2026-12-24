import { initTRPC, TRPCError } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { raCompositeId, raOptional } from '../fields.ts';
import { raRefusing, raResource } from './raResource.ts';

const Note = z.object({
  id: z.number(),
  title: z.string(),
  memo: z.string().optional(),
});

type Note = z.infer<typeof Note>;

const NoteFields = Note.pick({ title: true }).extend({
  memo: raOptional(z.string()),
});

const Like = z.object({ noteId: z.number(), email: z.email() });

const likeId = raCompositeId(
  z.object({ noteId: z.coerce.number(), email: z.email() })
);

const LikeRecord = Like.extend({ id: likeId.id });

/** A source that, like most, reads whole collections and answers nothing to a change. */
const sourceOf = (notes: Array<Note>, likes: Array<z.infer<typeof Like>>) => ({
  notes: () => notes,
  insert: vi.fn((note: Omit<Note, 'id'>) =>
    notes.push({ id: notes.length + 1, ...note })
  ),
  edit: vi.fn((id: number, change: Omit<Note, 'id'>) => {
    notes.splice(
      notes.findIndex((note) => note.id === id),
      1,
      { id, ...change }
    );
  }),
  remove: vi.fn((id: number) => {
    notes.splice(
      notes.findIndex((note) => note.id === id),
      1
    );
  }),
  likesOf: (noteId: number) => likes.filter((like) => like.noteId === noteId),
  like: (like: z.infer<typeof Like>) =>
    likes.some((liked) => likeId.of(liked) === likeId.of(like))
      ? Promise.reject(new TRPCError({ code: 'CONFLICT' }))
      : likes.push(like),
});

type Source = ReturnType<typeof sourceOf>;

const t = initTRPC.context<{ source: Source }>().create();

const notes = raResource(t.procedure, {
  record: Note,
  id: z.number(),
  all: ({ ctx }) => ctx.source.notes(),
});

const readOne = vi.fn((id: number) => ({ id, title: `Note ${String(id)}` }));

const oneByOne = raResource(t.procedure, {
  record: Note,
  id: z.number(),
  all: () => [],
  one: ({ id }) => readOne(id),
});

const likes = raResource(t.procedure, {
  record: LikeRecord,
  id: likeId.id,
  filter: z.looseObject({ noteId: z.number() }),
  all: ({ ctx, filter }) =>
    ctx.source
      .likesOf(filter.noteId)
      .map((like) => ({ id: likeId.of(like), ...like })),
  filterOf: (id) => ({ noteId: likeId.partsOf(id).noteId }),
  refusals: { CONFLICT: { key: 'likes.already', field: 'email' } },
});

const router = t.router({
  notes: t.router({
    ...notes.list(),
    ...notes.get(),
    ...notes.create(NoteFields, ({ ctx, data }) => ctx.source.insert(data)),
    ...notes.update(NoteFields, ({ ctx, id, data }) =>
      ctx.source.edit(id, data)
    ),
    ...notes.delete(({ ctx, id }) => ctx.source.remove(id)),
  }),
  oneByOne: t.router(oneByOne.get()),
  likes: t.router({
    ...likes.list(),
    ...likes.get(),
    ...likes.create(Like, ({ ctx, data }) =>
      Promise.resolve(ctx.source.like(data)).then(() => likeId.of(data))
    ),
  }),
});

const callerOf = () => {
  const source = sourceOf(
    [
      { id: 1, title: 'Harbor', memo: 'tide' },
      { id: 2, title: 'Valley' },
    ],
    [{ noteId: 1, email: 'ann@example.com' }]
  );
  return { source, caller: t.createCallerFactory(router)({ source }) };
};

const page = {
  pagination: { page: 1, perPage: 10 },
  sort: { field: 'id', order: 'ASC' },
} as const;

describe('raResource', () => {
  it('lists and gets from the whole collection', async () => {
    const { caller } = callerOf();

    await expect(
      caller.notes.list({ ...page, filter: { q: 'val' } })
    ).resolves.toEqual({ data: [{ id: 2, title: 'Valley' }], total: 1 });
    await expect(caller.notes.getMany({ ids: [2] })).resolves.toEqual([
      { id: 2, title: 'Valley' },
    ]);
    await expect(caller.notes.get({ id: 9 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('reads a reference list by its target, and one of it by the target its id names', async () => {
    const { caller } = callerOf();
    const id = 'like-of-ann';

    await expect(
      caller.likes.list({ ...page, filter: { noteId: 1 } })
    ).resolves.toMatchObject({ total: 1 });
    await expect(
      caller.likes.get({ id: '1:ann@example.com' })
    ).resolves.toEqual({
      id: '1:ann@example.com',
      noteId: 1,
      email: 'ann@example.com',
    });
    await expect(caller.likes.get({ id })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('reads back a created record by the id its call answers', async () => {
    const { caller } = callerOf();

    await expect(
      caller.likes.create({ data: { noteId: 2, email: 'bob@example.com' } })
    ).resolves.toEqual({
      id: '2:bob@example.com',
      noteId: 2,
      email: 'bob@example.com',
    });
  });

  it('maps a refusal of the source to its key, under its field', async () => {
    const { caller } = callerOf();

    await expect(
      caller.likes.create({ data: { noteId: 1, email: 'ann@example.com' } })
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'likes.already',
      field: 'email',
    });
  });

  it('updates and reads back; a cleared optional value is absent', async () => {
    const { caller, source } = callerOf();
    const previousData = { id: 1, title: 'Harbor', memo: 'tide' };

    await expect(
      caller.notes.update({
        id: 1,
        data: { ...previousData, memo: ' ' },
        previousData,
      })
    ).resolves.toEqual({ id: 1, title: 'Harbor' });
    expect(source.edit.mock.calls).toEqual([[1, { title: 'Harbor' }]]);
  });

  it('skips an update that changes nothing', async () => {
    const { caller, source } = callerOf();
    const previousData = { id: 2, title: 'Valley' };

    await expect(
      caller.notes.update({ id: 2, data: previousData, previousData })
    ).resolves.toEqual(previousData);
    expect(source.edit).not.toHaveBeenCalled();
  });

  it('answers the deleted record, read before the delete', async () => {
    const { caller, source } = callerOf();

    await expect(caller.notes.delete({ id: 2 })).resolves.toEqual({
      id: 2,
      title: 'Valley',
    });
    expect(source.notes()).toHaveLength(1);
  });
});

describe('raResource with `one`', () => {
  it('gets one by its own read, not from `all`', async () => {
    const { caller } = callerOf();

    await expect(caller.oneByOne.get({ id: 7 })).resolves.toEqual({
      id: 7,
      title: 'Note 7',
    });
    expect(readOne.mock.calls).toEqual([[7]]);
  });
});

describe('raRefusing', () => {
  it("maps a tRPC client's error by `data.code`, and passes on any other", async () => {
    const refusing = raRefusing({ NOT_FOUND: { key: 'gone' } });

    await expect(
      refusing(
        Promise.reject(
          Object.assign(new Error('x'), { data: { code: 'NOT_FOUND' } })
        )
      )
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'gone' });
    const other = new Error('boom');
    await expect(refusing(Promise.reject(other))).rejects.toBe(other);
  });
});

describe('raCompositeId', () => {
  it('joins and splits the parts, keeping the separator in the last one', () => {
    const id = raCompositeId(z.object({ a: z.string(), b: z.string() }));

    expect(id.of({ a: 'x', b: 'y:z' })).toBe('x:y:z');
    expect(id.partsOf('x:y:z')).toEqual({ a: 'x', b: 'y:z' });
    expect(id.id.safeParse('x').success).toBe(false);
  });
});
