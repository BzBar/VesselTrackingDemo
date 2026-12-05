import js from '@eslint/js';
import i18next from 'eslint-plugin-i18next';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/', 'node_modules/', '.venv/'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    // `_`-prefixed names mark values left out on purpose (e.g. `({ id: _id, ...rest })`).
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
    },
  },
  {
    // FR-11: UI text goes through i18next (apps/web/src/i18n). JSX text and the attributes a user
    // reads or hears are checked; class names, ids, test ids and other attributes are not.
    files: ['apps/web/src/**/*.tsx'],
    ignores: ['**/*.test.tsx', 'apps/web/src/test/**', 'apps/web/src/bench/**'],
    plugins: { i18next },
    rules: {
      'i18next/no-literal-string': [
        'error',
        {
          mode: 'jsx-only',
          'jsx-attributes': {
            include: ['aria-label', 'aria-description', 'title', 'placeholder', 'alt', 'label'],
          },
          words: {
            exclude: [
              '[0-9!-/:-@[-`{-~]+', // plugin default: digits and ASCII punctuation
              '[A-Z_-]+', // plugin default: constants such as MMSI, ICAO24
              '[a-z0-9_.:-]+', // lowercase codes and option values ('vessel', '2-digit', '10m')
              '[\\s0-9°,.:/|·–—+<>()-]*', // numbers and symbols only ('8–14', '°, ')
            ],
          },
        },
      ],
    },
  },
  {
    // A failed `!` in a test fails the test, which is the point.
    files: ['**/*.test.ts', '**/*.test.tsx'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
);
