'use strict';

/**
 * Linux 桌面烟测（X11 / Xvfb）：npm run test:linux:e2e
 *
 * 分两段，均使用临时数据目录，不读写真实用户配置：
 *  A. 用 Playwright 启动完整的 Navi（DESKTOP_ASSISTANT_TEST=1 测试模式），验证窗口能正常渲染、
 *     主进程上报的 appInfo（平台、数据目录、密钥后端、快捷键状态）字段完整；
 *  B. 用 Electron 拉起 tests/linux-smoke-main.js：真实建一个窗口，验证 Linux 平台层——
 *     desktopCapturer 整桌面截图、屏幕上下文（xdotool/xprop 读活动窗口）、Tesseract OCR 探测与识别、
 *     自动化执行器（窗口列表 / 截图 / 观察 / 聚焦 / 坐标点击输入框 + 剪贴板粘贴中文 / 语义工具明确报错）。
 *
 * 依赖：xvfb-run（或已有可用 DISPLAY）、xdotool、xprop、xclip、ImageMagick(import)、tesseract-ocr。
 * 本机没有图形会话时用：xvfb-run -a -s "-screen 0 1920x1080x24" node tests/linux-e2e.js
 * 可选环境变量：NAVI_E2E_SKIP_APP=1 跳过 A 段；NAVI_E2E_VERBOSE=1 打印原始结果 JSON。
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP_ROOT = path.join(ROOT, '.tmp-test-data', 'linux-e2e');

let passed = 0;
let failed = 0;
const notes = [];

function check(cond, msg) {
  if (cond) { passed += 1; console.log('  ✓ ' + msg); } else { failed += 1; console.error('  ✗ ' + msg); }
  return Boolean(cond);
}
function note(msg) { notes.push(msg); console.log('  · ' + msg); }
function hasCommand(cmd) { return spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0; }

async function phaseApp() {
  console.log('\n■ A. 完整应用启动（测试模式）');
  let electron;
  try { electron = require('playwright-core')._electron; } catch (err) {
    check(false, '加载 playwright-core 失败：' + err.message);
    return;
  }
  const dataDir = path.join(TMP_ROOT, 'app-data');
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  let app = null;
  try {
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['.', '--no-sandbox', '--disable-gpu'],
      cwd: ROOT,
      env: { ...process.env, DESKTOP_ASSISTANT_TEST: '1', DESKTOP_ASSISTANT_DATA_DIR: dataDir, ELECTRON_ENABLE_LOGGING: '' },
      timeout: 40000,
    });
    let stderr = '';
    app.process().stderr.on('data', (c) => { stderr += String(c); });
    const page = await app.firstWindow({ timeout: 30000 });
    await page.waitForSelector('#composer', { timeout: 25000 });
    await page.waitForTimeout(500);
    check(true, '主窗口渲染成功（#composer 已出现）');
    const size = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    check(size.w > 100 && size.h > 60, `主窗口有有效尺寸（${size.w}×${size.h}）`);

    let info = null;
    try {
      info = await app.evaluate(({ app: electronApp }) => {
        const t = global.__daTest;
        const state = t && typeof t.getState === 'function' ? t.getState() : null;
        return { appInfo: state ? state.appInfo : null, userData: electronApp.getPath('userData') };
      });
    } catch (err) {
      check(false, '读取主进程 appInfo 失败：' + err.message);
    }
    if (info && info.appInfo) {
      const a = info.appInfo;
      if (process.env.NAVI_E2E_VERBOSE) console.log(JSON.stringify(a, null, 2));
      check(a.platform === 'linux', 'appInfo.platform 为 linux（实际：' + a.platform + '）');
      check(typeof a.version === 'string' && /^\d+\.\d+\.\d+/.test(a.version), 'appInfo.version 为语义版本号（' + a.version + '）');
      check(path.resolve(a.dataDir) === path.resolve(dataDir), '数据目录使用 DESKTOP_ASSISTANT_DATA_DIR 临时目录');
      if (process.platform === 'linux') {
        check((fs.statSync(dataDir).mode & 0o777) === 0o700, '数据目录权限被收紧为 0700（hardenDataDir）');
      }
      check(a.security && typeof a.security.backend === 'string' && a.security.backend.length > 0, 'appInfo.security 带密钥后端信息（backend=' + (a.security && a.security.backend) + '，weak=' + (a.security && a.security.weak) + '）');
      check(a.shortcuts && a.shortcuts.primary && typeof a.shortcuts.primary.ok === 'boolean' && a.shortcuts.alias && typeof a.shortcuts.alias.ok === 'boolean', 'appInfo.shortcuts 带主/备用唤醒快捷键结果');
      note('密钥后端：' + a.security.backend + (a.security.weak ? '（降级：weak）' : '（强后端）') + '；快捷键 primary.ok=' + a.shortcuts.primary.ok + ', alias.ok=' + a.shortcuts.alias.ok);
    } else {
      check(false, '测试模式未暴露 global.__daTest.getState().appInfo');
      if (stderr) console.error('stderr tail:', stderr.slice(-1500));
    }

    // 关闭按钮行为：有托盘（测试模式强制按可用处理）→ 隐藏；无托盘 → 直接退出。两种都接受，只验证窗口能正常关闭流程不崩溃。
    const closed = await app.evaluate(({ BrowserWindow }) => {
      const wins = BrowserWindow.getAllWindows();
      return wins.length;
    }).catch(() => 0);
    check(closed >= 1, '主进程至少持有一个窗口');
  } catch (err) {
    check(false, '应用启动失败：' + (err && err.message ? err.message : err));
    if (app) {
      try { console.error('stderr tail:', String(await app.evaluate(() => '').catch(() => '')).slice(-500)); } catch (_) { /* ignore */ }
    }
  } finally {
    if (app) { try { await app.close(); } catch (_) { /* ignore */ } }
  }
}

