#!/usr/bin/env node
'use strict';

/**
 * 生成 Android 宿主使用的平台无关资源（提供方目录、思考强度、权限选项、网页账号目录、默认提示词、web_search 工具定义）。
 * 唯一数据源是 src/lib/catalog.js、src/lib/web-catalog.js、src/lib/web-search.js，避免 Kotlin 侧手抄一份目录。
 *
 * 用法：
 *   node scripts/gen-android-assets.js          # 写入 android/app/src/main/assets/generated/catalog.json
 *   node scripts/gen-android-assets.js --check  # 仅校验已提交文件是否与源码一致（CI / npm test 用）
 */

const fs = require('fs');
const path = require('path');
const {
  PROVIDER_CATALOG, LOCAL_ENGINES, LOCAL_DEFAULT_OPTIONS, THINKING_OPTIONS, PERMISSION_OPTIONS, SYSTEM_PROMPT,
  LEGACY_SYSTEM_PROMPTS,
} = require('../src/lib/catalog');
const { WEB_VENDORS } = require('../src/lib/web-catalog');
const { WEB_SEARCH_TOOL } = require('../src/lib/web-search');

const OUT = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'generated', 'catalog.json');

function build() {
  return {
    version: 1,
    providers: PROVIDER_CATALOG,
    localEngines: LOCAL_ENGINES,
    localDefaultOptions: LOCAL_DEFAULT_OPTIONS,
    thinkingOptions: THINKING_OPTIONS,
    permissionOptions: PERMISSION_OPTIONS,
    webVendors: WEB_VENDORS,
    defaultSystemPrompt: SYSTEM_PROMPT,
    legacySystemPrompts: LEGACY_SYSTEM_PROMPTS,
    webSearchTool: WEB_SEARCH_TOOL,
  };
}

function main() {
  const check = process.argv.includes('--check');
  const text = `${JSON.stringify(build(), null, 2)}\n`;
  if (check) {
    let current = '';
    try { current = fs.readFileSync(OUT, 'utf8'); } catch (_) { /* missing */ }
    if (current !== text) {
      console.error('android catalog.json 与 src/lib 目录不一致，请运行: node scripts/gen-android-assets.js');
      process.exit(1);
    }
    console.log('android catalog.json 与源码一致');
    return;
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text, 'utf8');
  console.log(`已生成 ${path.relative(path.join(__dirname, '..'), OUT)}`);
}

if (require.main === module) main();

module.exports = { build, OUT };