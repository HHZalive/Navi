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

const SW = 320;
const SH = 180;

function sample(fillValue) {
  return Buffer.alloc(SW * SH, fillValue);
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
    sampleSize: { width: SW, height: SH },
    imageSize: { width: SW, height: SH },
    ...overrides,
  });
}

console.log('■ 本地结果核验（窗口/控件/局部截图像素）');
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
  check(same.compared && !same.changed && same.signals.length === 0, '界面未变化时本地核验不报变化');
  const noChangeHint = diffLib.buildLocalResultHint(same, { hasMutation: true });
  check(noChangeHint.includes('未发现明显画面或窗口状态变化')
    && noChangeHint.includes('不代表操作一定失败')
    && !noChangeHint.includes('点偏')
    && !noChangeHint.includes('动作可能未生效'), '无变化提示改为中性描述，不把无变化归因为点偏/未生效');
  check(diffLib.buildLocalResultHint(same, { hasMutation: false }) === '', '非动作观察不附带本地结果判定');

  const movedSample = sample(10);
  for (let y = 10; y < 22; y += 1) {
    for (let x = 10; x < 16; x += 1) movedSample[y * SW + x] = 200;
  }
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
    imageSample: movedSample,
  });
  const changed = diffLib.diffObservationStates(a, moved);
  const joined = changed.signals.join('\n');
  check(changed.changed && joined.includes('窗口标题已变化') && joined.includes('对话框'), '识别窗口标题与对话框变化');
  check(joined.includes('控件状态变化') && joined.includes('值已变化'), '识别控件值变化并定位控件名');
  check(joined.includes('截图画面发生变化') && joined.includes('局部最大差异'), '识别截图像素变化并给出局部差异');
  const changedHint = diffLib.buildLocalResultHint(changed, { hasMutation: true });
  check(changedHint.includes('检测到') && changedHint.includes('不能证明目标操作已经成功'), '有变化时只给线索，不宣称操作成功');
  check(!changedHint.includes('不要仅为复查重复调用 desktop_observe'), '有变化提示不做指令性复查/换策略要求');

  const singlePixel = sample(10);
  singlePixel[0] = 200;
  const onePxDiff = diffLib.diffObservationStates(a, state({ imageSample: singlePixel }));
  check(!onePxDiff.changed, '单个孤立像素突变不误报为画面变化');

  const tiny = sample(10);
  for (let y = 40; y < 46; y += 1) {
    for (let x = 40; x < 46; x += 1) tiny[y * SW + x] = 180;
  }
  const smallDiff = diffLib.diffObservationStates(a, state({ imageSample: tiny }));
  check(smallDiff.changed && smallDiff.image.changed, '6×6 小控件区域翻转可被局部块差分识别');
  check(smallDiff.image.changedBlocks >= 1 && smallDiff.image.changedBlocks < smallDiff.image.totalBlocks * 0.05, '局部变化只影响少数块而非全图比例阈值');
  check(smallDiff.image.changedBBox && smallDiff.image.changedBBox.width <= 32 && smallDiff.image.changedBBox.height <= 32, '记录变化包围盒面积用于判断局部变化');

  const subtle = sample(10);
  subtle[20 * SW + 20] = 13;
  const subtleDiff = diffLib.diffObservationStates(a, state({ imageSample: subtle }));
  check(!subtleDiff.changed, '亮度轻微抖动不误报为画面变化');

  const zero = sample(0);
  const zeroState = state({ imageSample: zero });
  const checked = sample(0);
  for (let y = 30; y < 38; y += 1) {
    for (let x = 30; x < 38; x += 1) checked[y * SW + x] = 120;
  }
  const zeroDiff = diffLib.diffObservationStates(zeroState, state({ imageSample: checked }));
  check(zeroDiff.changed && zeroDiff.image.maxLocalDiff >= 100, '深色界面上的小复选框勾选同样能识别');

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
    imageSample: sample(10), imageSize: { width: 400, height: 220 },
  }));
  check(sizeChanged.changed && sizeChanged.signals.some((s) => s.includes('目标画面尺寸变化')), '识别窗口画面尺寸变化');
}

console.log('\n结果：' + passed + ' 通过，0 失败');