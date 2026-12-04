/**
 * eslint.config.mjs — ESLint flat config
 *
 * 重点约束易出错的语法与数值陷阱，代码风格交由 Prettier（.prettierrc.json）。
 * 仅在本地开发检查时使用，不影响零安装运行。
 */
import js from '@eslint/js';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

export default [
  {
    ignores: [
      'node_modules/**',
      'web/vendor/**',
      '*.bat',
      '_pack/**',
      '_gh-pages-deploy/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['web/js/**/*.js', 'tools/**/*.mjs', 'tools/**/*.js', 'server/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      // == 误用：除与 null 比较外一律要求 ===
      eqeqeq: ['error', 'smart'],
      // NaN 比较与负零等数值陷阱
      'no-compare-neg-zero': 'error',
      // 未使用变量：报 warning（参数不查，_ 前缀豁免）
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      // 恒定条件 / 不可达 / 自比较（x === x 常用于 NaN 检测，豁免）
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-unreachable': 'error',
      'no-self-compare': 'off',
      // 项目中存在合理的异步 Promise 构造器用法（事件桥接）
      'no-async-promise-executor': 'off',
      // 误改常量与可疑覆盖
      'no-const-assign': 'error',
      'no-dupe-class-members': 'error',
      'no-dupe-keys': 'error',
      // debugger/console 在本地工具型项目中是合理手段，不报错
      'no-console': 'off',
      'no-debugger': 'warn',
    },
  },
  // CommonJS 工具脚本（打包与部署辅助）：
  // script 模式 + node 全局集，__dirname/process/console/Buffer 合法
  {
    files: ['tools/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // 下载/安装脚本用空 catch 表达"尽力而为，失败继续"，属合理模式
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  // packager/ 打包辅助（sea-launcher 等 CommonJS 脚本）：同 tools/*.cjs 口径
  {
    files: ['packager/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  // Service Worker 运行在 worker 作用域
  {
    files: ['web/sw.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...globals.serviceworker,
        ...globals.browser,
      },
    },
  },
  // 关闭与 Prettier 冲突的规则（必须放最后）
  prettier,
];
