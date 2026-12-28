'use strict';

/**
 * 本地结果核验（observation-diff）单元测试。
 */

const assert = require('assert');
const diffLib = require('../src/lib/observation-diff');

let passed = 0;
function check(ok, label) {
  assert.ok(ok, label);
  passed += 1;
  console.log('  ✓ ' + label);
}

function sample(fillValue) {
  return Buffer.alloc(diffLib.SAMPLE_WIDTH * diffLib.SAMPLE_HEIGHT, fillValue);
}

function state(overrides = {}) {
  return diffLib.buildObservationState({
    scope: 'window',
    window: { id: 1, title: 'a.md - 记事本', isDialog: false, process: 'notepad' },
    foreground: {},
    elements: [
      {
        id: 'e1', type: 'Edit', name: '文件名', value: '', enabled: true, focused: true,
        bounds: { x: 10, y: 20, width: 200, height: 24 },
      },
      {
        id: 'e2', type: 'Button', name: '保存', value: '', enabled: true, focused: false,
        bounds: { x: 220, y: 20, width: 60, height: 24 },
      },
    ],
    imageSample: sample(10),
    imageSize: { width: 800, height: 600 },
    ...overrides,
  });
}

console.log('■ 本地结果核验（窗口/控件/截图像素）');
{
  const bgra = Buffer.from([255, 0, 0, 255]);
  const luma = diffLib.sampleLumaFromBitmap(bgra, 1, 1);
  check(luma && luma.length === 1 && luma[0] === 29, 'BGRA 位图按亮度权重采样');
  const green = diffLib.sampleLumaFromBitmap(Buffer.from([0, 255, 0, 255]), 1, 1);
  check(green && green[0] === 150, '绿色通道按亮度权重计算');
  check(diffLib.sampleLumaFromBitmap(Buffer.alloc(3), 1, 1) === null, '像素长度不匹配时安全返回 null');

  const a = state();
  const b = state({
    elements: [
      {
        id: 'e99', type: 'Edit', name: '文件名', value: '', enabled: true, focused: true,
        bounds: { x: 10, y: 20, width: 200, height: 24 },
      },
      {
        id: 'e100', type: 'Button', name: '保存', value: '', enabled: true, focused: false,
        bounds: { x: 220, y: 20, width: 60, height: 24 },
      },
    ],
  });
  check(a.signature === b.signature, '观察指纹忽略 element_id 变化，只比较窗口/控件语义与图像采样');
  const same = diffLib.diffObservationStates(a, b);
  check(same.compared && !same.changed && same.signals.length === 0, '界面未变化时本地核验判定无变化');
  const noChangeHint = diffLib.buildLocalResultHint(same, { hasMutation: true });
  check(noChangeHint.includes('未检测到') && noChangeHint.includes('不要立刻重复'), '无变化提示要求模型换策略而不是盲重复');
  check(diffLib.buildLocalResultHint(same, { hasMutation: false }) === '', '非动作观察不附带本地结果判定');

  const moved = state({
    window: { id: 1, title: '另存为', isDialog: true, process: 'notepad' },
    elements: [
      {
        id: 'e1', type: 'Edit', name: '文件名', value: 'C:\\Users\\a\\Desktop\\a.md', enabled: true, focused: true,
        bounds: { x: 10, y: 20, width: 200, height: 24 },
      },
      {
        id: 'e2', type: 'Button', name: '保存', value: '', enabled: true, focused: false,
        bounds: { x: 220, y: 20, width: 60, height: 24 },
      },
    ],
    imageSample: (() => {
      const s = sample(10);
      for (let i = 0; i < 120; i += 1) s[i] = 200;
      return s;
    })(),
  });
  const changed = diffLib.diffObservationStates(a, moved);
  const joined = changed.signals.join('\n');
  check(changed.changed && joined.includes('窗口标题已变化') && joined.includes('对话框'), '识别窗口标题与对话框变化');
  check(joined.includes('控件状态变化') && joined.includes('值已变化'), '识别控件值变化并定位控件名');
  check(joined.includes('截图画面发生变化'), '识别截图像素变化并给出采样比例');
  const changedHint = diffLib.buildLocalResultHint(changed, { hasMutation: true });
  check(changedHint.includes('检测到') && changedHint.includes('不能证明目标操作已经成功'), '有变化时只给线索，不宣称操作成功');
  check(changedHint.includes('不要仅为复查重复调用 desktop_observe'), '有变化时提示不要仅为复查再次观察');

  const tiny = sample(10);
  tiny[0] = 13;
  const tinyDiff = diffLib.diffObservationStates(a, state({ imageSample: tiny }));
  check(!tinyDiff.changed, '单个采样点轻微变化不误报为画面变化');
  const singlePixel = sample(10);
  singlePixel[0] = 200;
  const onePxDiff = diffLib.diffObservationStates(a, state({ imageSample: singlePixel }));
  check(!onePxDiff.changed, '低于采样变化比例阈值的变化不误报');

  const first = diffLib.diffObservationStates(null, a);
  check(!first.compared && first.inconclusive, '缺少上一帧时标记无法比较');
  check(diffLib.buildLocalResultHint(first, { hasMutation: true }).includes('缺少上一帧'), '缺少上一帧时如实说明无法比较');
  const scope = diffLib.diffObservationStates(a, state({ scope: 'full', foreground: { title: '桌面', process: 'gnome-shell' } }));
  check(!scope.compared && scope.scopeChanged && diffLib.buildLocalResultHint(scope, { hasMutation: true }).includes('观察范围'), '窗口/全屏切换时不直接比较前后画面');
  const windowSwitched = diffLib.diffObservationStates(a, state({
    window: { id: 2, title: 'b.md - 记事本', isDialog: false, process: 'notepad' },
    imageSample: null,
  }));
  check(windowSwitched.changed && windowSwitched.signals.some((s) => s.includes('目标窗口已切换')), '识别目标窗口切换');
  check(windowSwitched.inconclusive && diffLib.buildLocalResultHint(windowSwitched, { hasMutation: true }).includes('截图像素核验不可用'), '图像不可用但窗口变化时说明核验范围');
  const noImage = diffLib.diffObservationStates(a, state({ imageSample: null }));
  check(!noImage.changed && noImage.inconclusive && diffLib.buildLocalResultHint(noImage, { hasMutation: true }).includes('无法确认画面是否变化'), '图像不可用且状态未变时不断言无变化');
  const sizeChanged = diffLib.diffObservationStates(a, state({
    imageSample: sample(10), imageSize: { width: 1000, height: 700 },
  }));
  check(sizeChanged.changed && sizeChanged.signals.some((s) => s.includes('目标画面尺寸变化')), '识别窗口画面尺寸变化');
}

console.log('\n结果：' + passed + ' 通过，0 失败');