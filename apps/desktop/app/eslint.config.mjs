import globals from 'globals';

// `no-undef` is the class of bug that has shipped runtime-only crashes ("live
// is not defined", UserCog); vite build and node --check pass on all of them,
// this does not. Electron's .cjs main lives here; the renderer moved to
// TypeScript and is guarded by `tsc --noEmit` (typecheck), which sees JSX tags
// too — the `<Avatar>` hole eslint no-undef could not catch.
export default [
  {
    files: ['electron/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: { 'no-undef': 'error' },
  },
];
