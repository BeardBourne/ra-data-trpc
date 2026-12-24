import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';

const node = (...args: ReadonlyArray<string>) =>
  promisify(execFile)(process.execPath, args, {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });

/**
 * What an entry point exports in Node on its own, as in a server without a bundler. The package finds itself by its
 * name, through `exports`. Inside `node_modules` Node never strips types; here it must be told not to.
 */
const exportsOf = (entry: string): Promise<unknown> =>
  node(
    '--no-experimental-strip-types',
    '--input-type=module',
    '--eval',
    `console.log(JSON.stringify(Object.keys(await import('${entry}'))))`
  ).then(({ stdout }) => JSON.parse(stdout));

describe('the published package', () => {
  beforeAll(
    () => node('node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json'),
    60_000
  );

  it.concurrent.each([
    ['ra-data-trpc', 'createTrpcDataProvider'],
    ['ra-data-trpc/contract', 'describeDataProviderContract'],
    ['ra-data-trpc/fields', 'raOptional'],
    ['ra-data-trpc/listInMemory', 'listInMemory'],
    ['ra-data-trpc/schemas', 'raListInput'],
    ['ra-data-trpc/server', 'raProcedures'],
    ['ra-data-trpc/typed', 'createTypedResources'],
    ['ra-data-trpc/typedHooks', 'createTypedHooks'],
  ])('loads in plain Node: %s', async (entry, name) => {
    expect(await exportsOf(entry)).toContain(name);
  });
});
