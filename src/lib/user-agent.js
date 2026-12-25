'use strict';

/**
 * 平台 Chrome User-Agent：
 *   Windows 保持 1.0.4 的取值不变（Windows NT 10.0; Win64; x64）；
 *   Linux 使用同一 Chrome 版本号的 X11 Linux UA，避免网页账号登录/网页来源时 UA 与平台不一致。
 */

function chromePlatformToken(platform = process.platform) {
  if (platform === 'linux') return 'X11; Linux x86_64';
  if (platform === 'darwin') return 'Macintosh; Intel Mac OS X 10_15_7';
  return 'Windows NT 10.0; Win64; x64';
}

function chromeUserAgent(chromeMajor, { platform = process.platform } = {}) {
  return `Mozilla/5.0 (${chromePlatformToken(platform)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;
}

module.exports = { chromePlatformToken, chromeUserAgent };