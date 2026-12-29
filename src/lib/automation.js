'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const HELPER_NAME = 'automation-helper.ps1';
const HELPER_SOURCE = path.join(__dirname, HELPER_NAME);
const NATIVE_DLL_NAME = 'NaviNative.dll';
const NATIVE_DLL_SOURCE = path.join(__dirname, NATIVE_DLL_NAME);
const MAX_TYPE_CHARS = 6000;

const DESKTOP_TOOL_NAMES = [
  'desktop_windows',
  'desktop_screenshot',
  'desktop_launch',
  'desktop_observe',
  'desktop_batch',
  'desktop_invoke',
  'desktop_set_value',
  'desktop_click',
  'desktop_move',
  'desktop_type',
  'desktop_key',
  'desktop_scroll',
  'desktop_drag',
  'desktop_focus',
  'desktop_wait',
];

const DESKTOP_BATCH_TOOLS = [
  'desktop_invoke',
  'desktop_set_value',
  'desktop_click',
  'desktop_move',
  'desktop_type',
  'desktop_key',
  'desktop_scroll',
  'desktop_drag',
  'desktop_wait',
];
const MAX_DESKTOP_BATCH_ACTIONS = 8;

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'desktop_windows',
      description: '列出当前所有可见窗口（窗口ID、标题、进程、位置、是否对话框）。需要指定或切换窗口前先调用它。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_screenshot',
      description: '截取覆盖所有显示器的完整虚拟桌面截图（多屏按实际桌面布局拼合成一张全屏图，并返回显示器数量和当前前台窗口）。用户问当前屏幕/桌面/多屏上有什么、需要看所有屏幕时使用。使用这张全屏截图坐标点击时，坐标以全屏截图左上角为原点；操作具体窗口的控件仍优先用 desktop_observe 的语义控件。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_launch',
      description: '启动应用、打开文件或网址，例如 notepad、calc、explorer、文件绝对路径或网址。打开后会自动聚焦新窗口，下一步会返回该窗口的截图和控件观察结果。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '应用名、文件绝对路径或网址' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_observe',
      description: '观察目标窗口并返回最新窗口截图与可交互控件列表（element_id、类型、名称、当前值、支持的操作）。任何桌面操作前先调用它；每批桌面操作结束后客户端也会自动返回新的观察。默认观察当前目标窗口；若目标窗口打开了对话框会自动切换到对话框。需要重新观察或指定窗口时调用。Linux 没有 UIA/AT-SPI 语义树：会在窗口截图上用粉色 1–48 编号标出本地检测到的候选点击目标，并在观察文字里给出“图上编号 → element_id”对照；编号仅在本次观察有效。',
      parameters: {
        type: 'object',
        properties: {
          window_id: { type: 'integer', description: '可选，desktop_windows 返回的窗口 ID' },
          title: { type: 'string', description: '可选，目标窗口标题包含的文字' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_batch',
      description: '首选：一次想好后连续执行 1-8 个不依赖中途新画面的低层桌面动作（推荐 2-8 个）。把同一屏内确定能连续完成的动作按顺序放进 actions 数组，客户端会连续执行并在整批结束后统一截图观察。例如：点击输入框 → 输入文字 → 按键；调用菜单项 → 调用下一项；填写多个输入框 → 调用保存。不要每次只做一个动作就停下来重新观察，除非确实需要看新窗口、菜单、对话框或操作结果。actions 中不支持 desktop_observe / desktop_screenshot / desktop_launch / desktop_focus / desktop_windows，也不要嵌套 desktop_batch。',
      parameters: {
        type: 'object',
        properties: {
          actions: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            description: '按执行顺序排列的低层桌面动作列表',
            items: {
              type: 'object',
              properties: {
                tool: { type: 'string', enum: DESKTOP_BATCH_TOOLS, description: '要执行的低层工具名' },
                args: { type: 'object', description: '该工具的参数对象，与单独调用对应工具时相同，例如 {"element_id":"e3"} 或 {"text":"你好"}' },
              },
              required: ['tool', 'args'],
            },
          },
        },
        required: ['actions'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_invoke',
      description: '语义优先：调用控件（按钮、链接、菜单项、标签页、复选框、单选项、树节点等）的默认动作，不需要移动鼠标。所有可交互控件都应优先用它，不要用坐标点击。element_id 必须来自最新一次窗口观察。在 Linux 上仅支持最新观察中的截图编号目标，会按点击其中央坐标处理；编号只是辅助定位，未标编号或编号框不贴合目标时直接用窗口截图坐标。',
      parameters: {
        type: 'object',
        properties: {
          element_id: { type: 'string', description: '最新窗口观察中的控件编号，例如 e12' },
        },
        required: ['element_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_set_value',
      description: '语义优先：直接设置输入框、文件名框等可编辑控件的值（例如把“文件名”设为完整保存路径），并读回校验。所有表单输入和文件名都优先用它，不要先点击坐标再输入。element_id 来自最新窗口观察。',
      parameters: {
        type: 'object',
        properties: {
          element_id: { type: 'string', description: '最新窗口观察中的控件编号' },
          value: { type: 'string', description: '要填入的完整文字' },
        },
        required: ['element_id', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_click',
      description: '点击窗口上的控件或位置。正常窗口优先传 element_id 点击控件中心；禁止在有可交互控件时用坐标代替按钮/菜单/复选框/标签页的语义操作。在 Linux 上可传最新观察里的截图编号目标 element_id，本地会按图上 1–48 编号映射到真实坐标并点击，截图上的数字本身不是 element_id；编号只是辅助定位，未标编号或编号框不贴合目标时直接用窗口截图坐标。坐标使用最新一次观察返回的截图（窗口截图或 desktop_screenshot 的全屏截图）上的像素坐标（左上角为 0,0），客户端会换算成实际屏幕坐标并先平滑移动光标再点击。',
      parameters: {
        type: 'object',
        properties: {
          element_id: { type: 'string', description: '可选，最新窗口观察中的控件编号' },
          x: { type: 'integer', description: '最新观察截图（窗口或全屏）上的 X 坐标（仅在无 element_id 时使用）' },
          y: { type: 'integer', description: '最新观察截图（窗口或全屏）上的 Y 坐标（仅在无 element_id 时使用）' },
          button: { type: 'string', enum: ['left', 'right', 'middle'], description: '鼠标按键，默认 left' },
          clicks: { type: 'integer', description: '点击次数：1 单击，2 双击，默认 1' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_move',
      description: '把鼠标平滑移动到指定位置（用于触发悬停菜单或提示），坐标使用最新观察截图（窗口或全屏）坐标；也可传 element_id。desktop_click / desktop_drag / desktop_scroll 会自动平滑移动光标，通常无需先调用本工具。',
      parameters: {
        type: 'object',
        properties: {
          element_id: { type: 'string', description: '可选，最新窗口观察中的控件编号' },
          x: { type: 'integer', description: '最新观察截图上的 X 坐标' },
          y: { type: 'integer', description: '最新观察截图上的 Y 坐标' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_type',
      description: '向当前焦点或指定控件输入文字，支持中文、日文、英文、数字、标点和换行。观察里有输入框/编辑区 element_id 时应传入 element_id，让客户端聚焦目标后再输入；Linux 上也可传最新观察里的截图编号目标 element_id，客户端会先点击该编号目标再输入；未传 element_id 时默认向当前真实前台焦点输入，也可用 window_id 显式指定目标窗口；不要在未确认焦点时盲目输入。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要输入的文字，可含换行' },
          element_id: { type: 'string', description: '可选，要聚焦的输入框/编辑区 element_id' },
          window_id: { type: 'integer', description: '可选，desktop_windows 返回的窗口 ID；未传 element_id 时先聚焦该窗口再输入' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_key',
      description: '按一个按键或组合键，例如 Enter、Tab、Esc、Space、Backspace、Delete、方向键、Ctrl+A、Ctrl+S、Ctrl+Shift+S、Ctrl+C、Ctrl+V、Ctrl+Z、Alt+F4、Win+R、F5。默认发给当前前台窗口；可用 window_id 显式指定要聚焦的目标窗口。',
      parameters: {
        type: 'object',
        properties: {
          keys: { type: 'string', description: '按键或组合键，例如 "Enter" 或 "Ctrl+Shift+S"' },
          window_id: { type: 'integer', description: '可选，desktop_windows 返回的窗口 ID；先聚焦该窗口再发送按键' },
        },
        required: ['keys'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_scroll',
      description: '在指定位置滚动鼠标滚轮。可传 element_id 或最新观察截图（窗口或全屏）上的 x、y 位置。',
      parameters: {
        type: 'object',
        properties: {
          element_id: { type: 'string', description: '可选，在该控件位置滚动' },
          x: { type: 'integer', description: '最新观察截图上的 X 坐标' },
          y: { type: 'integer', description: '最新观察截图上的 Y 坐标' },
          direction: { type: 'string', enum: ['up', 'down'], description: '滚动方向' },
          amount: { type: 'integer', description: '滚动格数 1-12，默认 3' },
        },
        required: ['direction'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_drag',
      description: '按住鼠标左键从起点拖到终点，用于拖动滑块、选中文字或拖拽项目。坐标使用最新观察截图（窗口或全屏）的像素坐标。',
      parameters: {
        type: 'object',
        properties: {
          from_x: { type: 'integer', description: '起点 X' },
          from_y: { type: 'integer', description: '起点 Y' },
          to_x: { type: 'integer', description: '终点 X' },
          to_y: { type: 'integer', description: '终点 Y' },
        },
        required: ['from_x', 'from_y', 'to_x', 'to_y'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_focus',
      description: '切换并激活指定窗口，可用 desktop_windows 返回的 window_id 或标题关键词 title。',
      parameters: {
        type: 'object',
        properties: {
          window_id: { type: 'integer', description: '窗口 ID' },
          title: { type: 'string', description: '窗口标题中的关键词' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'desktop_wait',
      description: '等待一段时间，让应用加载、页面跳转、保存对话框或动画完成，然后再依据随后的窗口观察结果继续操作。',
      parameters: {
        type: 'object',
        properties: {
          seconds: { type: 'number', description: '等待秒数，0.2 到 10 秒' },
        },
        required: ['seconds'],
      },
    },
  },
];

function toolDefinitions() {
  return JSON.parse(JSON.stringify(TOOL_DEFINITIONS));
}

function normalizeDesktopBatchActions(rawActions) {
  if (!Array.isArray(rawActions) || rawActions.length === 0) {
    return { ok: false, error: 'desktop_batch 的 actions 必须是非空数组。' };
  }
  if (rawActions.length > MAX_DESKTOP_BATCH_ACTIONS) {
    return { ok: false, error: `desktop_batch 单批最多 ${MAX_DESKTOP_BATCH_ACTIONS} 个动作。` };
  }
  const actions = [];
  for (let i = 0; i < rawActions.length; i += 1) {
    const item = rawActions[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `desktop_batch 第 ${i + 1} 个动作必须是对象。` };
    }
    const tool = String(item.tool || item.action || item.name || '').trim();
    if (!DESKTOP_BATCH_TOOLS.includes(tool)) {
      return { ok: false, error: `desktop_batch 第 ${i + 1} 个动作不支持：${tool || '（空）'}。可用动作：${DESKTOP_BATCH_TOOLS.join('、')}。` };
    }
    let args = {};
    if (item.args && typeof item.args === 'object' && !Array.isArray(item.args)) {
      args = { ...item.args };
    } else {
      for (const key of Object.keys(item)) {
        if (key === 'tool' || key === 'action' || key === 'name' || key === 'args') continue;
        args[key] = item[key];
      }
    }
    actions.push({ tool, args });
  }
  return { ok: true, actions };
}

function isDesktopTool(name) {
  return DESKTOP_TOOL_NAMES.includes(name);
}

function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function toInt(value, fallback = NaN) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Math.round(Number(value));
  return fallback;
}

function ensureHelperInstalled(dataDir) {
  const dir = path.join(dataDir, 'helpers');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, HELPER_NAME);
  try {
    const src = fs.readFileSync(HELPER_SOURCE, 'utf8');
    let current = '';
    try { current = fs.readFileSync(target, 'utf8'); } catch (_) { /* missing */ }
    if (current !== src) {
      fs.writeFileSync(target, src, { encoding: 'utf8', mode: 0o644 });
      // Windows PowerShell 5.1 reads BOM-less scripts using the ANSI code page.
      // The helper is intentionally pure ASCII so its decoding is identical everywhere.
    }
  } catch (err) {
    throw new Error(`无法安装桌面自动化组件：${err.message}`);
  }
  const dllTarget = path.join(dir, NATIVE_DLL_NAME);
  try {
    const srcDll = fs.readFileSync(NATIVE_DLL_SOURCE);
    let curDll = null;
    try { curDll = fs.readFileSync(dllTarget); } catch (_) { /* missing */ }
    if (!curDll || !curDll.equals(srcDll)) fs.writeFileSync(dllTarget, srcDll);
  } catch (err) {
    throw new Error(`无法安装桌面自动化组件：${err.message}`);
  }
  return target;
}

function helperErrorText(raw) {
  const s = String(raw || '').trim();
  if (!s) return '桌面自动化服务返回未知错误。';
  if (s === 'set_cursor_failed') return '无法移动鼠标指针，坐标可能超出屏幕范围或桌面不可交互。';
  if (s === 'window_not_found') return '没有找到匹配的窗口，请调用 desktop_windows 查看当前窗口列表。';
  if (s === 'window_moving') return '目标窗口在观察期间持续移动或缩放，无法保证截图与控件坐标一致；请等窗口稳定后重新观察。';
  if (s === 'no_new_window') return '启动命令已执行，但等待期间没有检测到新窗口；程序可能已在已有窗口中打开，或窗口出现较慢，请用 desktop_windows 查看当前窗口列表。';
  if (s.startsWith('screenshot_save_failed')) return '截图文件写入失败，本次没有可用截图；请检查磁盘空间与截图目录权限后重试。';
  if (s === 'window_offscreen') return '目标窗口当前不在可见屏幕范围内。';
  if (s === 'focus_failed') return '无法将目标窗口切到前台并取得输入焦点，操作已中止；请检查是否有系统弹窗、锁屏或窗口管理器限制，并重新观察窗口。';
  if (s === 'elevation_required') return '目标窗口以管理员身份运行，而 Navi 权限较低，系统会拦截鼠标/键盘注入。请以管理员身份重新启动 Navi，或改用普通权限运行的目标窗口。';
  if (s === 'input_blocked') return '系统拦截了鼠标或键盘输入注入（目标窗口可能以管理员身份运行，或桌面处于安全/锁定状态），操作未生效。';
  if (s === 'point_obstructed') return '目标位置被其他窗口遮挡，无法可靠点击；请先切换到目标窗口或重新观察后再操作。';
  if (s === 'set_value_unverified') return '填写后的内容与目标值不一致，未读回确认，已中止后续操作；请重新观察窗口后再处理。';
  if (s === 'element_readonly') return '该控件当前为只读，不能直接填写。';
  if (s === 'dpi_init_failed') return '屏幕 DPI 感知初始化失败，无法保证坐标精确，已中止桌面自动化。';
  if (s === 'empty_key') return '按键不能为空。';
  if (s.startsWith('unknown_key:')) return `不支持的按键：${s.slice('unknown_key:'.length)}`;
  if (s === 'empty_target') return '启动目标不能为空。';
  if (s === 'bad_screen_metrics') return '无法获取屏幕尺寸。';
  if (s === 'empty_element_id') return 'element_id 不能为空，请使用最新窗口观察中的控件编号。';
  if (s === 'bad_element_id') return 'element_id 格式无效，应为 e1、e2 这样的编号。';
  if (s === 'stale_element_id') return '控件编号已过期：界面已经变化，请根据最新窗口观察结果重新选择 element_id。';
  if (s === 'element_unavailable') return '该控件当前不可用或已经消失，请重新观察窗口。';
  if (s === 'bad_window_size') return '目标窗口尺寸无效，无法截图。';
  return s;
}

class AutomationExecutor {
  constructor({ dataDir, isTestMode = false, logError = () => {} }) {
    this.dataDir = dataDir;
    this.isTestMode = Boolean(isTestMode);
    this.logError = typeof logError === 'function' ? logError : () => {};
    this.resultDir = path.join(dataDir, 'automation');
    this.helperPath = null;
    this.child = null;
    this.buffer = '';
    this.stderrTail = '';
    this.nextId = 1;
    this.pending = new Map();
    this.ready = false;
    this.startPromise = null;
    this.closed = false;
    this.mockCalls = [];
    this.mockShotPath = null;
    this.lastObservation = null;
  }

  _mockWindow() {
    return {
      id: 1001,
      title: 'Mock Notepad',
      process: 'notepad',
      pid: 4321,
      className: 'Notepad',
      isDialog: false,
      bounds: { x: 0, y: 0, width: 640, height: 360 },
      minimized: false,
      foreground: true,
      ownerTitle: '',
    };
  }

  _mockElements() {
    return [
      {
        id: 'e1',
        type: 'Document',
        name: '文本编辑器',
        value: '',
        automationId: '15',
        actions: ['type', 'click'],
        bounds: { x: 10, y: 50, width: 600, height: 240 },
        enabled: true,
        focused: true,
      },
      {
        id: 'e2',
        type: 'Edit',
        name: '文件名:',
        value: '*.txt',
        automationId: '1001',
        actions: ['set_value', 'type', 'click'],
        bounds: { x: 60, y: 300, width: 420, height: 24 },
        enabled: true,
        focused: false,
      },
      {
        id: 'e3',
        type: 'Button',
        name: '保存(S)',
        value: '',
        automationId: '1',
        actions: ['invoke', 'click'],
        bounds: { x: 520, y: 300, width: 90, height: 30 },
        enabled: true,
        focused: false,
      },
    ];
  }

  _mockObservation() {
    return {
      ok: true,
      window: this._mockWindow(),
      screenshot: {
        path: this._ensureMockShot(),
        width: 640,
        height: 360,
        screenX: 0,
        screenY: 0,
        windowX: 0,
        windowY: 0,
        windowWidth: 640,
        windowHeight: 360,
        method: 'mock',
      },
      elements: this._mockElements(),
    };
  }

  async _ensureHelper() {
    if (this.isTestMode) return;
    if (this.ready && this.child && this.child.exitCode === null) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this._startHelper().catch((err) => {
      this.startPromise = null;
      throw err;
    });
    return this.startPromise;
  }

  async _startHelper() {
    ensureHelperInstalled(this.dataDir);
    this.helperPath = path.join(this.dataDir, 'helpers', HELPER_NAME);
    fs.mkdirSync(this.resultDir, { recursive: true });
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      this.helperPath,
      '-ResultDir',
      this.resultDir,
    ];
    const child = spawn('powershell.exe', args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NAVI_SELF_PID: String(process.pid) },
    });
    this.child = child;
    this.buffer = '';
    this.stderrTail = '';
    this.ready = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._onStdout(chunk));
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    child.on('error', (err) => {
      this._failAll(new Error(`桌面自动化服务启动失败：${err.message}`));
    });
    child.on('exit', (code) => {
      const detail = this.stderrTail.trim();
      const message = detail ? `桌面自动化服务已退出（${code}）：${detail.slice(-400)}` : `桌面自动化服务已退出（${code}）。`;
      this._failAll(new Error(message));
      if (this.child === child) {
        this.child = null;
        this.ready = false;
        this.startPromise = null;
      }
    });
    await this._request({ cmd: 'ping' }, 25000);
    this.ready = true;
  }

  _onStdout(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let data;
      try { data = JSON.parse(line); } catch (_) { continue; }
      const id = data && data.id;
      const entry = this.pending.get(id);
      if (!entry) continue;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.resolve(data);
    }
  }

  _failAll(err) {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  _killHelper(err) {
    const child = this.child;
    this._failAll(err || new Error('桌面自动化服务已停止。'));
    this.child = null;
    this.ready = false;
    this.startPromise = null;
    if (child) {
      try { child.stdin.end(); } catch (_) { /* ignore */ }
      try { child.kill(); } catch (_) { /* ignore */ }
    }
  }

  _request(payload, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
      const child = this.child;
      if (!child || child.exitCode !== null || !child.stdin.writable) {
        reject(new Error('桌面自动化服务未运行。'));
        return;
      }
      const id = this.nextId;
      this.nextId += 1;
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error('桌面自动化操作超时。'));
        this._killHelper(new Error('桌面自动化操作超时。'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${asciiJson({ ...payload, id })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`无法向桌面自动化服务发送指令：${err.message}`));
      }
    });
  }

  _ensureMockShot() {
    if (this.mockShotPath && fs.existsSync(this.mockShotPath)) return this.mockShotPath;
    fs.mkdirSync(this.resultDir, { recursive: true });
    this.mockShotPath = path.join(this.resultDir, 'mock-screen.png');
    let png = null;
    try {
      // Tests run inside Electron main, so nativeImage can synthesize a real PNG.
      const { nativeImage } = require('electron');
      const w = 640;
      const h = 360;
      const buf = Buffer.alloc(w * h * 4);
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = 38; buf[i + 1] = 46; buf[i + 2] = 64; buf[i + 3] = 255;
      }
      const img = nativeImage.createFromBitmap(buf, { width: w, height: h });
      png = img.toPNG();
    } catch (_) { /* fall through */ }
    if (!png) {
      png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    }
    fs.writeFileSync(this.mockShotPath, png);
    return this.mockShotPath;
  }

  async listWindows() {
    if (this.isTestMode) {
      await new Promise((r) => setTimeout(r, 5));
      this.mockCalls.push({ cmd: 'windows' });
      return { ok: true, windows: [this._mockWindow()] };
    }
    await this._ensureHelper();
    const res = await this._request({ cmd: 'windows' }, 25000);
    if (!res || !res.ok) throw new Error(helperErrorText(res && res.error ? res.error : '窗口列表获取失败'));
    return res;
  }

  async fullScreenshot() {
    if (this.isTestMode) {
      await new Promise((r) => setTimeout(r, 6));
      this.mockCalls.push({ cmd: 'screenshot' });
      const win = this._mockWindow();
      this.lastObservation = null;
      return {
        ok: true,
        path: this._ensureMockShot(),
        width: 640,
        height: 360,
        virtualX: 0,
        virtualY: 0,
        screenCount: 2,
        foreground: { title: win.title, processName: win.process },
      };
    }
    await this._ensureHelper();
    const res = await this._request({ cmd: 'screenshot' }, 25000);
    if (!res || !res.ok) throw new Error(helperErrorText(res && res.error ? res.error : '全屏截图失败'));
    if (!res.path) throw new Error('全屏截图生成失败。');
    res.screenCount = Math.max(1, Number(res.screenCount) || 1);
    this.lastObservation = null;
    return res;
  }

  async observe(options = {}) {
    if (this.isTestMode) {
      await new Promise((r) => setTimeout(r, 8));
      this.mockCalls.push({ cmd: 'observe', args: JSON.parse(JSON.stringify(options || {})) });
      const obs = this._mockObservation();
      this.lastObservation = obs;
      return obs;
    }
    await this._ensureHelper();
    const payload = { cmd: 'observe' };
    if (options.window_id != null && String(options.window_id).trim() !== '') payload.hwnd = toInt(options.window_id, 0);
    if (options.title != null && String(options.title).trim() !== '') payload.title = String(options.title).trim();
    const res = await this._request(payload, 30000);
    if (!res || !res.ok) {
      throw new Error(helperErrorText(res && res.error ? res.error : '窗口观察失败'));
    }
    if (!res.screenshot || !res.screenshot.path) throw new Error('窗口截图失败。');
    res.elements = Array.isArray(res.elements) ? res.elements : [];
    this.lastObservation = res;
    return res;
  }

  async invokeTool(name, args = {}) {
    if (this.isTestMode) {
      await new Promise((r) => setTimeout(r, 10));
      this.mockCalls.push({ name, args: JSON.parse(JSON.stringify(args || {})) });
      if (name === 'desktop_windows') return { ok: true, windows: [this._mockWindow()] };
      if (name === 'desktop_launch' || name === 'desktop_focus') return { ok: true, window: this._mockWindow() };
      if (name === 'desktop_invoke') return { ok: true, action: 'invoke', target: { type: 'Button', name: '保存(S)' } };
      if (name === 'desktop_set_value' && String(args.value || '') === '__NAVI_TEST_UNVERIFIED__') {
        return { ok: true, verified: false, value: 'mismatch', action: 'type' };
      }
      if (name === 'desktop_set_value') return { ok: true, verified: true, value: String(args.value || ''), action: 'set_value' };
      return { ok: true };
    }
    const cmd = this._buildCommand(name, args || {});
    if (cmd.error) return { ok: false, error: cmd.error };
    await this._ensureHelper();
    const timeout = name === 'desktop_type' ? 60000 : (name === 'desktop_launch' ? 20000 : 25000);
    const res = await this._request(cmd.payload, timeout);
    if (!res || !res.ok) {
      return { ok: false, error: helperErrorText(res && res.error ? res.error : '操作失败') };
    }
    return res;
  }

  async invoke(name, args = {}) {
    return this.invokeTool(name, args);
  }

  _buildXY(args, required) {
    const x = toInt(args.x);
    const y = toInt(args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { error: '坐标 x、y 必须是整数。' };
    return { x, y };
  }

  _buildCommand(name, args) {
    const error = (message) => ({ error: message });
    const elementId = args.element_id == null ? '' : String(args.element_id).trim();
    if (name === 'desktop_screenshot') {
      return { payload: { cmd: 'screenshot' } };
    }
    if (name === 'desktop_observe') {
      const payload = { cmd: 'observe' };
      if (args.window_id != null && String(args.window_id).trim() !== '') payload.hwnd = toInt(args.window_id, 0);
      if (args.title != null && String(args.title).trim() !== '') payload.title = String(args.title).trim();
      return { payload };
    }
    if (name === 'desktop_invoke') {
      if (!elementId) return error('element_id 不能为空。');
      return { payload: { cmd: 'invoke', elementId } };
    }
    if (name === 'desktop_set_value') {
      if (!elementId) return error('element_id 不能为空。');
      const value = args.value == null ? '' : String(args.value);
      if (value.length > 2000) return error('value 过长。');
      return { payload: { cmd: 'set_value', elementId, value } };
    }
    if (name === 'desktop_click') {
      const button = ['left', 'right', 'middle'].includes(args.button) ? args.button : 'left';
      const clicks = Math.min(3, Math.max(1, toInt(args.clicks, 1)));
      if (elementId) return { payload: { cmd: 'click', elementId, button, clicks } };
      const xy = this._buildXY(args);
      if (xy.error) return error(xy.error);
      return { payload: { cmd: 'click', x: xy.x, y: xy.y, button, clicks } };
    }
    if (name === 'desktop_move') {
      if (elementId) return { payload: { cmd: 'move', elementId } };
      const xy = this._buildXY(args);
      if (xy.error) return error(xy.error);
      return { payload: { cmd: 'move', x: xy.x, y: xy.y } };
    }
    if (name === 'desktop_type') {
      const text = args.text == null ? '' : String(args.text);
      if (!text) return error('text 不能为空。');
      if (text.length > MAX_TYPE_CHARS) return error(`一次输入的文字过长，请控制在 ${MAX_TYPE_CHARS} 字以内。`);
      const payload = { cmd: 'type', text };
      if (elementId) payload.elementId = elementId;
      if (args.window_id != null && String(args.window_id).trim() !== '') {
        const hwnd = toInt(args.window_id, 0);
        if (!(hwnd > 0)) return error('window_id 必须是正整数。');
        if (!elementId) payload.hwnd = hwnd;
      }
      return { payload };
    }
    if (name === 'desktop_key') {
      const keys = String(args.keys || '').trim();
      if (!keys) return error('keys 不能为空。');
      if (keys.length > 60) return error('keys 过长。');
      const payload = { cmd: 'key', keys };
      if (args.window_id != null && String(args.window_id).trim() !== '') {
        const hwnd = toInt(args.window_id, 0);
        if (!(hwnd > 0)) return error('window_id 必须是正整数。');
        payload.hwnd = hwnd;
      }
      return { payload };
    }
    if (name === 'desktop_scroll') {
      const direction = args.direction === 'up' ? 'up' : 'down';
      const amount = Math.min(12, Math.max(1, toInt(args.amount, 3)));
      const delta = direction === 'up' ? amount * 120 : -amount * 120;
      if (elementId) return { payload: { cmd: 'scroll', elementId, delta } };
      const xy = this._buildXY(args);
      if (xy.error) return error(xy.error);
      return { payload: { cmd: 'scroll', x: xy.x, y: xy.y, delta } };
    }
    if (name === 'desktop_drag') {
      const fromX = toInt(args.from_x);
      const fromY = toInt(args.from_y);
      const toX = toInt(args.to_x);
      const toY = toInt(args.to_y);
      if (![fromX, fromY, toX, toY].every(Number.isFinite)) return error('拖拽坐标必须是整数。');
      return { payload: { cmd: 'drag', fromX, fromY, toX, toY, durationMs: 360 } };
    }
    if (name === 'desktop_launch') {
      const target = String(args.target || '').trim();
      if (!target) return error('target 不能为空。');
      if (target.length > 2000) return error('target 过长。');
      return { payload: { cmd: 'launch', target } };
    }
    if (name === 'desktop_focus') {
      const payload = { cmd: 'focus' };
      if (args.window_id != null && String(args.window_id).trim() !== '') payload.hwnd = toInt(args.window_id, 0);
      if (args.title != null && String(args.title).trim() !== '') payload.title = String(args.title).trim();
      if (!payload.hwnd && !payload.title) return error('window_id 或 title 至少提供一个。');
      return { payload };
    }
    return error(`未知的桌面工具：${name}`);
  }

  async close() {
    this.closed = true;
    const child = this.child;
    if (!child) return;
    if (child.exitCode === null) {
      try {
        await this._request({ cmd: 'quit' }, 1500);
      } catch (_) { /* ignore */ }
    }
    await new Promise((resolve) => {
      if (child.exitCode !== null) { resolve(); return; }
      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) { /* ignore */ }
        resolve();
      }, 1200);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    if (this.child === child) {
      this.child = null;
      this.ready = false;
      this.startPromise = null;
    }
    try {
      const shots = fs.readdirSync(this.resultDir)
        .filter((name) => /^screen-.*\.png$/i.test(name))
        .map((name) => {
          const full = path.join(this.resultDir, name);
          try { return { full, mtime: fs.statSync(full).mtimeMs }; } catch (_) { return { full, mtime: 0 }; }
        })
        .sort((a, b) => b.mtime - a.mtime);
      for (const item of shots.slice(1)) {
        try { fs.unlinkSync(item.full); } catch (_) { /* ignore */ }
      }
    } catch (_) { /* ignore */ }
  }
}

module.exports = {
  AUTOMATION_HELPER_SOURCE: HELPER_SOURCE,
  AUTOMATION_NATIVE_DLL_SOURCE: NATIVE_DLL_SOURCE,
  DESKTOP_TOOL_NAMES,
  DESKTOP_BATCH_TOOLS,
  MAX_DESKTOP_BATCH_ACTIONS,
  TOOL_DEFINITIONS,
  AutomationExecutor,
  asciiJson,
  ensureHelperInstalled,
  helperErrorText,
  isDesktopTool,
  normalizeDesktopBatchActions,
  toolDefinitions,
};