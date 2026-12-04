import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/', 'node_modules/', '.venv/'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    // TODO(T-301): legacy app code violates these; re-enable once the app is split.
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-useless-assignment': 'off',
    },
  },
);
