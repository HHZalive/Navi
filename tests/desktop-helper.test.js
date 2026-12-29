'use strict';

/**
 * Windows 桌面自动化原生层与 helper 实机测试（仅 win32 执行；其他平台跳过）：
 *  - NaviNative.OpaqueBounds：200% / 300% 逻辑像素缩小包围盒识别、全透明返回 -1；
 *  - automation-helper.ps1 真实协议：显式窗口未找到不回退、元素编号跨 observe 单调递增且旧编号失效、
 *    focus 清空观察缓存、真实 WinForms 控件 set_value 读回校验。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DLL = path.join(ROOT, 'src', 'lib', 'NaviNative.dll');
const HELPER = path.join(ROOT, 'src', 'lib', 'automation-helper.ps1');
const PS = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

let passed = 0;
function check(ok, label) {
  assert.ok(ok, label);
  passed += 1;
  console.log('  ✓ ' + label);
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function runOpaqueBounds(buffer, width, height) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-opaque-'));
  try {
    const bufPath = path.join(dir, 'pixels.bgra');
    fs.writeFileSync(bufPath, buffer);
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$null = [System.Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes('${DLL.replace(/'/g, "''")}'))`,
      `$bytes = [System.IO.File]::ReadAllBytes('${bufPath.replace(/'/g, "''")}')`,
      `$r = [NaviInput]::OpaqueBounds($bytes, ${width * 4}, ${width}, ${height})`,
      'Write-Output ($r -join ",")',
    ].join('; ');
    const res = spawnSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    if (res.status !== 0) throw new Error('OpaqueBounds 调用失败：' + (res.stderr || res.stdout || '').trim());
    return String(res.stdout || '').trim().split(/\r?\n/).pop().split(',').map((x) => Number(x.trim()));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeOpaqueRegion(width, height, rect) {
  const stride = width * 4;
  const buf = Buffer.alloc(stride * height);
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    const row = y * stride;
    for (let x = rect.x; x < rect.x + rect.width; x += 1) {
      buf[row + x * 4 + 3] = 255;
    }
  }
  return buf;
}

class HelperClient {
  constructor(resultDir) {
    this.child = spawn(PS, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', HELPER, '-ResultDir', resultDir,
    ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.pending = new Map();
    this.nextId = 1;
    this.lines = [];
    this.stderr = '';
    this.exitInfo = null;
    this.rl = readline.createInterface({ input: this.child.stdout });
    this.rl.on('line', (line) => {
      const text = String(line || '').trim();
      if (!text) return;
      let obj = null;
      try { obj = JSON.parse(text); } catch (_) { this.lines.push(text); return; }
      const id = obj && obj.id != null ? obj.id : null;
      if (id != null && this.pending.has(id)) {
        const p = this.pending.get(id);
        this.pending.delete(id);
        clearTimeout(p.timer);
        p.resolve(obj);
      } else {
        this.lines.push(text);
      }
    });
    this.child.stderr.on('data', (chunk) => { if (this.stderr.length < 4000) this.stderr += chunk.toString('utf8'); });
    this.child.on('exit', (code, signal) => {
      this.exitInfo = { code, signal };
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`helper 提前退出（code=${code}, signal=${signal}）：${this.stderr.slice(-500)}`));
      }
      this.pending.clear();
    });
  }

  request(payload, timeoutMs = 20000) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      if (this.exitInfo) { reject(new Error(`helper 已退出：${JSON.stringify(this.exitInfo)} ${this.stderr.slice(-400)}`)); return; }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`helper 请求超时：${JSON.stringify(payload)} stderr=${this.stderr.slice(-300)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async close() {
    try { await this.request({ cmd: 'quit' }, 3000); } catch (_) { /* ignore */ }
    try { this.rl.close(); } catch (_) { /* ignore */ }
    try { this.child.stdin.end(); } catch (_) { /* ignore */ }
    if (!this.exitInfo) {
      await sleep(150);
      try { this.child.kill(); } catch (_) { /* ignore */ }
    }
  }
}

