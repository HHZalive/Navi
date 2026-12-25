'use strict';

/**
 * 平台边界层入口：按 process.platform 选择实现。
 * 业务代码（main.js）只从这里获取数据目录、自启、托盘、密钥状态、显示会话与自动化执行器。
 * Windows 实现保持 1.0.4 的既有行为；Linux 实现位于 src/platform/linux/。
 */

const platform = process.platform;
const isLinux = platform === 'linux';
const impl = isLinux ? require('./linux') : require('./windows');

module.exports = {
  name: platform,
  isWindows: platform === 'win32',
  isLinux,
  ...impl,
};