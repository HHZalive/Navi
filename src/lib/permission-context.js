'use strict';

const PERMISSION_MODES = new Set(['full', 'restricted', 'chat']);

function normalizeAllowedDirectory(mode, dir) {
  return mode === 'restricted' ? String(dir || '').trim() : '';
}

function describePermission(mode, allowedDirectory) {
  if (mode === 'full') return '完全开放';
  if (mode === 'restricted') {
    const dir = String(allowedDirectory || '').trim();
    return dir ? `限制区域（${dir}）` : '限制区域';
  }
  if (mode === 'chat') return '仅限聊天';
  return String(mode || '');
}

function latestCompletedAssistant(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.role !== 'assistant') continue;
    if (msg.status !== 'done' || !String(msg.text || '').trim()) continue;
    return msg;
  }
  return null;
}

// 当本轮权限与“最近一次完成回复”使用的权限不同，返回一段只进入当轮模型请求的
// 客户端声明，明确旧权限语境作废，避免模型沿用历史回答里的拒绝结论。
function buildPermissionTransitionNote(messages, permission) {
  if (!permission || !PERMISSION_MODES.has(permission.mode)) return '';
  const prev = latestCompletedAssistant(messages);
  if (!prev || !prev.meta || !PERMISSION_MODES.has(prev.meta.permissionMode)) return '';

  const prevMode = prev.meta.permissionMode;
  const prevDir = normalizeAllowedDirectory(prevMode, prev.meta.allowedDirectory);
  const nextDir = normalizeAllowedDirectory(permission.mode, permission.allowedDirectory);
  if (prevMode === permission.mode && prevDir === nextDir) return '';

  const fromLabel = describePermission(prevMode, prevDir);
  const toLabel = describePermission(permission.mode, nextDir);
  let detail = '';
  if (permission.mode === 'full') {
    detail = '此前关于旧权限的回答作废，不要再沿用“限制区域/仅限聊天无法访问”等旧结论；本轮按完全开放权限处理，可以直接访问用户指定的本机路径、读取屏幕并在允许操作电脑时操作桌面。';
  } else if (permission.mode === 'restricted') {
    detail = '此前关于旧权限的回答作废，以当前限制区域为准；只访问该文件夹及其子文件夹，范围外请求按当前限制说明，不要沿用完全开放权限下的访问结论。';
  } else {
    detail = '此前关于旧权限的回答作废；本轮只能纯文字对话，不能读取本地文件、屏幕或操作电脑，不要沿用此前可以读取或操作的结论。';
  }
  return `[客户端声明] 用户刚刚将权限从「${fromLabel}」切换为「${toLabel}」。${detail}`;
}

module.exports = {
  buildPermissionTransitionNote,
  describePermission,
};