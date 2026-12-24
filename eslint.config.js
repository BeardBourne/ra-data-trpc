import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const noTrpcServer = {
  group: ['@trpc/server', '@trpc/server/*', '**/server', '**/server/**'],
  message:
    'Only ./server may import @trpc/server: the client entries must not need it.',
};

export default tseslint.config(
  { ignores: ['node_modules', 'coverage', 'dist'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  // Test fixtures declare routers and handlers that are read as types or by the test runner.
  {
    files: ['src/**/*.test.ts'],
    rules: { '@typescript-eslint/no-unused-vars': 'off' },
  },
  // The client entries (`.`, `./fields`, `./schemas`, `./listInMemory`, `./contract`) go into browser bundles that
  // have no `@trpc/server`, which is an optional peer: only `./server` may reach it.
  {
    files: ['src/**/*.ts'],
    ignores: [
      'src/server/**',
      'src/**/*.test.ts',
      'src/typed.ts',
      'src/typedHooks.ts',
    ],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [noTrpcServer] },
      ],
    },
  },
  // `./typed` and `./typedHooks` read the router's types only: erased from the bundle, they need `@trpc/server` only
  // where the app already has its router's types.
  {
    files: ['src/typed.ts', 'src/typedHooks.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [{ ...noTrpcServer, allowTypeImports: true }] },
      ],
    },
  }
);
