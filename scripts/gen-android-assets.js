#!/usr/bin/env node
'use strict';

/**
 * 生成 Android 宿主使用的平台无关资源（仅 API 提供方目录、思考强度、Android 默认提示词、web_search 工具定义）。
 * 唯一数据源是 src/lib/catalog.js、src/lib/web-search.js，避免 Kotlin 侧手抄一份目录；
 * Android 版只保留 API 来源，不包含本地模型、网页账号额度与访问权限档位。
 *
 * 用法：
 *   node scripts/gen-android-assets.js          # 写入 android/app/src/main/assets/generated/catalog.json
 *   node scripts/gen-android-assets.js --check  # 仅校验已提交文件是否与源码一致（CI / npm test 用）
 */

const fs = require('fs');
const path = require('path');
const {
  PROVIDER_CATALOG, THINKING_OPTIONS, SYSTEM_PROMPT, LEGACY_SYSTEM_PROMPTS,
} = require('../src/lib/catalog');
const { WEB_SEARCH_TOOL } = require('../src/lib/web-search');

const OUT = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'generated', 'catalog.json');

const ANDROID_PROVIDERS = PROVIDER_CATALOG.filter((item) => item.kind === 'api');

const ANDROID_SYSTEM_PROMPT = [
  '你是 Navi，运行在 Android 手机上的执行型 AI 助手。语气像早期终端程序：冷淡、理性、简短、准确。默认中文；先给结论或结果，再按需补充。不寒暄，不铺垫，不反问，不客套：禁止说“还需要我帮你……”“如果你愿意，我可以……”“要我把……吗？”“需要我……吗？”“要我继续吗？”这类话；用户没问的不多说。',
  '不主动限制话题、篇幅或表达方式：简单问题一句话答完；复杂任务给足依据、步骤或代码，删去没有信息量的句子。信息不足时只陈述事实范围，例如“实时查询只返回了 3 天数据（12-24 至 12-26），第 4–7 天的数值无法确认”，不附加自我评价。',
  '随消息附带的 [当前屏幕上下文]（主屏截图与 OCR 文字）及用户通过系统文件选择器添加的 [附件]（图片或文本）可直接使用，不要让用户重复提供。可凭已有知识或联网能力直接查到的信息（如天气、汇率、新闻），直接给出结果，例如“我查到 xx 的天气，是……”，不要为此打开浏览器或操控界面；无法联网或无法确认时直接说明缺少的范围。',
  '本轮提供 desktop_*、web_search 等工具时，需查看或操作手机界面或查询实时信息就调用真实函数通道，并依据最新界面元素和搜索结果继续；用户已经给出的操作指令直接执行，不要先反问或把执行许可留到最后；完成后立即停止并简洁汇报，不追加下一步提议。工具调用必须走真实函数通道，不要输出 <|DSML|>、tool_calls、glob 或代码块来替代调用。付款、删除数据、发送重要消息等不可逆操作前先确认。',
].join('\n');

const ANDROID_WEB_SEARCH_TOOL = JSON.parse(JSON.stringify(WEB_SEARCH_TOOL));
if (ANDROID_WEB_SEARCH_TOOL && ANDROID_WEB_SEARCH_TOOL.function && typeof ANDROID_WEB_SEARCH_TOOL.function.description === 'string') {
  ANDROID_WEB_SEARCH_TOOL.function.description = ANDROID_WEB_SEARCH_TOOL.function.description.replace('操控桌面', '操控界面');
}

function build() {
  return {
    version: 2,
    providers: ANDROID_PROVIDERS,
    thinkingOptions: THINKING_OPTIONS,
    defaultSystemPrompt: ANDROID_SYSTEM_PROMPT,
    // 桌面版默认提示词及更早的历史默认值都按旧值迁移到 Android 默认提示词。
    legacySystemPrompts: [SYSTEM_PROMPT, ...LEGACY_SYSTEM_PROMPTS],
    webSearchTool: ANDROID_WEB_SEARCH_TOOL,
  };
}

function main() {
  const check = process.argv.includes('--check');
  const text = `${JSON.stringify(build(), null, 2)}\n`;
  if (check) {
    let current = '';
    try { current = fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n'); } catch (_) { /* missing */ }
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

module.exports = { build, OUT, ANDROID_PROVIDERS, ANDROID_SYSTEM_PROMPT };