import globals from 'globals';

// One rule, on purpose: no-undef is the class of bug that has shipped three
// runtime-only crashes ("live is not defined", React #310's cousin, UserCog).
// vite build and node --check both pass on all of them; this does not.
export default [
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.es2021 },
    },
    rules: { 'no-undef': 'error' },
  },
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
