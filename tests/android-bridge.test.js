const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bridgeSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'navi-bridge.js'), 'utf8');

function makeSandbox({ timeoutMs, onPost, noHost = false } = {}) {
  const host = noHost
    ? undefined
    : {
        onmessage: undefined,
        postMessage(msg) {
          if (onPost) onPost(JSON.parse(msg), this);
        },
      };
  const windowObj = {
    NaviHost: host,
    __naviBridgeTimeoutMs: timeoutMs,
    location: { search: '' },
    console,
  };
  const sandbox = {
    window: windowObj,
    document: { documentElement: { setAttribute() {}, removeAttribute() {} } },
    console,
    JSON,
    Object,
    Array,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(bridgeSrc, sandbox, { filename: 'navi-bridge.js' });
  return { window: windowObj, host };
}

async function main() {
  // 1. AndroidX WebMessageListener 官方契约：页面绑定 NaviHost.onmessage，原生通过 onmessage({data}) 回包
  {
    const { window: win, host } = makeSandbox({
      onPost(req, h) {
        queueMicrotask(() => {
          h.onmessage({ data: JSON.stringify({ id: req.id, ok: true, result: { method: req.method } }) });
        });
      },
    });
    assert.equal(typeof host.onmessage, 'function');
    const state = await win.desktopAPI.getState();
    assert.deepEqual(state, { method: 'getState' });
  }

  // 2. ok:false 回包拒绝 Promise；无关 id 与脏 JSON 不影响后续回包分发
  {
    const { window: win, host } = makeSandbox({
      onPost(req, h) {
        queueMicrotask(() => {
          h.onmessage({ data: JSON.stringify({ id: 999999, ok: true, result: 'other' }) });
          h.onmessage({ data: '{bad json' });
          if (req.method === 'closeSettings') {
            h.onmessage({ data: JSON.stringify({ id: req.id, ok: false, error: 'not allowed' }) });
          } else {
            h.onmessage({ data: JSON.stringify({ id: req.id, ok: true, result: 42 }) });
          }
        });
      },
    });
    await assert.rejects(win.desktopAPI.closeSettings(), /not allowed/);
    assert.equal(await win.desktopAPI.getState(), 42);
    assert.equal(typeof host.onmessage, 'function');
  }

  // 3. 原生不回包时超时拒绝并清理 pending，后续有回包的请求仍能正常完成
  {
    const { window: win } = makeSandbox({
      timeoutMs: 40,
      onPost(req, h) {
        if (req.method === 'getState') return; // 模拟原生挂起不回包
        setTimeout(() => {
          h.onmessage({ data: JSON.stringify({ id: req.id, ok: true, result: 'after-timeout' }) });
        }, 5);
      },
    });
    await assert.rejects(win.desktopAPI.getState(), /原生调用超时：getState/);
    assert.equal(await win.desktopAPI.getSettings(), 'after-timeout');
  }

  // 4. 同名附件队列：同批两个同名文件映射到不同沙盒路径，消费完清空不串到下一轮
  {
    const { window: win } = makeSandbox({ onPost() {} });
    win.__naviPicked([
      { name: 'note.txt', path: '/cache/t1/note.txt' },
      { name: 'note.txt', path: '/cache/t2/note.txt' },
    ]);
    assert.equal(win.desktopAPI.getPathForFile({ name: 'note.txt' }), '/cache/t1/note.txt');
    assert.equal(win.desktopAPI.getPathForFile({ name: 'note.txt' }), '/cache/t2/note.txt');
    assert.equal(win.desktopAPI.getPathForFile({ name: 'note.txt' }), '');
    win.__naviPicked({ 'note.txt': '/cache/t3/note.txt' });
    assert.equal(win.desktopAPI.getPathForFile({ name: 'note.txt' }), '/cache/t3/note.txt');
    assert.equal(win.desktopAPI.getPathForFile({ name: 'note.txt' }), '');
  }

  // 5. 无 NaviHost（桌面环境）时保持无操作，不覆盖 window.desktopAPI
  {
    const { window: win } = makeSandbox({ noHost: true });
    assert.equal(win.desktopAPI, undefined);
  }

  console.log('android-bridge.test.js passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
