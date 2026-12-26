'use strict';

/**
 * 网页账号额度的服务与模型目录。
 * 模型 ID 由 Navi 统一命名，适配器负责映射为各官方网页端的真实模型字段。
 */

const WEB_VENDORS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    loginUrl: 'https://chat.deepseek.com/',
    cookieUrl: 'https://chat.deepseek.com/',
    cookieDomains: ['deepseek.com'],
    authKind: 'localStorage',
    storageKey: 'userToken',
    models: [
      { id: 'deepseek-web-default', label: 'DeepSeek 网页标准对话', model: 'default' },
      { id: 'deepseek-web-expert', label: 'DeepSeek 网页专家模式', model: 'expert' },
    ],
  },
  {
    id: 'gpt',
    name: 'GPT（ChatGPT 网页）',
    loginUrl: 'https://chatgpt.com/',
    cookieUrl: 'https://chatgpt.com/',
    cookieDomains: ['chatgpt.com', 'openai.com'],
    authKind: 'cookie',
    cookieNames: ['__Secure-next-auth.session-token', '__Secure-authjs.session-token'],
    models: [
      { id: 'gpt-web-default', label: 'ChatGPT 网页默认模型', model: 'default' },
    ],
  },
  {
    id: 'claude',
    name: 'Claude',
    loginUrl: 'https://claude.ai/new',
    cookieUrl: 'https://claude.ai/',
    cookieDomains: ['claude.ai', 'anthropic.com'],
    authKind: 'cookie',
    cookieNames: ['sessionKey'],
    models: [
      { id: 'claude-web-haiku-5-5', label: 'Claude Haiku 5.5（网页）', model: 'claude-haiku-5-5', alwaysReasons: true, supportsReasoning: true },
      { id: 'claude-web-sonnet-5-5', label: 'Claude Sonnet 5.5（网页）', model: 'claude-sonnet-5-5', alwaysReasons: true, supportsReasoning: true },
      { id: 'claude-web-sonnet-5', label: 'Claude Sonnet 5（网页）', model: 'claude-sonnet-5', alwaysReasons: true, supportsReasoning: true },
      { id: 'claude-web-opus-3', label: 'Claude Opus 3（网页，需付费套餐）', model: 'claude-3-opus-20240229', alwaysReasons: false, supportsReasoning: false },
    ],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    loginUrl: 'https://gemini.google.com/app',
    cookieUrl: 'https://gemini.google.com/',
    cookieDomains: ['google.com', 'googleusercontent.com'],
    authKind: 'cookie',
    cookieNames: ['__Secure-1PSID'],
    models: [
      { id: 'gemini-web-3-8-flash', label: 'Gemini 3.8 Flash（网页）', modelHash: '56fdd199312815e2', mode: 1, legacyMode: 2, capabilities: [4, 5, 6, 8, 4, 5, 6, 8], fastThinkingLevel: 'minimal' },
      { id: 'gemini-web-3-5-flash-lite', label: 'Gemini 3.5 Flash-Lite（网页）', modelHash: 'cf41b0e0dd7d53e5', mode: 6, fastThinkingLevel: 'minimal' },
      { id: 'gemini-web-3-1-pro', label: 'Gemini 3.1 Pro（网页）', modelHash: 'e6fa609c3fa255c0', mode: 3, fastThinkingLevel: 'low' },
    ],
  },
];

const WEB_VENDOR_MAP = Object.fromEntries(WEB_VENDORS.map((vendor) => [vendor.id, vendor]));
const WEB_MODEL_ENTRIES = [];
for (const vendor of WEB_VENDORS) {
  for (const model of vendor.models) WEB_MODEL_ENTRIES.push({ ...model, vendorId: vendor.id });
}
const WEB_MODEL_MAP = Object.fromEntries(WEB_MODEL_ENTRIES.map((model) => [model.id, model]));

function getWebVendor(vendorId) {
  return WEB_VENDOR_MAP[String(vendorId || '')] || null;
}

function getWebVendorModels(vendorId) {
  const vendor = getWebVendor(vendorId);
  return vendor ? vendor.models.map((model) => ({ ...model, vendorId: vendor.id })) : [];
}

function getDefaultWebModel(vendorId) {
  const vendor = getWebVendor(vendorId);
  return vendor && vendor.models[0] ? vendor.models[0].id : 'deepseek-web-default';
}

function findWebModel(modelId) {
  return WEB_MODEL_MAP[String(modelId || '')] || null;
}

function isWebModelForVendor(vendorId, modelId) {
  const model = findWebModel(modelId);
  return Boolean(model && model.vendorId === vendorId);
}

module.exports = {
  WEB_VENDORS,
  WEB_VENDOR_MAP,
  WEB_MODEL_ENTRIES,
  WEB_MODEL_MAP,
  getWebVendor,
  getWebVendorModels,
  getDefaultWebModel,
  findWebModel,
  isWebModelForVendor,
};
