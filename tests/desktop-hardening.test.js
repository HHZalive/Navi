'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { streamChat } = require('../src/lib/openai');
const { MAX_FILE_BYTES, buildAttachmentPayload } = require('../src/lib/attachments');
const { toolDefinitions, isDesktopTool, normalizeDesktopBatchActions, helperErrorText } = require('../src/lib/automation');

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
    });
  });
}

async function run() {
  // 1. SSE 返回响应头与首个分片后静默挂起，应在空闲超时内以 TIMEOUT 结束而非 ABORTED。
  {
    const { server, baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"前半"}}]}\n\n');
      // 保持连接不关闭、不再发送数据
      req.on('close', () => {});
    });
    const started = Date.now();
    let caught = null;
    try {
      await streamChat({
        baseUrl, model: 'mock', messages: [{ role: 'user', content: 'hi' }], idleTimeoutMs: 250,
      });
    } catch (err) { caught = err; } finally { server.close(); }
    assert(caught, '半开 SSE 应抛出超时错误');
    assert.strictEqual(caught.code, 'TIMEOUT', `期望 TIMEOUT，实际 ${caught.code}: ${caught.message}`);
    assert(Date.now() - started < 3000, '空闲超时未在预期时间内触发');
  }

  // 2. 正常 SSE 流不受影响。
  {
    const { server, baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"正常"}}]}\n\n');
      setTimeout(() => {
        res.write('data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\n');
        res.end('data: [DONE]\n\n');
      }, 50);
    });
    try {
      const result = await streamChat({
        baseUrl, model: 'mock', messages: [{ role: 'user', content: 'hi' }], idleTimeoutMs: 2000,
      });
      assert.strictEqual(result.text, '正常完成');
    } finally { server.close(); }
  }

  // 3. 用户主动取消仍归类为取消（ABORTED），不变成超时错误。
  {
    const { server, baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"部分"}}]}\n\n');
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 60);
    let caught = null;
    try {
      await streamChat({
        baseUrl, model: 'mock', messages: [{ role: 'user', content: 'hi' }], signal: controller.signal, idleTimeoutMs: 5000,
      });
    } catch (err) { caught = err; } finally { server.close(); }
    assert(caught && (caught.code === 'ABORTED' || caught.name === 'AbortError'), `用户取消应抛出取消错误，实际 ${caught && caught.code}`);
  }

  // 4. 非流式响应收到响应头后迟迟不返回完整正文，同样受空闲超时约束。
  {
    const { server, baseUrl } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.flushHeaders();
      res.write('{"choices":');
    });
    let caught = null;
    try {
      await streamChat({
        baseUrl, model: 'mock', messages: [{ role: 'user', content: 'hi' }], idleTimeoutMs: 200,
      });
    } catch (err) { caught = err; } finally { server.close(); }
    assert(caught && caught.code === 'TIMEOUT', `非流式挂起应超时，实际 ${caught && caught.code}`);
  }

  // 5. 附件实际装载复核大小上限，且文本只读取有限前缀。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-attach-limit-'));
    try {
      const bigPath = path.join(dir, 'grown.log');
      fs.writeFileSync(bigPath, 'a');
      fs.truncateSync(bigPath, MAX_FILE_BYTES + 4096);
      const bigResult = await buildAttachmentPayload([bigPath], {});
      assert.strictEqual(bigResult.files.length, 0, '超过 24MB 的文件在装载阶段应被跳过');
      assert(/上限/.test(bigResult.note), `缺少超限说明：${bigResult.note}`);

      const longText = '字'.repeat(120000);
      const textPath = path.join(dir, 'long.txt');
      fs.writeFileSync(textPath, longText, 'utf8');
      const textResult = await buildAttachmentPayload([textPath], {});
      assert.strictEqual(textResult.files.length, 1);
      assert.strictEqual(textResult.files[0].kind, 'text');
      assert(textResult.blocks[0].includes('截断'), '长文本应标记截断');
      assert(textResult.blocks[0].length < 22000, '装载文本长度应受上限约束');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // 6. desktop_batch 工具定义与批量动作校验。
  {
    const defs = toolDefinitions();
    const batchDef = defs.find((d) => d && d.function && d.function.name === 'desktop_batch');
    assert(batchDef, '工具定义应包含 desktop_batch');
    assert(isDesktopTool('desktop_batch'), 'desktop_batch 应识别为桌面工具');
    const ok = normalizeDesktopBatchActions([
      { tool: 'desktop_click', args: { x: 10, y: 20 } },
      { tool: 'desktop_type', text: '你好', element_id: 'e1' },
    ]);
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.actions.length, 2);
    assert.deepStrictEqual(ok.actions[0], { tool: 'desktop_click', args: { x: 10, y: 20 } });
    assert.deepStrictEqual(ok.actions[1], { tool: 'desktop_type', args: { text: '你好', element_id: 'e1' } });
    assert.strictEqual(normalizeDesktopBatchActions([]).ok, false);
    assert.strictEqual(normalizeDesktopBatchActions([{ tool: 'desktop_observe', args: {} }]).ok, false);
    assert.strictEqual(normalizeDesktopBatchActions(Array(9).fill({ tool: 'desktop_key', args: { keys: 'Enter' } })).ok, false);
  }

  // 6b. 桌面自动化新错误码均有中文可操作映射，不把内部错误码裸露给模型。
  {
    const cases = [
      ['focus_failed', /焦点/],
      ['elevation_required', /管理员/],
      ['input_blocked', /拦截/],
      ['point_obstructed', /遮挡/],
      ['set_value_unverified', /未读回确认/],
      ['element_readonly', /只读/],
      ['dpi_init_failed', /DPI/],
      ['window_not_found', /window_id|窗口/],
      ['stale_element_id', /过期/],
      ['set_cursor_failed', /鼠标/],
    ];
    for (const [code, pattern] of cases) {
      const text = helperErrorText(code);
      assert(text !== code && pattern.test(text), `helperErrorText(${code}) 应返回中文说明：${text}`);
    }
  }

  console.log('桌面加固测试通过：7 组');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
