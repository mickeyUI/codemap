import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['out/**', 'media/**', 'node_modules/**', 'parser-wasm/**', '*.vsix', 'coverage/**', '.vscode-test/**', '.apt/**', '.libs/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } }
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts', 'webview/**/*.ts', 'webview/**/*.tsx'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly', Buffer: 'readonly' }
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }]
    }
  }
);
