/** What tells one list's page from another's. */
type ListedPage = {
  pagination: { page: number; perPage: number };
  sort: unknown;
  filter: unknown;
};

const MAX_REMEMBERED_CURSORS = 1000;

const cursorKeyOf = (resource: string, input: ListedPage, page: number) =>
  JSON.stringify([
    resource,
    input.sort,
    input.filter,
    input.pagination.perPage,
    page,
  ]);

/**
 * The cursors lists that page by cursor answered, by list and page. State, as react-admin asks for pages by number:
 * page n's cursor is known only from page n - 1's answer. A page whose cursor isn't known (a reload, a link) is asked
 * without one, and the server finds it from `pagination`.
 *
 * @package
 */
export const cursorMemory = () => {
  const cursors = new Map<string, string>();
  return {
    of: (resource: string, input: ListedPage) =>
      cursors.get(cursorKeyOf(resource, input, input.pagination.page)),
    rememberNext: (
      resource: string,
      input: ListedPage,
      cursor: string | undefined
    ) => {
      const key = cursorKeyOf(resource, input, input.pagination.page + 1);
      if (cursor === undefined) {
        cursors.delete(key);
        return;
      }
      // Oldest first, as a Map keeps them.
      const oldest = cursors.keys().next().value;
      if (cursors.size >= MAX_REMEMBERED_CURSORS && oldest !== undefined) {
        cursors.delete(oldest);
      }
      cursors.set(key, cursor);
    },
  };
};

/** @package */
export type CursorMemory = ReturnType<typeof cursorMemory>;
