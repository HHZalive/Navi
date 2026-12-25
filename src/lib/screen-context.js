'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const HELPER_SOURCE = path.join(__dirname, 'context-helper.ps1');
const MAX_PAGE_TEXT = 9000;

// 只有用户在本条消息里明确要查看屏幕/当前页面/桌面时才自动读取屏幕；
// 普通聊天不截屏、不读取窗口，也不会弹出“已读取当前屏幕”的提示。
const SCREEN_STRONG_RE = /(屏幕|屏上|全屏|截屏|截图|截个图|截一下图|显示器|多屏|当前画面|画面|界面|当前页|这个页|这一页|这页|当前网页|这个网页|当前窗口|这个窗口|活动窗口|前台窗口|当前活动窗口)/i;
const DESKTOP_INTENT_RE = /((看看|看一下|看下|看|查看|识别|分析|读取|读一下|读下)\s*(我的|当前|现在的?)?桌面|桌面(上|里)?\s*(现在)?\s*(有|是|显示|放着|看到|内容|怎么样|什么情况|有哪些))/i;
const DESKTOP_FILE_HINT_RE = /(文件|文件夹|文档|目录|路径|\.(txt|md|docx?|xlsx?|pptx?|pdf|js|ts|py|json|png|jpe?g|webp|zip|rar|exe)\b)/i;
const ENGLISH_SCREEN_RE = /\b(screen|screens|screenshot|screencap|display|monitor|monitors|multi-?monitor|current (page|window|view|screen)|this (page|window|screen)|what'?s on my (desktop|screen)|look at (my |the )?(screen|desktop|window|page)|read (my |the )?(screen|desktop|window|page))\b/i;
// 自然表达（如“看看刚才的记事本”“这个软件里写了什么”“当前应用是什么”）
// 需要同时出现“观察/读取/分析”类意图或“写了什么/显示了什么/是什么”等询问，避免单提“这个软件”就截屏。
const SCREEN_REF_RE = '(?:刚才|刚刚|当前|现在|这个|那个|此|正在(?:用|使用|打开)(?:的)?|打开(?:着)?的|桌面(?:上)?(?:的)?|屏幕(?:上)?(?:的)?)';
const SCREEN_SURFACE_RE = '(?:窗口|软件|应用|程序|app|记事本|浏览器|页面|网页|界面|游戏|安装程序|对话框|终端|控制台|播放器)';
const NATURAL_SCREEN_RE = new RegExp(
  `(?:(?:看看|看一下|看下|查看|看|识别|分析|读取|读一下|读下|读一读|瞧瞧|读)[^\\n。！？]{0,18}${SCREEN_REF_RE}[^\\n。！？]{0,8}${SCREEN_SURFACE_RE}`
  + `|${SCREEN_SURFACE_RE}[^\\n。！？]{0,10}(?:里(?:面)?|上(?:面)?)?(?:写(?:了|的)?(?:什么|啥)|显示(?:了)?(?:什么|啥)|有(?:什么|啥)|是什么|怎么样|内容是什么|是什么(?:软件|应用|程序))`
  + `|${SCREEN_REF_RE}[^\\n。！？]{0,8}${SCREEN_SURFACE_RE}[^\\n。！？]{0,10}(?:里(?:面)?|上(?:面)?)?(?:写(?:了|的)?(?:什么|啥)|显示(?:了)?(?:什么|啥)|有(?:什么|啥)))`,
  'i',
);

function messageRequestsScreen(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (SCREEN_STRONG_RE.test(s)) return true;
  if (ENGLISH_SCREEN_RE.test(s)) return true;
  if (NATURAL_SCREEN_RE.test(s)) return true;
  if (DESKTOP_INTENT_RE.test(s) && !DESKTOP_FILE_HINT_RE.test(s)) return true;
  return false;
}

function ensureHelperScript(dataDir) {
  const dir = path.join(dataDir, 'helpers');
  const target = path.join(dir, 'context-helper.ps1');
  try {
    const source = fs.readFileSync(HELPER_SOURCE, 'utf8');
    let current = '';
    try { current = fs.readFileSync(target, 'utf8'); } catch (_) { /* first run */ }
    if (current !== source) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, source, 'utf8');
    }
  } catch (_) { /* fall through with original helper path */ }
  return target;
}

function normalizeContext(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const processName = typeof raw.processName === 'string' ? raw.processName.trim() : '';
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  let pageText = typeof raw.pageText === 'string' ? raw.pageText.replace(/\uFFFC/g, '').trim() : '';
  if (pageText.length > MAX_PAGE_TEXT) pageText = `${pageText.slice(0, MAX_PAGE_TEXT)}\n…（内容过长，已截断）`;
  return {
    ok: true,
    title,
    processName,
    url,
    pageText,
    ocrUsed: raw.ocrUsed === true,
    screenshotPath: typeof raw.screenshotPath === 'string' ? raw.screenshotPath : '',
    width: Number(raw.width) || 0,
    height: Number(raw.height) || 0,
    virtualX: Number.isFinite(Number(raw.virtualX)) ? Number(raw.virtualX) : 0,
    virtualY: Number.isFinite(Number(raw.virtualY)) ? Number(raw.virtualY) : 0,
    windowX: Number.isFinite(Number(raw.windowX)) ? Number(raw.windowX) : 0,
    windowY: Number.isFinite(Number(raw.windowY)) ? Number(raw.windowY) : 0,
    windowWidth: Number(raw.windowWidth) || 0,
    windowHeight: Number(raw.windowHeight) || 0,
    screenCount: Number(raw.screenCount) || 0,
    screenshotScope: typeof raw.screenshotScope === 'string' ? raw.screenshotScope : '',
    method: typeof raw.method === 'string' ? raw.method : '',
  };
}

