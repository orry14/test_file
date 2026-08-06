import globals from 'globals';
import react from 'eslint-plugin-react';

// Two rules, on purpose. `no-undef` is the class of bug that has shipped
// runtime-only crashes ("live is not defined", UserCog); vite build and
// node --check pass on all of them, this does not.
//
// `react/jsx-no-undef` is here because no-undef DOES NOT SEE JSX TAGS. Proven
// with a probe: an undefined variable is reported and an undefined component
// beside it is not. That hole shipped `<Avatar>` in Chat.jsx with no import —
// every chat screen showing a person crashed while check:undef stayed green.
// UserCog was only ever caught because a nav icon is also referenced in an
// object, not because the tag itself was checked.
export default [
  {
    files: ['src/**/*.{js,jsx}'],
    plugins: { react },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.es2021 },
    },
    rules: { 'no-undef': 'error', 'react/jsx-no-undef': 'error' },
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
