'use strict';

/**
 * Linux 平台层烟测的 Electron 主进程脚本（由 tests/linux-e2e.js 以子进程方式拉起）。
 * 在真实 X11（或 Xvfb）/ Electron 环境里验证：
 *   - desktopCapturer 拼合完整虚拟桌面截图
 *   - 屏幕上下文（活动窗口信息 + 截图）
 *   - Tesseract OCR 探测与调用
 *   - Linux 自动化执行器：desktop_windows / desktop_screenshot / desktop_observe / desktop_focus 以及语义工具的明确报错
 * 结果以一行 `NAVI_SMOKE_RESULT {json}` 输出到 stdout，然后退出。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, screen } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const screenMod = require(path.join(ROOT, 'src', 'platform', 'linux', 'screen'));
const ocrMod = require(path.join(ROOT, 'src', 'platform', 'linux', 'ocr'));
const { LinuxAutomationExecutor } = require(path.join(ROOT, 'src', 'platform', 'linux', 'automation'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.commandLine.appendSwitch('disable-gpu');
app.disableHardwareAcceleration();

async function run() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-linux-smoke-'));
  const out = { dataDir, steps: {} };

  const displays = screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor }));
  out.steps.displays = { count: displays.length, displays };

  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Navi Smoke Window</title></head>'
    + '<body style="margin:0;background:#0b0b0b;color:#e6e6e6;font:24px sans-serif">'
    + '<h1 style="margin:24px">Navi Linux Smoke</h1>'
    + '<input id="inp" style="margin:24px;width:420px;height:40px;font-size:20px" />'
    + '</body></html>';
  const win = new BrowserWindow({ width: 640, height: 420, show: true, title: 'Navi Smoke Window', x: 40, y: 40 });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  win.show();
  win.focus();
  await sleep(1500);

  // 1) 直接截图（desktopCapturer → 回退 import）
  const shotPath = path.join(dataDir, 'direct-shot.png');
  try {
    const cap = await screenMod.captureDesktopToFile(shotPath, { timeoutMs: 8000 });
    out.steps.capture = {
      ok: Boolean(cap && cap.ok),
      error: cap && cap.error ? cap.error : '',
      method: cap && cap.method ? cap.method : '',
      width: cap && cap.width, height: cap && cap.height,
      virtualX: cap && cap.virtualX, virtualY: cap && cap.virtualY,
      screenCount: cap && cap.screenCount,
      exists: fs.existsSync(shotPath),
      bytes: fs.existsSync(shotPath) ? fs.statSync(shotPath).size : 0,
      displaySize: displays.length ? displays[0].bounds : null,
    };
  } catch (err) {
    out.steps.capture = { ok: false, error: String(err && err.message ? err.message : err) };
  }

  // 2) 屏幕上下文（活动窗口 + 截图）
  try {
    const ctx = await screenMod.captureScreenContextLinux({ dataDir, timeoutMs: 8000 });
    out.steps.screenContext = ctx ? {
      ok: Boolean(ctx.ok),
      title: ctx.title || '',
      titleMatched: /Navi Smoke Window/i.test(ctx.title || ''),
      processName: ctx.processName || '',
      screenshotExists: ctx.screenshotPath ? fs.existsSync(ctx.screenshotPath) : false,
      width: ctx.width, height: ctx.height,
      windowWidth: ctx.windowWidth, windowHeight: ctx.windowHeight,
      method: ctx.method, screenCount: ctx.screenCount,
    } : { ok: false };
  } catch (err) {
    out.steps.screenContext = { ok: false, error: String(err && err.message ? err.message : err) };
  }

  // 3) OCR 探测与一次识别
  try {
    const status = await ocrMod.probe({ fresh: true });
    const text = await ocrMod.recognize(shotPath, { timeoutMs: 20000 });
    out.steps.ocr = {
      available: Boolean(status.available),
      usable: status.usable || [],
      missing: status.missing || [],
      error: status.error || '',
      recognizedText: String(text || '').slice(0, 200),
      gotString: typeof text === 'string',
    };
  } catch (err) {
    out.steps.ocr = { available: false, error: String(err && err.message ? err.message : err) };
  }

  // 4) Linux 自动化执行器
  const exec = new LinuxAutomationExecutor({ dataDir, isTestMode: false, logError: () => {} });
  try {
    const wl = await exec.listWindows();
    const list = Array.isArray(wl.windows) ? wl.windows : [];
    const mine = list.find((w) => /Navi Smoke Window/i.test(w.title || ''));
    out.steps.windows = {
      ok: Boolean(wl.ok), count: list.length,
      foundSmokeWindow: Boolean(mine),
      sample: list.slice(0, 6).map((w) => ({ id: w.id, title: w.title, process: w.process, bounds: w.bounds, foreground: w.foreground })),
    };
    if (mine) {
      const obs = await exec.observe({ window_id: mine.id });
      out.steps.observe = {
        ok: Boolean(obs && obs.ok),
        windowId: obs && obs.window ? obs.window.id : 0,
        title: obs && obs.window ? obs.window.title : '',
        elements: obs && Array.isArray(obs.elements) ? obs.elements.length : -1,
        targetMode: obs && obs.targetMode ? obs.targetMode : '',
        numberedTargets: Boolean(obs && obs.numberedTargets),
        sampleElements: obs && Array.isArray(obs.elements) ? obs.elements.slice(0, 3).map((e) => ({
          id: e.id, label: e.numberedLabel, source: e.source,
          clickPoint: e.clickPoint,
        })) : [],
        shot: obs && obs.screenshot ? {
          width: obs.screenshot.width, height: obs.screenshot.height,
          screenX: obs.screenshot.screenX, screenY: obs.screenshot.screenY,
          windowX: obs.screenshot.windowX, windowY: obs.screenshot.windowY,
          exists: fs.existsSync(obs.screenshot.path),
          bytes: fs.existsSync(obs.screenshot.path) ? fs.statSync(obs.screenshot.path).size : 0,
          rawExists: obs.screenshot.rawPath ? fs.existsSync(obs.screenshot.rawPath) : false,
        } : null,
      };
      const focus = await exec.invokeTool('desktop_focus', { window_id: mine.id });
      out.steps.focus = { ok: Boolean(focus && focus.ok), windowTitle: focus && focus.window ? focus.window.title : '' };
    }
    const full = await exec.fullScreenshot();
    out.steps.fullScreenshot = {
      ok: Boolean(full && full.ok), width: full.width, height: full.height,
      screenCount: full.screenCount, method: full.method,
      exists: fs.existsSync(full.path), bytes: fs.statSync(full.path).size,
      foregroundTitle: full.foreground ? (full.foreground.title || '') : '',
    };
    const inv = await exec.invokeTool('desktop_invoke', { element_id: 'e1' });
    const setv = await exec.invokeTool('desktop_set_value', { element_id: 'e1', value: 'x' });
    const badKey = await exec.invokeTool('desktop_key', { keys: 'Ctrl+这不是键' });
    out.steps.semantic = {
      invokeOk: Boolean(inv && inv.ok),
      invokeHasHint: Boolean(inv && /坐标/.test(inv.error || '')),
      setValueOk: Boolean(setv && setv.ok),
      setValueHasHint: Boolean(setv && /desktop_type/.test(setv.error || '')),
      badKeyOk: Boolean(badKey && badKey.ok),
    };
    // 用 xdotool 点击窗口内输入框并用剪贴板粘贴中文+换行，读回 input.value 验证“坐标点击 + 文字输入”链路。
    if (mine) {
      const inp = await win.webContents.executeJavaScript('(() => { const r = document.getElementById("inp").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()').catch(() => null);
      if (inp) {
        const wx = mine.bounds.x + Math.round(inp.x);
        const wy = mine.bounds.y + Math.round(inp.y);
        const click = await exec.invokeTool('desktop_click', { x: wx, y: wy, button: 'left', clicks: 1 });
        await sleep(200);
        const typed = await exec.invokeTool('desktop_type', { text: 'Navi 输入测试 哦金金' });
        await sleep(400);
        const value = await win.webContents.executeJavaScript('document.getElementById("inp").value').catch(() => '');
        out.steps.input = { clickOk: Boolean(click && click.ok), typeOk: Boolean(typed && typed.ok), typeMethod: typed && typed.method, value: String(value || '') };
      }
    }
  } catch (err) {
    out.steps.automationError = String(err && err.message ? err.message : err);
  }
  try { await exec.close(); } catch (_) { /* ignore */ }

  try { win.destroy(); } catch (_) { /* ignore */ }
  process.stdout.write('NAVI_SMOKE_RESULT ' + JSON.stringify(out) + '\n');
  app.exit(0);
}

app.whenReady().then(() => {
  run().catch((err) => {
    process.stdout.write('NAVI_SMOKE_RESULT ' + JSON.stringify({ fatal: String(err && err.stack ? err.stack : err) }) + '\n');
    app.exit(1);
  });
});

// 兜底：15 秒还没跑完直接退出，避免挂住 CI。
setTimeout(() => {
  process.stdout.write('NAVI_SMOKE_RESULT ' + JSON.stringify({ fatal: 'timeout' }) + '\n');
  app.exit(2);
}, 30000).unref();