function readMockContext(dataDir) {
  const file = path.join(dataDir, 'context-mock.json');
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || parsed.ok === false) return null;
    return normalizeContext(parsed);
  } catch (_) {
    return null;
  }
}

function captureScreenContext({ dataDir, isTestMode = false, timeoutMs = 9000 } = {}) {
  if (isTestMode) return Promise.resolve(readMockContext(dataDir));
  if (process.platform === 'linux') {
    // Linux 后端：desktopCapturer 拼合虚拟桌面 + xdotool 读活动窗口，返回结构与 Windows 相同，统一经 normalizeContext。
    return require('../platform/linux/screen').captureScreenContextLinux({ dataDir, timeoutMs })
      .then((raw) => normalizeContext(raw))
      .catch(() => null);
  }
  if (process.platform !== 'win32') return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let scriptPath = HELPER_SOURCE;
    try {
      scriptPath = ensureHelperScript(dataDir);
      const ctxDir = path.join(dataDir, 'context');
      fs.mkdirSync(ctxDir, { recursive: true });
      const shotPath = path.join(ctxDir, 'current-screen.png');
      const resultPath = path.join(ctxDir, 'current-screen.json');
      try { fs.unlinkSync(resultPath); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(path.join(ctxDir, 'current-window.json')); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(shotPath); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(path.join(ctxDir, 'current-window.png')); } catch (_) { /* ignore */ }

      const powershell = process.env.SystemRoot
        ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : 'powershell.exe';
      const child = spawn(powershell, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', scriptPath,
        '-OutPath', shotPath,
        '-ResultPath', resultPath,
        '-Exclude', 'Navi',
        '-MaxText', '12000',
      ], { windowsHide: true, stdio: 'ignore' });

      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) { /* ignore */ }
        finish(null);
      }, timeoutMs);

      child.on('error', () => {
        clearTimeout(timer);
        finish(null);
      });
      child.on('close', () => {
        clearTimeout(timer);
        try {
          const raw = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
          if (!raw || raw.ok !== true) return finish(null);
          finish(normalizeContext(raw));
        } catch (_) {
          finish(null);
        }
      });
    } catch (_) {
      finish(null);
    }
  });
}

function buildScreenContextBlock(ctx, userText, options = {}) {
  if (!ctx) return '';
  const title = ctx.title || '';
  const url = ctx.url || '';
  const pageText = ctx.pageText || '';
  const hasShot = Boolean(ctx.screenshotPath);
  const allScreens = ctx.screenshotScope === 'all-screens' || ctx.screenCount > 0;
  const screenCount = Math.max(1, Number(ctx.screenCount) || 1);
  if (!title && !url && !pageText && !hasShot) return '';
  const lines = [
    '[当前屏幕上下文]',
    '说明：以下内容是 Navi 在用户要求查看屏幕时（或开启每条消息自动读取时）读取的屏幕上下文（窗口信息 + 覆盖所有显示器的完整虚拟桌面截图），请直接据此回答，不要让用户再重复贴网址、正文或截图。',
    `窗口标题：${title || '（未识别到活动窗口）'}`,
  ];
  if (ctx.processName) lines.push(`应用：${ctx.processName}`);
  if (url) lines.push(`网址：${url}`);
  if (pageText) lines.push(`页面/窗口文字：\n${pageText}`);
  if (allScreens && hasShot) {
    const size = ctx.width > 0 && ctx.height > 0 ? `，虚拟桌面分辨率 ${ctx.width}×${ctx.height}` : '';
    lines.push(`截图范围：所有显示器（共 ${screenCount} 块屏幕拼合的完整虚拟桌面${size}），不是单个窗口截图。`);
  }
  if (options.imageAttached) {
    lines.push(allScreens
      ? '全屏截图：已附带覆盖所有显示器的完整桌面截图（不只单个窗口），请直接查看整张截图里的桌面、窗口、图片和自绘界面；如果用户问“当前屏幕/桌面/我屏幕上有什么”，以这张全屏截图和上面的窗口信息为准，不要回答只能看到某个小窗口。'
      : '窗口画面：已附带当前窗口截图，请直接查看截图内容（包括图片、自绘控件、非中英文界面等无法从文字层读取的内容）；截图中如果出现菜单、提示或按钮文字，请一并识别并回答。');
    if (options.detailAttached) {
      lines.push('当前窗口放大截图：已额外附带当前目标窗口的放大截图。读取页面正文、表格、下拉选项、字母标号或小字内容时，以这张放大截图和全屏截图中的实际画面为准；页面文字提取可能漏掉选项顺序或控件文字，不能替代画面。');
    }
  } else if (!pageText && !url) {
    lines.push('窗口画面：该窗口没有可提取的文字层（可能是自绘界面或图片），且未附带截图。');
  }
  if (options.extraText) lines.push('', String(options.extraText));
  lines.push('[/当前屏幕上下文]');
  if (userText) return `${lines.join('\n')}\n\n用户消息：${userText}`;
  return lines.join('\n');
}

module.exports = {
  captureScreenContext,
  buildScreenContextBlock,
  normalizeContext,
  messageRequestsScreen,
};