import js from '@eslint/js';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

export default [
  {
    ignores: ['node_modules/**', 'web/vendor/**', '*.bat', '_pack/**', '_gh-pages-deploy/**'],
  },
  js.configs.recommended,
  {
    files: ['web/js/**/*.js', 'tools/**/*.mjs', 'tools/**/*.js', 'server/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      eqeqeq: ['error', 'smart'],
      'no-compare-neg-zero': 'error',
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-unreachable': 'error',
      'no-self-compare': 'off', // x === x 判 NaN
      'no-async-promise-executor': 'off',
      'no-const-assign': 'error',
      'no-dupe-class-members': 'error',
      'no-dupe-keys': 'error',
      'no-console': 'off',
      'no-debugger': 'warn',
    },
  },
  {
    files: ['tools/**/*.cjs', 'packager/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.node },
    },
    rules: {
      // 打包脚本里不少尽力而为的空 catch
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['web/sw.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.serviceworker, ...globals.browser },
    },
  },
  prettier,
];
