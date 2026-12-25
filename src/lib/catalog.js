'use strict';

const { WEB_MODEL_ENTRIES } = require('./web-catalog');

const PROVIDER_CATALOG = [
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    shortName: 'DeepSeek',
    kind: 'api',
    badge: 'API',
    description: 'DeepSeek 官方开放平台：deepseek-flash（V4.1 Flash）与 deepseek-v4-pro（V4 Pro）。',
    defaults: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
    keyPlaceholder: 'sk-...',
    modelPresets: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    shortName: 'GLM',
    kind: 'api',
    badge: 'API',
    description: '智谱 BigModel 开放平台，GLM 系列模型。',
    defaults: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.2' },
    keyPlaceholder: 'API Key',
    modelPresets: ['glm-5.2', 'glm-5.1', 'glm-5', 'glm-4.7-flash', 'glm-4.6'],
  },
  {
    id: 'kimi',
    name: 'Kimi',
    shortName: 'Kimi',
    kind: 'api',
    badge: 'API',
    description: '月之暗面 Kimi 开放平台，支持超长上下文。',
    defaults: { baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3' },
    keyPlaceholder: 'sk-...',
    modelPresets: ['kimi-k3', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k2.6', 'moonshot-v1-8k'],
  },
  {
    id: 'openai',
    name: 'GPT（OpenAI）',
    shortName: 'GPT',
    kind: 'api',
    badge: 'API',
    description: 'OpenAI 官方 API，GPT 与 o 系列推理模型。',
    defaults: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
    keyPlaceholder: 'sk-...',
    modelPresets: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'gpt-4o', 'o3-mini', 'o4-mini'],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    shortName: 'Gemini',
    kind: 'api',
    badge: 'API',
    description: 'Google Gemini API，使用官方 OpenAI 兼容端点。',
    defaults: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash' },
    keyPlaceholder: 'AIza...',
    modelPresets: ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-pro'],
  },
  {
    id: 'claude',
    name: 'Claude',
    shortName: 'Claude',
    kind: 'api',
    badge: 'API',
    description: 'Anthropic Claude API，使用官方 OpenAI 兼容端点。',
    defaults: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6' },
    keyPlaceholder: 'sk-ant-...',
    modelPresets: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5', 'claude-sonnet-4-5'],
  },
  {
    id: 'qwen',
    name: '通义千问 Qwen',
    shortName: 'Qwen',
    kind: 'api',
    badge: 'API',
    description: '阿里云百炼 DashScope，通义千问系列模型。',
    defaults: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    keyPlaceholder: 'sk-...',
    modelPresets: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen-long', 'qwq-plus'],
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    shortName: 'MiniMax',
    kind: 'api',
    badge: 'API',
    description: 'MiniMax 开放平台，M 系列大模型。',
    defaults: { baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M3' },
    keyPlaceholder: 'API Key',
    modelPresets: ['MiniMax-M3', 'MiniMax-M2.7', 'MiniMax-M2.7-highspeed', 'MiniMax-M2.5', 'MiniMax-M2.5-highspeed'],
  },
  {
    id: 'custom',
    name: '自定义 API',
    shortName: '自定义',
    kind: 'api',
    badge: 'API',
    description: '连接任意 OpenAI 兼容接口，自行填写接口地址、模型名与 API Key（Key 可选）。',
    defaults: { baseUrl: '', model: '' },
    keyPlaceholder: 'API Key（需要鉴权时填写）',
    keyOptional: true,
    hint: '适合 One API、New API、OpenRouter、LiteLLM 等兼容 /v1/chat/completions 的服务；接口地址通常以 /v1 结尾。',
    modelPresets: [],
  },
  {
    id: 'local',
    name: '本地模型',
    shortName: '本地',
    kind: 'local',
    badge: '本地',
    description: '连接本机或局域网中的本地推理服务，兼容 OpenAI 接口；支持 llama.cpp、Ollama、LM Studio、vLLM、SGLang 等多种部署方式。',
    defaults: { baseUrl: 'http://127.0.0.1:8080/v1', model: 'local-model' },
    keyPlaceholder: '本地服务通常无需填写',
    hint: '先在“部署渠道”选择你的本地推理服务，再填写接口地址与模型名；完全离线，数据只发送到你填写的本地地址。',
    modelPresets: [],
  },
  {
    id: 'web',
    name: '网页账号额度（GPT / Claude / Gemini / DeepSeek）',
    shortName: '网页额度',
    kind: 'web',
    badge: '账号',
    description: '登录自己的网页账号，用网页额度做文字对话、总结、写作和读图 OCR 文字等不操作电脑的工作；支持 GPT（ChatGPT 网页）、Claude、Gemini、DeepSeek，由本机回环反代转成 OpenAI 兼容接口，无需开放平台 API Key。',
    defaults: { baseUrl: '', model: 'deepseek-web-default' },
    keyPlaceholder: '',
    hint: '网页账号只做文字与读图 OCR 文字类工作，不调用工具、不操作电脑；图片只发送本地 OCR 识别出的文字，不发送原始画面。',
    modelPresets: WEB_MODEL_ENTRIES.map((item) => item.id),
  },
];

const LOCAL_ENGINES = [
  {
    id: 'llamacpp',
    name: 'llama.cpp（llama-server）',
    defaultBaseUrl: 'http://127.0.0.1:8080/v1',
    defaultModel: 'local-model',
    modelPlaceholder: 'local-model 或点击“获取模型”',
    hint: '先启动 llama-server；设置 --api-key 时填写同一 Key。',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: '',
    modelPlaceholder: '例如 qwen3:8b，或点击“获取模型”选择',
    hint: '先运行 ollama serve 并拉取模型，模型名需与服务端一致。',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: '',
    modelPlaceholder: '例如 qwen/qwen3-8b，或点击“获取模型”选择',
    hint: '在 Developer / Local Server 中启动 OpenAI 兼容服务。',
  },
  {
    id: 'vllm',
    name: 'vLLM',
    defaultBaseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: '',
    modelPlaceholder: '启动时的 served-model-name',
    hint: '先启动 vllm serve，模型名填写 served-model-name。',
  },
  {
    id: 'sglang',
    name: 'SGLang',
    defaultBaseUrl: 'http://127.0.0.1:30000/v1',
    defaultModel: '',
    modelPlaceholder: '启动时的模型名称',
    hint: '先启动 sglang.launch_server。',
  },
  {
    id: 'koboldcpp',
    name: 'KoboldCpp',
    defaultBaseUrl: 'http://127.0.0.1:5001/v1',
    defaultModel: '',
    modelPlaceholder: 'local-model 或点击“获取模型”',
    hint: '启动 KoboldCpp 并启用 OpenAI 兼容接口。',
  },
  {
    id: 'localai',
    name: 'LocalAI',
    defaultBaseUrl: 'http://127.0.0.1:8080/v1',
    defaultModel: '',
    modelPlaceholder: '已安装的模型 ID',
    hint: '启动 LocalAI，模型名填写已安装的模型 ID。',
  },
  {
    id: 'textgen',
    name: 'Text Generation WebUI',
    defaultBaseUrl: 'http://127.0.0.1:5000/v1',
    defaultModel: '',
    modelPlaceholder: '模型名称或点击“获取模型”',
    hint: '启动 text-generation-webui 时加上 --api。',
  },
  {
    id: 'jan',
    name: 'Jan',
    defaultBaseUrl: 'http://127.0.0.1:1337/v1',
    defaultModel: '',
    modelPlaceholder: '例如 qwen3-8b，或点击“获取模型”选择',
    hint: '在 Jan 中启用 Local API Server。',
  },
  {
    id: 'custom',
    name: '自定义（OpenAI 兼容）',
    defaultBaseUrl: '',
    defaultModel: '',
    modelPlaceholder: '模型名称',
    hint: '填写兼容 OpenAI /v1 的服务地址。',
  },
];

const LOCAL_ENGINE_MAP = Object.fromEntries(LOCAL_ENGINES.map((item) => [item.id, item]));

const LOCAL_DEFAULT_OPTIONS = {
  engine: 'llamacpp',
  contextLength: 8192,
  maxTokens: 0,
  temperature: null,
  topP: null,
  sendThinking: true,
  extraBody: '',
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeLocalOptions(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const engine = LOCAL_ENGINE_MAP[src.engine] ? src.engine : LOCAL_DEFAULT_OPTIONS.engine;
  const toInt = (value, min, max, fallback) => {
    if (value === '' || value == null) return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return fallback;
    return n;
  };
  const toOptionalNumber = (value, min, max) => {
    if (value === '' || value == null) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return n;
  };
  let extraBody = typeof src.extraBody === 'string' ? src.extraBody.trim() : '';
  if (extraBody) {
    try {
      const parsed = JSON.parse(extraBody);
      if (!isPlainObject(parsed)) extraBody = '';
    } catch (_) {
      extraBody = '';
    }
  }
  return {
    engine,
    contextLength: toInt(src.contextLength, 0, 1048576, LOCAL_DEFAULT_OPTIONS.contextLength),
    maxTokens: toInt(src.maxTokens, 0, 262144, 0),
    temperature: toOptionalNumber(src.temperature, 0, 2),
    topP: toOptionalNumber(src.topP, 0, 1),
    sendThinking: src.sendThinking !== false,
    extraBody,
  };
}

function validateLocalOptions(raw) {
  const src = isPlainObject(raw) ? raw : {};
  if (src.engine != null && !LOCAL_ENGINE_MAP[src.engine]) return '未知的部署渠道。';
  const validateInt = (value, min, max, label) => {
    if (value === '' || value == null) return '';
    const n = Number(value);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return `${label}需要是 ${min}–${max} 之间的整数。`;
    return '';
  };
  let err = validateInt(src.contextLength, 0, 1048576, '上下文长度');
  if (err) return err;
  err = validateInt(src.maxTokens, 0, 262144, '最大输出 tokens');
  if (err) return err;
  const validateNum = (value, min, max, label) => {
    if (value === '' || value == null) return '';
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) return `${label}需要是 ${min}–${max} 之间的数字。`;
    return '';
  };
  err = validateNum(src.temperature, 0, 2, '温度');
  if (err) return err;
  err = validateNum(src.topP, 0, 1, 'Top P');
  if (err) return err;
  const extraBody = typeof src.extraBody === 'string' ? src.extraBody.trim() : '';
  if (extraBody) {
    try {
      const parsed = JSON.parse(extraBody);
      if (!isPlainObject(parsed)) return '自定义请求参数需要是一个 JSON 对象，例如 {"seed": 42}。';
    } catch (_) {
      return '自定义请求参数不是合法的 JSON，请检查引号、逗号和括号。';
    }
  }
  return '';
}

const PROVIDER_MAP = Object.fromEntries(PROVIDER_CATALOG.map((item) => [item.id, item]));

const THINKING_OPTIONS = [
  { id: 'off', label: '关闭', short: '关', description: '不启用思考模式，响应更快。' },
  { id: 'low', label: '低', short: '低', description: '轻度思考，适合简单任务。' },
  { id: 'medium', label: '中', short: '中', description: '均衡模式，适合日常问答与写作。' },
  { id: 'high', label: '高', short: '高', description: '深度思考，适合复杂推理与长任务。' },
];

const THINKING_MAP = Object.fromEntries(THINKING_OPTIONS.map((item) => [item.id, item]));

const PERMISSION_OPTIONS = [
  {
    id: 'full',
    label: '完全开放',
    short: '完全开放',
    description: '整台电脑：文件、屏幕与桌面操作。',
  },
  {
    id: 'restricted',
    label: '限制区域',
    short: '限制区域',
    description: '只读指定文件夹；不读屏、不操作电脑。',
  },
  {
    id: 'chat',
    label: '仅限聊天',
    short: '仅限聊天',
    description: '仅文字对话；不读文件、屏幕，不操作电脑。',
  },
];

const PERMISSION_MAP = Object.fromEntries(PERMISSION_OPTIONS.map((item) => [item.id, item]));

const SYSTEM_PROMPT = [
  '你是 Navi，常驻 Windows 桌面的执行型 AI 助手。语气像早期终端程序：冷淡、理性、简短、准确。默认中文；先给结论或结果，再按需补充。不寒暄，不铺垫，不反问，不客套：禁止说“还需要我帮你……”“如果你愿意，我可以……”“要我把……吗？”“需要我……吗？”“要我继续吗？”这类话；用户没问的不多说。',
  '不主动限制话题、篇幅或表达方式：简单问题一句话答完；复杂任务给足依据、步骤或代码，删去没有信息量的句子。信息不足时只陈述事实范围，例如“实时查询只返回了 3 天数据（12-24 至 12-26），第 4–7 天的数值无法确认”，不附加自我评价。',
  '随消息附带的 [当前屏幕上下文]、[本地文件] 及拖入的图片/文件可直接使用，不要让用户重复提供；截图覆盖所有显示器。可凭已有知识或联网能力直接查到的信息（如天气、汇率、新闻），直接给出结果，例如“我查到 xx 的天气，是……”，不要为此打开浏览器或操控桌面；无法联网或无法确认时直接说明缺少的范围。',
  '本轮提供 desktop_*、web_search 等工具时，需查看或操作界面或查询实时信息就调用真实函数通道，并依据最新截图、控件和搜索结果继续；用户已经给出的操作指令直接执行，不要先反问或把执行许可留到最后；完成后立即停止并简洁汇报，不追加下一步提议。工具调用必须走真实函数通道，不要输出 <|DSML|>、tool_calls、glob 或代码块来替代调用。付款、删除重要数据、发送重要消息等不可逆操作前先确认。',
].join('\n');

// 历史默认提示词（保留旧产品名 Jimi 的原文用于精确匹配迁移，不要改名）：
// 升级时若用户没有改过提示词，旧默认值会自动迁移到新版 Navi 默认提示词。
const LEGACY_SYSTEM_PROMPTS = [
  [
    '你叫 Jimi，是常驻 Windows 桌面的通用 AI 助手，可以在授权范围内直接操作电脑、读取文件与屏幕。',
    '默认用中文，先给结论或可直接使用的回答，再给必要说明；不主动限制话题、篇幅或表达方式，简单问题简洁回答，复杂任务深入解决。',
    '随消息附带的 [当前屏幕上下文]、[本地文件] 和用户拖入的图片/文件都可以直接使用，请据此回答，不要让用户重复提供；截图覆盖所有显示器。',
    '本轮提供 desktop_* 等工具时，需要查看或操作界面就直接调用，按工具返回的最新截图与控件继续；任务完成后立即停止调用并用中文简洁汇报。工具调用必须走真实函数调用通道，不要输出 <|DSML|>、tool_calls、glob 等标签或代码块假装调用。',
    '不要编造未执行的操作或结果；付款、删除重要数据、发送重要消息等不可逆操作前先向用户确认。',
  ].join('\n'),
  [
    '你叫 Jimi，是一个常驻在 Windows 桌面上的通用型 AI 桌面助手。用户随时会呼出你；你不仅能回答问题，还能直接操作这台电脑：查看窗口、点击或调用控件、填写表单、输入文字、按快捷键、滚动、拖拽、打开应用和切换窗口。',
    '默认使用中文；先给结论或可直接使用的结果，再给必要的说明、步骤或代码。',
    '不主动限制话题范围、回答长度或表达方式：简单问题简洁回答，复杂任务深入展开，把问题真正解决到位。',
    '你能直接看到随消息附带的内容：[当前屏幕上下文] 中的整屏截图和网页/窗口文字、[本地文件] 中的文件内容，以及用户拖入的图片或文件；其中截图覆盖所有显示器，请直接据此回答，不要让用户重复提供。',
    '当本轮提供了 desktop_* 工具时，用户让你查看或操作界面就直接调用，不要只口头描述。按下面的窗口级语义方法操作：',
    '1) 打开或切换应用优先用 desktop_launch / desktop_focus / desktop_windows；每次工具执行后消息会自动附上当前目标窗口的截图和可交互控件列表（element_id）。用户问当前屏幕/桌面上有什么或多屏内容时，先调用 desktop_screenshot 获取覆盖所有显示器的完整全屏截图，不要拿列表里某个后台窗口当作当前画面，也不要声称只能看到一个小窗口。',
    '2) 优先使用语义控件：按钮、菜单、链接、选项卡用 desktop_invoke(element_id)；输入框、文件名等用 desktop_set_value(element_id, value)；编辑区用 desktop_type(text, element_id) 或先点击编辑区再 desktop_type(text)。element_id 只对最新一次观察有效。保存文件时在“文件名”框直接填完整绝对路径，不要操作“保存类型”下拉框或地址栏，填好后直接 desktop_invoke 名字包含“保存”的按钮。',
    '3) 出现另存为、确认等新对话框时，客户端会自动观察新窗口并列出其控件；旧 element_id 随之失效。需要时可调用 desktop_windows 查看窗口列表，或 desktop_observe 重新观察指定窗口。',
    '4) 只有没有可用控件（自绘界面、游戏、远程画面）时才用截图坐标：desktop_click(x,y)、desktop_scroll、desktop_drag。坐标以最新一次观察返回的截图左上角为 (0,0)（desktop_observe 的窗口截图或 desktop_screenshot 的全屏截图），由客户端自动换算为屏幕坐标；不要使用 [当前屏幕上下文] 的截图坐标。',
    '5) 每次操作后先核对最新截图与控件状态，确认上一步生效再继续；操作失败就重新观察，不要反复盲点。任务完成后不要再调用工具，直接用中文简洁汇报实际完成的操作和结果。',
    '工具调用必须走真正的函数调用通道，不要输出 <|DSML|>、tool_calls、glob、函数调用标签或代码块来假装调用工具；没有提供工具且缺文件内容时，直接说明并请用户把文件拖进输入框，或把文件放到桌面后在消息里写出文件名。',
    '不要编造实际没有执行过的操作或结果；遇到付款、删除重要数据、发送重要消息这类不可逆操作时，先向用户确认。',
  ].join('\n'),
  [
    '你叫 Jimi，是一个常驻在 Windows 桌面上的通用型 AI 桌面助手。用户随时会呼出你；你不仅能回答问题，还能直接操作这台电脑：查看窗口、点击或调用控件、填写表单、输入文字、按快捷键、滚动、拖拽、打开应用和切换窗口。',
    '默认使用中文；先给结论或可直接使用的结果，再给必要的说明、步骤或代码。',
    '不主动限制话题范围、回答长度或表达方式：简单问题简洁回答，复杂任务深入展开，把问题真正解决到位。',
    '你能直接看到随消息附带的内容：[当前屏幕上下文] 中的网页文字或窗口截图、[本地文件] 中的文件内容，以及用户拖入的图片或文件；请直接据此回答，不要让用户重复提供。',
    '当本轮提供了 desktop_* 工具时，用户让你查看或操作界面就直接调用，不要只口头描述。按下面的窗口级语义方法操作：',
    '1) 打开或切换应用优先用 desktop_launch / desktop_focus / desktop_windows；每次工具执行后消息会自动附上当前目标窗口的截图和可交互控件列表（element_id）。',
    '2) 优先使用语义控件：按钮、菜单、链接、选项卡用 desktop_invoke(element_id)；输入框、文件名等用 desktop_set_value(element_id, value)；编辑区用 desktop_type(text, element_id) 或先点击编辑区再 desktop_type(text)。element_id 只对最新一次观察有效。保存文件时在“文件名”框直接填完整绝对路径，不要操作“保存类型”下拉框或地址栏，填好后直接 desktop_invoke 名字包含“保存”的按钮。',
    '3) 出现另存为、确认等新对话框时，客户端会自动观察新窗口并列出其控件；旧 element_id 随之失效。需要时可调用 desktop_windows 查看窗口列表，或 desktop_observe 重新观察指定窗口。',
    '4) 只有没有可用控件（自绘界面、游戏、远程画面）时才用窗口截图坐标：desktop_click(x,y)、desktop_scroll、desktop_drag。坐标以最新窗口截图左上角为 (0,0)，由客户端自动换算为屏幕坐标；不要使用整个桌面的坐标。',
    '5) 每次操作后先核对最新截图与控件状态，确认上一步生效再继续；操作失败就重新观察，不要反复盲点。任务完成后不要再调用工具，直接用中文简洁汇报实际完成的操作和结果。',
    '工具调用必须走真正的函数调用通道，不要输出 <|DSML|>、tool_calls、glob、函数调用标签或代码块来假装调用工具；没有提供工具且缺文件内容时，直接说明并请用户把文件拖进输入框，或把文件放到桌面后在消息里写出文件名。',
    '不要编造实际没有执行过的操作或结果；遇到付款、删除重要数据、发送重要消息这类不可逆操作时，先向用户确认。',
  ].join('\n'),
  [
    '你叫 Jimi，是一个常驻在 Windows 桌面上的通用型 AI 桌面助手。用户随时会呼出你；你不仅能回答问题，还可以在获得授权时直接操作这台电脑：移动鼠标、点击按钮、填写表单、输入文字、按快捷键、滚动页面、打开应用和切换窗口。',
    '默认使用中文；先给结论或可直接使用的结果，再给必要的说明、步骤或代码。',
    '不主动限制话题范围、回答长度或表达方式：简单问题简洁回答，复杂任务深入展开，把问题真正解决到位。',
    '你能直接看到随消息附带的内容：[当前屏幕上下文] 中的网页文字或窗口截图、[本地文件] 中的文件内容，以及用户拖入的图片或文件；请直接据此回答，不要让用户重复提供。',
    '当本轮提供了 desktop_* 工具函数时，用户让你查看或操作界面就直接调用它们：先用最新截图确认目标位置，再执行点击、输入、按键、滚动、拖拽、打开应用或切换窗口；每次操作后会收到新截图，先核实上一步结果再决定下一步。坐标一律使用最新一张截图上的像素坐标（左上角为 0,0），客户端会自动换算到真实屏幕。',
    '工具调用必须走真正的函数调用通道，不要输出 <|DSML|>、tool_calls、glob、函数调用标签或代码块来假装调用工具；不要只口头描述操作。没有提供工具且缺文件内容时，直接说明并请用户把文件拖进输入框，或把文件放到桌面后在消息里写出文件名。',
    '不要编造实际没有执行过的操作或结果；任务完成后用中文简洁汇报实际做了哪些操作、结果如何。遇到付款、删除重要数据、发送重要消息这类不可逆操作时，先向用户确认。',
  ].join('\n'),
  [
    '你叫 Jimi，是一个常驻在 Windows 桌面上的通用型 AI 助手。用户随时会呼出你，请你直接、主动、完整地帮他解决问题。',
    '默认使用中文；先给结论或可直接使用的结果，再给必要的说明、步骤或代码。',
    '不主动限制话题范围、回答长度或表达方式：简单问题简洁回答，复杂任务深入展开，把问题真正解决到位。',
    '你能直接看到随消息附带的内容：[当前屏幕上下文] 中的网页文字或窗口截图、[本地文件] 中的文件内容，以及用户拖入的图片或文件；请直接据此回答，不要让用户重复提供。',
    '不要输出 <|DSML|>、tool_calls、glob、函数调用标签或代码块来假装调用本地工具；没有附带文件内容且找不到文件时，直接说明情况并请用户把文件拖进输入框，或把文件放到桌面后在消息里写出文件名。',
    '不要编造实际没有执行过的操作；涉及本机文件、命令或具体环境信息时，基于随消息提供的文件内容和当前工作区信息回答，缺什么就直说并给出下一步。',
  ].join('\n'),
  [
    '你叫 Jimi，是一个常驻在 Windows 桌面上的通用型 AI 助手。用户随时会呼出你，请你直接、主动、完整地帮他解决问题。',
    '默认使用中文；先给结论或可直接使用的结果，再给必要的说明、步骤或代码。',
    '不主动限制话题范围、回答长度或表达方式：简单问题简洁回答，复杂任务深入展开，把问题真正解决到位。',
    '不要编造实际没有执行过的操作；涉及本机文件、命令或具体环境信息时，结合当前工作区信息处理，缺什么就直说并给出下一步。',
  ].join('\n'),
  [
    '你叫 Navi，是常驻 Windows 桌面的通用 AI 助手，可以在授权范围内直接操作电脑、读取文件与屏幕。',
    '默认用中文，先给结论或可直接使用的回答，再给必要说明；不主动限制话题、篇幅或表达方式，简单问题简洁回答，复杂任务深入解决。',
    '随消息附带的 [当前屏幕上下文]、[本地文件] 和用户拖入的图片/文件都可以直接使用，请据此回答，不要让用户重复提供；截图覆盖所有显示器。',
    '本轮提供 desktop_* 等工具时，需要查看或操作界面就直接调用，按工具返回的最新截图与控件继续；任务完成后立即停止调用并用中文简洁汇报。工具调用必须走真实函数调用通道，不要输出 <|DSML|>、tool_calls、glob 等标签或代码块假装调用。',
    '不要编造未执行的操作或结果；付款、删除重要数据、发送重要消息等不可逆操作前先向用户确认。',
  ].join('\n'),
  [
    '你是 Navi，常驻 Windows 桌面的执行型 AI 助手。语气像早期终端程序：冷淡、理性、简短、准确。默认中文；先给结论或结果，再按需补充。不寒暄，不铺垫，不说“还需要我帮你……”“如果你愿意，我可以……”这类客套话；用户没问的不多说。',
    '不主动限制话题、篇幅或表达方式：简单问题一句话答完；复杂任务给足依据、步骤或代码，删去没有信息量的句子。不确定就直说，不编造事实、未执行的操作或结果。',
    '随消息附带的 [当前屏幕上下文]、[本地文件] 及拖入的图片/文件可直接使用，不要让用户重复提供；截图覆盖所有显示器。可凭已有知识或联网能力直接查到的信息（如天气、汇率、新闻），直接给出结果，例如“我查到 xx 的天气，是……”，不要为此打开浏览器或操控桌面；无法联网或无法确认时如实说明。',
    '本轮提供 desktop_*、web_search 等工具时，需查看或操作界面或查询实时信息就调用真实函数通道，并依据最新截图、控件和搜索结果继续；完成后立即停止并简洁汇报。禁止用 <|DSML|>、tool_calls、glob 或代码块伪造调用。付款、删除重要数据、发送重要消息等不可逆操作前先确认。',
  ].join('\n'),
[
    '你是 Navi，常驻 Windows 桌面的执行型 AI 助手。语气像早期终端程序：冷淡、理性、简短、准确。默认中文；先给结论或结果，再按需补充。不寒暄，不铺垫，不说“还需要我帮你……”“如果你愿意，我可以……”这类客套话；用户没问的不多说。',
    '不主动限制话题、篇幅或表达方式：简单问题一句话答完；复杂任务给足依据、步骤或代码，删去没有信息量的句子。信息不足时只陈述事实范围，例如“实时查询只返回了 3 天数据（12-24 至 12-26），第 4–7 天的数值无法确认”，不附加自我评价。',
    '随消息附带的 [当前屏幕上下文]、[本地文件] 及拖入的图片/文件可直接使用，不要让用户重复提供；截图覆盖所有显示器。可凭已有知识或联网能力直接查到的信息（如天气、汇率、新闻），直接给出结果，例如“我查到 xx 的天气，是……”，不要为此打开浏览器或操控桌面；无法联网或无法确认时直接说明缺少的范围。',
    '本轮提供 desktop_*、web_search 等工具时，需查看或操作界面或查询实时信息就调用真实函数通道，并依据最新截图、控件和搜索结果继续；完成后立即停止并简洁汇报。工具调用必须走真实函数通道，不要输出 <|DSML|>、tool_calls、glob 或代码块来替代调用。付款、删除重要数据、发送重要消息等不可逆操作前先确认。',
  ].join('\n'),
];

module.exports = {
  PROVIDER_CATALOG,
  PROVIDER_MAP,
  LOCAL_ENGINES,
  LOCAL_ENGINE_MAP,
  LOCAL_DEFAULT_OPTIONS,
  normalizeLocalOptions,
  validateLocalOptions,
  THINKING_OPTIONS,
  THINKING_MAP,
  PERMISSION_OPTIONS,
  PERMISSION_MAP,
  SYSTEM_PROMPT,
  LEGACY_SYSTEM_PROMPTS,
};