function phasePlatform() {
  console.log('\n■ B. Linux 平台层（真实 Electron 窗口 + X11）');
  return new Promise((resolve) => {
    const mainScript = path.join(__dirname, 'linux-smoke-main.js');
    const child = spawn(require('electron'), [mainScript, '--no-sandbox'], {
      cwd: ROOT,
      env: { ...process.env, NAVI_LINUX_SMOKE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) { /* ignore */ } }, 45000);
    child.on('close', () => {
      clearTimeout(timer);
      const m = /NAVI_SMOKE_RESULT (\{.*\})\s*$/m.exec(stdout);
      if (!m) {
        check(false, '未拿到烟测结果。stdout 尾部：' + stdout.slice(-800) + ' | stderr 尾部：' + stderr.slice(-1200));
        resolve();
        return;
      }
      const r = JSON.parse(m[1]);
      if (process.env.NAVI_E2E_VERBOSE) console.log(JSON.stringify(r, null, 2));
      if (r.fatal) { check(false, '烟测主进程异常：' + r.fatal); resolve(); return; }
      const s = r.steps || {};
      check(s.displays && s.displays.count >= 1, '识别到显示器数量：' + (s.displays ? s.displays.count : 0));

      // 1) 截图
      const cap = s.capture || {};
      check(cap.ok && cap.exists && cap.bytes > 1000, `desktopCapturer 整桌面截图成功（${cap.width}×${cap.height}，方式 ${cap.method}，${cap.bytes} 字节）`);
      if (cap.displaySize && cap.ok) {
        check(cap.width >= cap.displaySize.width && cap.height >= cap.displaySize.height, `截图尺寸覆盖整个桌面（桌面 ${cap.displaySize.width}×${cap.displaySize.height}）`);
      }

      // 2) 屏幕上下文
      const ctx = s.screenContext || {};
      check(ctx.ok && ctx.screenshotExists, `屏幕上下文包含截图文件（${ctx.width}×${ctx.height}，方式 ${ctx.method}）`);
      if (ctx.titleMatched) check(true, '活动窗口标题读到测试窗口「Navi Smoke Window」');
      else note('活动窗口标题未命中测试窗口（当前："' + (ctx.title || '') + '"，可能窗口管理器未聚焦该窗口，不判失败）');

      // 3) OCR
      const ocr = s.ocr || {};
      if (ocr.available) {
        check(typeof ocr.gotString === 'boolean' && ocr.gotString, 'Tesseract 可用，OCR 调用返回字符串（语言：' + (ocr.usable || []).join('+') + '；识别片段：“' + String(ocr.recognizedText || '').replace(/\s+/g, ' ').slice(0, 40) + '”）');
        if ((ocr.missing || []).length) note('缺少 Tesseract 语言包：' + ocr.missing.join(', ') + '（不影响 eng/chi_sim）');
      } else {
        check(false, 'Tesseract 不可用：' + (ocr.error || '未安装'));
      }

      // 4) 自动化
      const w = s.windows || {};
      check(w.ok && w.count >= 1, `desktop_windows 成功（${w.count} 个窗口）`);
      check(w.foundSmokeWindow, '窗口列表里找到测试窗口「Navi Smoke Window」');
      const obs = s.observe || {};
      check(obs.ok && obs.shot && obs.shot.exists && obs.shot.width > 0 && obs.shot.height > 0, `desktop_observe 裁剪窗口截图成功（${obs.shot ? obs.shot.width + '×' + obs.shot.height : '无'}，编号目标数 ${obs.elements}）`);
      check(obs.targetMode === 'numbered' && Number.isInteger(obs.elements) && obs.elements >= 0 && obs.elements <= 48, 'Linux observe 使用截图编号目标模式（0–48 个编号，不再假设 elements 为空）');
      if (obs.elements > 0) {
        const sampleOk = Array.isArray(obs.sampleElements) && obs.sampleElements.length > 0
          && obs.sampleElements.every((e) => /^n\d+-\d+$/.test(e.id || '') && e.source === 'linux-numbering'
            && e.clickPoint && Number.isFinite(e.clickPoint.x) && Number.isFinite(e.clickPoint.y));
        check(sampleOk, '编号目标包含带代次的 element_id 与映射后的真实点击坐标');
        check(obs.shot && obs.shot.rawExists, '编号截图同时保留未标注的原始截图供本地画面核验');
      }
      check(s.focus && s.focus.ok, 'desktop_focus 成功');
      const full = s.fullScreenshot || {};
      check(full.ok && full.exists && full.bytes > 1000, `desktop_screenshot 成功（${full.width}×${full.height}，方式 ${full.method}）`);
      const sem = s.semantic || {};
      check(sem.invokeOk === false && sem.invokeHasHint, 'desktop_invoke 返回明确的坐标操作提示（不静默失败）');
      check(sem.setValueOk === false && sem.setValueHasHint, 'desktop_set_value 返回明确的 desktop_type 提示');
      check(sem.badKeyOk === false, '非法按键被 desktop_key 拒绝');
      const inp = s.input || {};
      if (inp.value != null) {
        check(inp.clickOk && inp.typeOk, `坐标点击 + 文字输入执行成功（输入方式：${inp.typeMethod || '未知'}）`);
        check(inp.value === 'Navi 输入测试 哦金金', '输入框中读回的文本与输入一致（含中文，实际：“' + String(inp.value).slice(0, 40) + '”）');
      } else {
        note('未执行输入框点击测试');
      }
      if (s.automationError) check(false, '自动化阶段异常：' + s.automationError);
      resolve();
    });
  });
}

async function main() {
  if (process.platform !== 'linux') {
    console.log('linux-e2e 只在 Linux 上运行（当前平台：' + process.platform + '），跳过。');
    return;
  }
  console.log('Linux 烟测开始，DISPLAY=' + (process.env.DISPLAY || '（空）') + '，XDG_SESSION_TYPE=' + (process.env.XDG_SESSION_TYPE || '（空）'));
  if (!process.env.DISPLAY) {
    console.error('没有 DISPLAY。请用：xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:linux:e2e');
    process.exitCode = 1;
    return;
  }
  const missingTools = ['xdotool', 'xprop', 'xclip', 'tesseract', 'import'].filter((c) => !hasCommand(c));
  if (missingTools.length) note('缺少系统工具：' + missingTools.join(', ') + '（相关检查会失败，请按 README 安装依赖）');
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(TMP_ROOT, { recursive: true });

  if (process.env.NAVI_E2E_SKIP_APP !== '1') await phaseApp();
  await phasePlatform();

  console.log(`\n结果：${passed} 通过，${failed} 失败`);
  if (notes.length) console.log('备注：\n - ' + notes.join('\n - '));
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('烟测异常：', err);
  process.exitCode = 1;
});