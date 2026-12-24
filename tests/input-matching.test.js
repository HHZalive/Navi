'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { findMentionedFiles } = require('../src/lib/attachments');
const { messageRequestsScreen } = require('../src/lib/screen-context');
const { buildPermissionTransitionNote } = require('../src/lib/permission-context');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-input-matching-'));
const desktop = path.join(root, 'Desktop');
fs.mkdirSync(desktop, { recursive: true });
fs.writeFileSync(path.join(desktop, 'Navi.lnk'), 'fake shortcut');
fs.writeFileSync(path.join(desktop, '工具.exe'), 'fake executable');
fs.writeFileSync(path.join(desktop, '桌面便签.txt'), '便签内容');
fs.writeFileSync(path.join(desktop, 'report.md'), '# report');
fs.writeFileSync(path.join(desktop, 'a.txt'), 'a');

function namesFor(text) {
  return findMentionedFiles(text, { searchDirs: [desktop] }).map((p) => path.basename(p));
}

let passed = 0;
function check(ok, label) {
  assert.ok(ok, label);
  passed += 1;
  console.log('  ✓ ' + label);
}

try {
  console.log('■ 自动附件匹配');
  check(namesFor('请只回复 Navi 测试成功').length === 0, '消息含普通词 Navi 时不自动附加 Navi.lnk');
  check(namesFor('请打开 Navi').length === 0, '“请打开 Navi”不会自动附加 Navi.lnk');
  check(namesFor('请操作电脑：在刚才的记事本末尾另起一行，输入“Navi 自动化写入成功 4826”。不要保存文件。完成后只回复完成。').length === 0, '自动化指令提到 Navi 时不会误附加快捷方式');
  check(namesFor('读取 C:\\Users\\Public\\Desktop\\Navi.lnk').length === 0, '显式提到快捷方式路径也不自动作为附件读取');
  check(namesFor('打开 工具.exe').length === 0 && namesFor('读取 工具').length === 0, '自动匹配排除 .exe 等程序文件');
  check(namesFor('请只回复 桌面便签 测试成功').length === 0, '裸文件名主体没有读取意图时不自动附加');
  check(namesFor('读一下 data 的内容').length === 0, '短文件名按词边界匹配，不用 a.txt 命中 data 中的子串');

  const fullName = namesFor('帮我读桌面上的 桌面便签.txt');
  check(fullName.length === 1 && fullName[0] === '桌面便签.txt', '完整文件名仍可自动匹配并读取');
  const asciiName = namesFor('总结 report.md');
  check(asciiName.length === 1 && asciiName[0] === 'report.md', '完整英文文件名仍可自动匹配');
  const bareStem = namesFor('帮我读桌面上的 桌面便签');
  check(bareStem.length === 1 && bareStem[0] === '桌面便签.txt', '明确读取意图 + 裸文件名主体仍可自动匹配');

  console.log('■ 按需读屏触发词');
  const shouldRead = [
    '看看刚才的记事本，蓝色钥匙编号是多少？只回复编号。',
    '看看这个软件里写了什么',
    '刚才的窗口显示了什么',
    '这个记事本里写了什么',
    '当前应用是什么',
    '看看当前应用',
    '帮我识别一下这个软件',
    '翻译这个俄文界面',
    '看看当前屏幕上的记事本，蓝色钥匙编号是多少？',
    '看看我的桌面',
  ];
  for (const text of shouldRead) {
    check(messageRequestsScreen(text) === true, `触发读屏：${text}`);
  }
  const shouldNotRead = [
    '请只回复 Navi 测试成功',
    '帮我写一个记事本程序',
    '我想做这个软件的图标',
    '这个软件怎么下载',
    '请打开记事本',
    '读取桌面上的 桌面便签.txt',
    '把这段代码保存为 notepad.txt',
    '看看我桌面上有什么文件',
  ];
  for (const text of shouldNotRead) {
    check(messageRequestsScreen(text) === false, `不触发读屏：${text}`);
  }

  console.log('■ 权限切换声明');
  const restrictedDone = {
    role: 'assistant',
    status: 'done',
    text: '当前是限制区域，不能访问区域外文件。',
    meta: { permissionMode: 'restricted', allowedDirectory: 'E:\\work' },
  };
  const full = { mode: 'full', allowedDirectory: '' };
  const restricted = { mode: 'restricted', allowedDirectory: 'E:\\work' };
  const chat = { mode: 'chat', allowedDirectory: '' };
  const noteRestrictedToFull = buildPermissionTransitionNote([{ role: 'user', text: '读文件' }, restrictedDone], full);
  check(noteRestrictedToFull.includes('[客户端声明]'), '权限切换轮生成客户端声明');
  check(noteRestrictedToFull.includes('从「限制区域（E:\\work）」切换为「完全开放」'), '客户端声明注明切换前后的权限');
  check(noteRestrictedToFull.includes('此前关于旧权限的回答作废'), '客户端声明明确旧权限语境作废');

  check(buildPermissionTransitionNote([restrictedDone], restricted) === '', '权限未变化时不注入客户端声明');
  const noteFullToRestricted = buildPermissionTransitionNote([{
    role: 'assistant', status: 'done', text: '已读取。', meta: { permissionMode: 'full', allowedDirectory: '' },
  }], restricted);
  check(noteFullToRestricted.includes('切换为「限制区域（E:\\work）」'), '完全开放切到限制区域时声明新目录');
  const noteSameModeNewDir = buildPermissionTransitionNote([restrictedDone], {
    mode: 'restricted', allowedDirectory: 'E:\\other',
  });
  check(noteSameModeNewDir.includes('从「限制区域（E:\\work）」切换为「限制区域（E:\\other）」'), '限制区域更换目录时声明两个目录');
  const noteFullToChat = buildPermissionTransitionNote([{
    role: 'assistant', status: 'done', text: '已读取。', meta: { permissionMode: 'full', allowedDirectory: '' },
  }], chat);
  check(noteFullToChat.includes('切换为「仅限聊天」'), '完全开放切到仅限聊天时声明本轮只能纯文字');

  const olderRestricted = restrictedDone;
  const latestFull = { role: 'assistant', status: 'done', text: '已读取。', meta: { permissionMode: 'full', allowedDirectory: '' } };
  check(buildPermissionTransitionNote([olderRestricted, latestFull], full) === '', '只比较最近一次完成回复的权限');
  const legacyDone = { role: 'assistant', status: 'done', text: '旧版本回复', meta: {} };
  check(buildPermissionTransitionNote([legacyDone], full) === '', '历史回复缺少权限元数据时不虚报刚刚切换');
  check(buildPermissionTransitionNote([], full) === '', '没有历史完成回复时不注入客户端声明');

  console.log(`\n输入匹配与权限语境测试通过：${passed} 项`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}