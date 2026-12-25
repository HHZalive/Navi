# Navi 1.3.7 更新报告

版本号升至 **1.3.7**（Android `versionCode` 10307）。本次为 Android 端交互与范围精简改动。

## 一、悬浮输入框与渲染

- 透明悬浮输入框模式的 WebView 改用软件绘制（`LAYER_TYPE_SOFTWARE`），并在 Android 样式隐藏权限标签的光标伪元素，修复上下滚动时输出卡片重复绘制与状态栏右侧光标闪烁。
- 底部悬浮输入框不再监听/处理 `ACTION_OUTSIDE`，点击或滑动窗口外的页面不会收起为悬浮球；仍通过收起按钮或返回键收起。
- 悬浮球直径改为基础尺寸的 50%（54dp → 27dp），触摸热区保留 40dp。

## 二、来源与权限精简（仅 Android）

- Android 目录资源改为只包含 API 提供方，移除本地模型、网页反代、权限档位等数据；配置默认版本升至 6，`ConfigStore` 拒绝非 API 来源并忽略旧权限字段，旧配置中的本地/网页来源回退到 DeepSeek。
- 移除访问权限设置区块与主界面快捷权限项；能否操作手机只由“允许操作手机（实验功能）”开关（`computerControl`）与无障碍服务连接状态决定，`web_search` 仍不受该开关限制。
- 移除限制区域文件夹选择与 SAF 目录树授权逻辑；附件只接受通过系统文件选择器导入应用沙盒的文件，原生层不再读取系统文件目录。
- 删除 Android 端的本地模型推理参数、`LocalOptions`、本地请求载荷与网页账号错误分支；Android 默认系统提示词改为 Android 版本，桌面版默认提示词按旧值迁移。

## 三、文案与测试

- 设置页、主界面欢迎卡、无障碍服务说明与 README 中原本面向桌面端的权限、本地模型、托盘、快捷键、拖拽等措辞改为 Android 端对应说明。
- 更新 `ConfigStoreTest`、`OpenAiClientTest`、`WebSearchAndTextTest`、`AndroidBridgeGuardsTest`，覆盖仅 API 来源、旧权限字段丢弃、沙盒附件校验与操作开关矩阵。