function startTestForm() {
  const script = [
    'Add-Type -AssemblyName PresentationFramework',
    'Add-Type -AssemblyName PresentationCore',
    'Add-Type -AssemblyName WindowsBase',
    'Add-Type -AssemblyName UIAutomationTypes',
    '$win = New-Object System.Windows.Window',
    "$win.Title = 'Navi Helper Test Window'",
    '$win.Width = 560; $win.Height = 360; $win.Left = 80; $win.Top = 80; $win.Topmost = $true',
    '$panel = New-Object System.Windows.Controls.Canvas',
    '$tb = New-Object System.Windows.Controls.TextBox',
    "$tb.Text = 'initial'; $tb.Width = 260; $tb.Height = 28",
    "[System.Windows.Automation.AutomationProperties]::SetAutomationId($tb, 'testInput')",
    "[System.Windows.Automation.AutomationProperties]::SetName($tb, 'testInput')",
    '[System.Windows.Controls.Canvas]::SetLeft($tb, 20); [System.Windows.Controls.Canvas]::SetTop($tb, 20)',
    '$pw = New-Object System.Windows.Controls.PasswordBox',
    "$pw.Password = 'secret'; $pw.Width = 260; $pw.Height = 28",
    "[System.Windows.Automation.AutomationProperties]::SetAutomationId($pw, 'pwInput')",
    "[System.Windows.Automation.AutomationProperties]::SetName($pw, 'pwInput')",
    '[System.Windows.Controls.Canvas]::SetLeft($pw, 20); [System.Windows.Controls.Canvas]::SetTop($pw, 58)',
    '$btn = New-Object System.Windows.Controls.Button',
    "$btn.Content = 'Test Button'; $btn.Width = 140; $btn.Height = 30",
    "[System.Windows.Automation.AutomationProperties]::SetAutomationId($btn, 'testButton')",
    "[System.Windows.Automation.AutomationProperties]::SetName($btn, 'Test Button')",
    '[System.Windows.Controls.Canvas]::SetLeft($btn, 20); [System.Windows.Controls.Canvas]::SetTop($btn, 100)',
    '$panel.Children.Add($tb) | Out-Null; $panel.Children.Add($pw) | Out-Null; $panel.Children.Add($btn) | Out-Null',
    '$win.Content = $panel',
    'try { [void]$win.ShowDialog() } catch { [Console]::Error.WriteLine($_.Exception.ToString()) }',
  ].join('\n');
  const child = spawn(PS, ['-NoProfile', '-STA', '-Command', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  const holder = { child, stderr: '', stdout: '' };
  child.stderr.on('data', (c) => { if (holder.stderr.length < 4000) holder.stderr += c.toString('utf8'); });
  child.stdout.on('data', (c) => { if (holder.stdout.length < 4000) holder.stdout += c.toString('utf8'); });
  return holder;
}

async function run() {
  console.log('■ 原生 OpaqueBounds（200% / 300% 包围盒）');
  {
    const b200 = makeOpaqueRegion(1000, 800, { x: 0, y: 0, width: 500, height: 400 });
    const r200 = runOpaqueBounds(b200, 1000, 800);
    check(JSON.stringify(r200) === JSON.stringify([0, 0, 499, 399]), '200% 缩小包围盒 500x400 识别正确（不依赖 0.5 下限）');
    const b300 = makeOpaqueRegion(1000, 800, { x: 0, y: 0, width: 334, height: 267 });
    const r300 = runOpaqueBounds(b300, 1000, 800);
    check(JSON.stringify(r300) === JSON.stringify([0, 0, 333, 266]), '300% 缩小包围盒 334x267 识别正确');
    const transparent = runOpaqueBounds(Buffer.alloc(1000 * 800 * 4), 1000, 800);
    check(JSON.stringify(transparent) === JSON.stringify([-1, -1, -1, -1]), 'PrintWindow 全透明位图返回 -1 以触发 CopyFromScreen 回退');
    const shifted = makeOpaqueRegion(1000, 800, { x: 4, y: 6, width: 200, height: 150 });
    const rShift = runOpaqueBounds(shifted, 1000, 800);
    check(JSON.stringify(rShift) === JSON.stringify([4, 6, 203, 155]), '左上角偏移超过 2px 时保留真实包围盒（不误判为可缩放）');
    const faintAlpha = Buffer.alloc(1000 * 800 * 4);
    for (let y = 10; y < 60; y += 1) {
      for (let x = 10; x < 60; x += 1) faintAlpha[(y * 1000 + x) * 4 + 3] = 8;
    }
    check(JSON.stringify(runOpaqueBounds(faintAlpha, 1000, 800)) === JSON.stringify([-1, -1, -1, -1]), '低 alpha 噪点（<16）不视为不透明内容，避免误判可绘制区域');
  }

  // 原始句柄查询不要求标题；对外窗口列表过滤无标题；SelfPid 排除开发态 electron.exe 等自身进程窗口。
  {
    const script = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.Windows.Forms',
      `$null = [System.Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes('${DLL.replace(/'/g, "''")}'))`,
      '$f = New-Object System.Windows.Forms.Form',
      '$f.Text = ""; $f.Width = 260; $f.Height = 120; $f.StartPosition = "Manual"; $f.Left = 40; $f.Top = 40',
      '$f.Show(); [System.Windows.Forms.Application]::DoEvents()',
      '$raw = [NaviInput]::GetWindowInfo([long]$f.Handle)',
      '$find = [NaviInput]::FindWindowById([long]$f.Handle)',
      '$listed = @([NaviInput]::ListWindows($true) | Where-Object { $_.Handle -eq $f.Handle }).Count',
      '[NaviInput]::SelfPid = $PID',
      '$selfListed = @([NaviInput]::ListWindows($false) | Where-Object { $_.Pid -eq $PID }).Count',
      'Write-Output ("raw={0};rawTitle={1};find={2};listed={3};selfListed={4}" -f ($null -ne $raw), ([string]$raw.Title).Length, ($null -ne $find), $listed, $selfListed)',
      '$f.Close()',
    ].join('; ');
    const res = spawnSync(PS, ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8', timeout: 20000, windowsHide: false,
    });
    const out = String(res.stdout || '').trim().split(/\r?\n/).pop() || '';
    check(res.status === 0 && out === 'raw=True;rawTitle=0;find=True;listed=0;selfListed=0', `无标题可见窗口可由原始句柄查询，但不进入对外窗口列表；SelfPid 排除自身进程窗口（${out || (res.stderr || '').trim()}）`);
  }

  if (process.platform !== 'win32') {
    console.log('\n非 Windows 平台：跳过 helper 实机测试。');
    console.log('\n结果：' + passed + ' 通过，0 失败');
    return;
  }

  console.log('■ automation-helper 实机协议与代次失效');
  const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-helper-test-'));
  const form = startTestForm();
  let helper = null;
  try {
    helper = new HelperClient(resultDir);
    const ping = await helper.request({ cmd: 'ping' }, 20000);
    check(ping.ok === true && ping.pong === true, 'helper 启动并完成 DPI 初始化（PMv2）与 ping');

    const missing = await helper.request({ cmd: 'observe', hwnd: 2147480001 }, 15000);
    check(missing.ok === false && missing.error === 'window_not_found', '显式 window_id 未命中直接返回 window_not_found，不回退到其他窗口');
    const missingTitle = await helper.request({ cmd: 'observe', title: 'Navi 不存在的窗口标题 XYZ' }, 15000);
    check(missingTitle.ok === false && missingTitle.error === 'window_not_found', '显式 title 未命中直接返回 window_not_found');

    // 等待测试窗口出现并观察
    let first = null;
    let lastObs = null;
    for (let i = 0; i < 20; i += 1) {
      lastObs = await helper.request({ cmd: 'observe', title: 'Navi Helper Test Window' }, 25000);
      if (lastObs.ok && Array.isArray(lastObs.elements) && lastObs.elements.length > 0) { first = lastObs; break; }
      await sleep(400);
    }
    if (!first || !Array.isArray(first.elements) || first.elements.length === 0) {
      const wins = await helper.request({ cmd: 'windows' }, 10000);
      console.error('DEBUG lastObs=', JSON.stringify(first || lastObs).slice(0, 1500));
      console.error('DEBUG windows=', JSON.stringify((wins.windows || []).map((w) => ({ t: w.title, id: w.id, pid: w.pid }))));
      console.error('DEBUG form stderr=', form.stderr || '(empty)', 'exit=', form.child.exitCode, 'form stdout=', form.stdout || '(empty)');
    }
    check(Boolean(first) && first.ok && Array.isArray(first.elements) && first.elements.length > 0, '观察 WPF 测试窗口并返回可交互元素');
    const firstIds = first.elements.map((e) => Number(String(e.id).replace(/^e/, '')));
    check(firstIds.every((n) => Number.isFinite(n) && n > 0) && firstIds.every((n, i) => i === 0 || n > firstIds[i - 1]), '元素编号严格递增（e1、e2…）');
    const oldId = first.elements[0].id;
    const firstHwnd = first.window.id;
    const editEl = first.elements.find((e) => e.type === 'Edit' && /testInput/.test(`${e.name} ${e.automationId}`))
      || first.elements.find((e) => e.type === 'Edit');
    const pwEl = first.elements.find((e) => e.type === 'Edit' && /pwInput|密码|Password/.test(`${e.name} ${e.automationId}`));
    check(Boolean(editEl), '测试窗体暴露可填写的 Edit 控件');

    const second = await helper.request({ cmd: 'observe', title: 'Navi Helper Test Window' }, 25000);
    check(second.ok === true && second.elements.length > 0, '第二次观察成功');
    const secondIds = second.elements.map((e) => Number(String(e.id).replace(/^e/, '')));
    const maxFirst = Math.max(...firstIds);
    check(secondIds.every((n) => n > maxFirst), '再次 observe 不复用旧编号，生成全新代次');
    const stale = await helper.request({ cmd: 'invoke', elementId: oldId }, 10000);
    check(stale.ok === false && stale.error === 'stale_element_id', '旧代次 element_id 调用被拒绝为 stale_element_id');

    const invoked = await helper.request({ cmd: 'invoke', elementId: second.elements.find((e) => e.type === 'Button').id }, 10000);
    check(invoked.ok === true, '当前代次 Button 可通过 invoke 触发');

    const focused = await helper.request({ cmd: 'focus', hwnd: firstHwnd }, 10000);
    check(focused.ok === true, 'focus 显式窗口成功并清空观察缓存');
    const afterFocus = await helper.request({ cmd: 'invoke', elementId: second.elements[0].id }, 10000);
    check(afterFocus.ok === false && afterFocus.error === 'stale_element_id', 'focus 后旧观察缓存的 element_id 立即失效');

    const third = await helper.request({ cmd: 'observe', title: 'Navi Helper Test Window' }, 25000);
    check(third.ok === true && third.elements.length > 0, 'focus 后可重新观察窗口');
    const thirdEdit = third.elements.find((e) => e.type === 'Edit' && /testInput/.test(`${e.name} ${e.automationId}`))
      || third.elements.find((e) => e.type === 'Edit');
    const setOk = await helper.request({ cmd: 'set_value', elementId: thirdEdit.id, value: 'Navi 文本 123' }, 15000);
    check(setOk.ok === true && setOk.verified === true && setOk.value === 'Navi 文本 123', 'set_value 通过 ValuePattern 填写并读回一致');
    const observeAfterSet = await helper.request({ cmd: 'observe', title: 'Navi Helper Test Window' }, 25000);
    check(observeAfterSet.elements.some((e) => e.type === 'Edit' && String(e.value || '').includes('Navi 文本 123')), '再次观察读回新值，确认控件内容已更新');

    const thirdEditAgain = observeAfterSet.elements.find((e) => e.type === 'Edit' && /testInput/.test(`${e.name} ${e.automationId}`))
      || observeAfterSet.elements.find((e) => e.type === 'Edit');
    const typeRes = await helper.request({ cmd: 'type', elementId: thirdEditAgain.id, text: ' TYPED' }, 20000);
    check(typeRes.ok === true, '带 element_id 的输入先确认控件获得键盘焦点再注入文字');
    const observeAfterType = await helper.request({ cmd: 'observe', title: 'Navi Helper Test Window' }, 25000);
    check(observeAfterType.elements.some((e) => e.type === 'Edit' && String(e.value || '').includes('TYPED')), '键盘注入文字后观察读回新内容');

    // 未给 element_id 时：type/key 默认发给真实前台焦点，显式 hwnd 必须校验并聚焦目标窗口，不再一律拉回旧观察窗口。
    const focusedAfterType = observeAfterType.elements.find((e) => e.type === 'Edit' && /testInput/.test(`${e.name} ${e.automationId}`))
      || observeAfterType.elements.find((e) => e.type === 'Edit');
    let latestObs = observeAfterType;
    if (focusedAfterType) {
      const noEidType = await helper.request({ cmd: 'type', hwnd: firstHwnd, text: ' HWND_OK' }, 20000);
      check(noEidType.ok === true, 'type 无 element_id 时可显式传 window_id/hwnd 聚焦目标窗口输入');
      const keyRes = await helper.request({ cmd: 'key', hwnd: firstHwnd, keys: 'End' }, 10000);
      check(keyRes.ok === true, 'key 可透传显式 window_id/hwnd 并聚焦目标窗口');
      const observeAfterHwnd = await helper.request({ cmd: 'observe', title: 'Navi Helper Test Window' }, 25000);
      latestObs = observeAfterHwnd;
      check(observeAfterHwnd.elements.some((e) => e.type === 'Edit' && String(e.value || '').includes('HWND_OK')), '显式 window_id 输入内容写入目标窗口控件');
      const fgType = await helper.request({ cmd: 'type', text: ' FG_OK' }, 20000);
      check(fgType.ok === true, 'type 未传 element_id/window_id 时直接向当前真实前台焦点输入');
      const badHwndType = await helper.request({ cmd: 'type', hwnd: 2147480001, text: 'X' }, 10000);
      check(badHwndType.ok === false && badHwndType.error === 'window_not_found', 'type 显式传入无效 hwnd 时返回 window_not_found');
      const badHwndKey = await helper.request({ cmd: 'key', hwnd: 2147480001, keys: 'Enter' }, 10000);
      check(badHwndKey.ok === false && badHwndKey.error === 'window_not_found', 'key 显式传入无效 hwnd 时返回 window_not_found');
    }

    if (pwEl) {
      const thirdPw = latestObs.elements.find((e) => e.type === 'Edit' && /pwInput|密码|Password/.test(`${e.name} ${e.automationId}`));
      if (thirdPw) {
        const pwRes = await helper.request({ cmd: 'set_value', elementId: thirdPw.id, value: 'changed' }, 20000);
        check(pwRes.ok === false && (pwRes.error === 'set_value_unverified' || pwRes.error === 'element_readonly') && pwRes.verified !== true, '密码框无法读回真实值时不返回假成功（set_value_unverified / element_readonly）');
      }
    }
  } finally {
    if (helper) await helper.close();
    try { form.child.kill(); } catch (_) { /* ignore */ }
    await sleep(200);
    try { fs.rmSync(resultDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  console.log('\n结果：' + passed + ' 通过，0 失败');
}

run().catch((err) => {
  console.error('\n✗ 失败：' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});