// Lint configuration: catches real bugs (unused code, unsafe patterns) without fighting the existing style.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', 'data/', 'release/', 'public/vendor/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',            // DB rows are typed loosely on purpose
      '@typescript-eslint/no-namespace': 'off',               // Express request augmentation
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'eqeqeq': ['error', 'smart'],
      'no-eval': 'error',
      'no-implied-eval': 'error',
    },
  },
  { files: ['src/**/*.ts', 'test/**/*.ts', 'scripts/**/*.mjs', 'launcher/**/*.mjs'], languageOptions: { globals: globals.node } },
  { files: ['public/**/*.js'], languageOptions: { globals: globals.browser, sourceType: 'module' },
    rules: { 'no-restricted-properties': ['error', { property: 'innerHTML', message: 'Use textContent / h() to avoid XSS.' }] } },
);
