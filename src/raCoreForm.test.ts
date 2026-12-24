// @vitest-environment jsdom
import { createTRPCUntypedClient, httpLink } from '@trpc/client';
import { initTRPC, TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  type AuthProvider,
  CoreAdminContext,
  EditBase,
  Form,
  useInput,
  useNotificationContext,
  ValidationError,
} from 'ra-core';
import { createElement as h } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z, ZodError } from 'zod';
import {
  createTrpcDataProvider,
  type TrpcDataProviderOptions,
} from './createTrpcDataProvider.ts';
import { raGetInput, raRecord, raUpdateInput } from './schemas.ts';

/*
 * react-admin itself, not app code, shows what the server said: the field
 * error under its input after a failed save, and one notification.
 */

const makeProvider = (options?: TrpcDataProviderOptions) => {
  const t = initTRPC.create({
    isDev: false,
    errorFormatter: ({ shape, error }) => ({
      ...shape,
      data: {
        ...shape.data,
        zodError:
          error.cause instanceof ZodError ? z.treeifyError(error.cause) : null,
      },
    }),
  });
  const appRouter = t.router({
    posts: t.router({
      get: t.procedure
        .input(raGetInput)
        .output(raRecord)
        .query(({ input }) =>
          input.id === 1
            ? { id: 1, title: 'Hello' }
            : Promise.reject(new TRPCError({ code: 'FORBIDDEN' }))
        ),
      update: t.procedure
        .input(
          raUpdateInput.extend({
            data: z.object({ title: z.string().min(3, 'Title is too short') }),
          })
        )
        .output(raRecord)
        .mutation(({ input }) =>
          input.data.title === 'Taken'
            ? Promise.reject(
                new TRPCError({ code: 'CONFLICT', message: 'Already taken' })
              )
            : { id: input.id, ...input.data }
        ),
    }),
  });
  const client = createTRPCUntypedClient<typeof appRouter>({
    links: [
      httpLink({
        url: 'http://localhost/trpc',
        fetch: (input, init) =>
          fetchRequestHandler({
            endpoint: '/trpc',
            req: new Request(input, init),
            router: appRouter,
            createContext: () => ({}),
          }),
      }),
    ],
  });
  return createTrpcDataProvider(client, options);
};

/** A bare input: what any UI kit's TextInput does with `useInput`. */
const TitleInput = () => {
  const { field, fieldState } = useInput({ source: 'title' });
  return h(
    'div',
    null,
    h('input', { ...field, 'aria-label': 'title' }),
    fieldState.error?.message === undefined
      ? null
      : h(
          'p',
          { role: 'alert' },
          h(ValidationError, { error: fieldState.error.message })
        )
  );
};

const Notifications = () =>
  h(
    'ul',
    { 'aria-label': 'notifications' },
    useNotificationContext().notifications.map(({ message }, index) =>
      h(
        'li',
        { key: index },
        typeof message === 'string' ? message : '(element)'
      )
    )
  );

const renderEdit = (
  options?: TrpcDataProviderOptions,
  authProvider?: AuthProvider,
  id = 1
) =>
  render(
    h(
      CoreAdminContext,
      { dataProvider: makeProvider(options), authProvider },
      h(
        EditBase,
        { resource: 'posts', id, mutationMode: 'pessimistic' },
        h(Form, null, h(TitleInput), h('button', { type: 'submit' }, 'Save'))
      ),
      h(Notifications)
    )
  );

const save = async (title: string) => {
  const input = await screen.findByDisplayValue('Hello');
  fireEvent.change(input, { target: { value: title } });
  await act(async () => {
    fireEvent.click(screen.getByText('Save'));
  });
};

const notifications = () =>
  Array.from(
    screen.getByLabelText('notifications').querySelectorAll('li'),
    (item) => item.textContent
  );

afterEach(cleanup);

describe('a failed save in a react-admin form', () => {
  it("shows the server's validation error under the input", async () => {
    renderEdit();
    await save('x');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Title is too short');
    await waitFor(() =>
      expect(notifications()).toEqual(['ra.message.invalid_form'])
    );
  });

  it('shows a field error mapError made from a domain error', async () => {
    renderEdit({
      mapError: ({ code }, { procedure }) =>
        code === 'CONFLICT' && procedure === 'update'
          ? { fieldErrors: { title: 'Title is taken' } }
          : undefined,
    });
    await save('Taken');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Title is taken');
  });

  it('notifies other errors without marking the form', async () => {
    renderEdit();
    await save('Taken');
    await waitFor(() => expect(notifications()).toEqual(['Already taken']));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the authProvider', () => {
  it('gets the status in checkError', async () => {
    const checkError = vi.fn<AuthProvider['checkError']>(() =>
      Promise.resolve()
    );
    renderEdit(
      undefined,
      {
        login: () => Promise.resolve(),
        logout: () => Promise.resolve(),
        checkAuth: () => Promise.resolve(),
        checkError,
      },
      2
    );
    await waitFor(() =>
      expect(checkError).toHaveBeenCalledWith(
        expect.objectContaining({ status: 403 })
      )
    );
  });
});
