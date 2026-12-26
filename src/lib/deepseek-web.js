'use strict';

/**
 * DeepSeek 网页账号（chat.deepseek.com）协议适配。
 *
 * 这里不保存凭据：每次调用由主进程传入已解密的网页会话令牌。协议字段、PoW
 * 与流式片段解析集中在当前文件，便于官方网页接口变更时单独维护。
 */

const DEEPSEEK_WEB_ORIGIN = 'https://chat.deepseek.com';
const DEEPSEEK_WEB_LOGIN_URL = `${DEEPSEEK_WEB_ORIGIN}/`;
const BROWSER_CHROME_MAJOR = process.versions.chrome ? String(process.versions.chrome).split('.')[0] : '131';
const DEEPSEEK_USER_AGENT = require('./user-agent').chromeUserAgent(BROWSER_CHROME_MAJOR);
const DEEPSEEK_SESSION_PATH = '/api/v0/chat_session/create';
const DEEPSEEK_POW_PATH = '/api/v0/chat/create_pow_challenge';
const DEEPSEEK_COMPLETION_PATH = '/api/v0/chat/completion';
const DEEPSEEK_DEFAULT_CLIENT_VERSION = '2.10.2';

const { WEB_MODEL_MAP } = require('./web-catalog');
const DEEPSEEK_WEB_MODELS = ['deepseek-web-default', 'deepseek-web-expert'].map((id) => WEB_MODEL_MAP[id]);
const DEEPSEEK_MODEL_MAP = Object.fromEntries(DEEPSEEK_WEB_MODELS.map((item) => [item.id, item]));

function abortError() {
  const err = new Error('任务已取消');
  err.name = 'AbortError';
  err.code = 'ABORTED';
  return err;
}

function isAbort(err, signal) {
  return Boolean((signal && signal.aborted) || (err && (err.name === 'AbortError' || err.code === 'ABORTED' || err.code === 'ABORT_ERR')));
}

function webError(message, { status = 502, code = 'WEB_UPSTREAM' } = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function normalizeWebToken(raw) {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value) return '';
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed === 'string') {
      value = parsed.trim();
    } else if (parsed && typeof parsed === 'object') {
      let candidate = parsed.value !== undefined ? parsed.value : parsed.token;
      if (candidate && typeof candidate === 'object') {
        candidate = candidate.value !== undefined ? candidate.value : candidate.token;
      }
      if (typeof candidate !== 'string') return '';
      value = candidate.trim();
    } else {
      return '';
    }
  } catch (_) {
    // 兼容未包 JSON 的旧 localStorage 值。
  }
  if (value.length < 4 || value.length > 16384) return '';
  if (/[\u0000-\u001f\u007f]/.test(value)) return '';
  return value;
}

/* ------------------------------------------------------------------ */
/* 纯 JS SHA3-256（rate 136 / capacity 256 / padding 0x06）           */
/* Electron 自带的 Node 不提供 OpenSSL 的 sha3-256 摘要，故内置实现。  */
/* ------------------------------------------------------------------ */

const KECCAK_RATE = 136;
const KECCAK_RHO = [
  0, 1, 62, 28, 27,
  36, 44, 6, 55, 20,
  3, 10, 43, 25, 39,
  41, 45, 15, 21, 8,
  18, 2, 61, 56, 14,
];
const KECCAK_SRC = new Uint8Array(25);
const KECCAK_ROT = new Uint8Array(25);
for (let y = 0; y < 5; y += 1) {
  for (let x = 0; x < 5; x += 1) {
    const src = x + 5 * y;
    const dst = y + 5 * ((2 * x + 3 * y) % 5);
    KECCAK_SRC[dst] = src;
    KECCAK_ROT[dst] = KECCAK_RHO[src];
  }
}
const KECCAK_RC_BIG = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_RC_LO = Uint32Array.from(KECCAK_RC_BIG, (value) => Number(value & 0xffffffffn));
const KECCAK_RC_HI = Uint32Array.from(KECCAK_RC_BIG, (value) => Number((value >> 32n) & 0xffffffffn));
// permutation 不跨 await，复用临时数组避免每次哈希分配；每次调用内同步完成。
const KECCAK_B_LO = new Uint32Array(25);
const KECCAK_B_HI = new Uint32Array(25);
const KECCAK_C_LO = new Uint32Array(5);
const KECCAK_C_HI = new Uint32Array(5);
const KECCAK_D_LO = new Uint32Array(5);
const KECCAK_D_HI = new Uint32Array(5);

function keccakF1600(lo, hi, startRound = 0) {
  for (let round = startRound; round < 24; round += 1) {
    // Theta
    for (let x = 0; x < 5; x += 1) {
      KECCAK_C_LO[x] = lo[x] ^ lo[x + 5] ^ lo[x + 10] ^ lo[x + 15] ^ lo[x + 20];
      KECCAK_C_HI[x] = hi[x] ^ hi[x + 5] ^ hi[x + 10] ^ hi[x + 15] ^ hi[x + 20];
    }
    for (let x = 0; x < 5; x += 1) {
      const prev = (x + 4) % 5;
      const next = (x + 1) % 5;
      const nl = KECCAK_C_LO[next];
      const nh = KECCAK_C_HI[next];
      KECCAK_D_LO[x] = KECCAK_C_LO[prev] ^ ((nl << 1) | (nh >>> 31));
      KECCAK_D_HI[x] = KECCAK_C_HI[prev] ^ ((nh << 1) | (nl >>> 31));
    }
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x += 1) {
        lo[y + x] ^= KECCAK_D_LO[x];
        hi[y + x] ^= KECCAK_D_HI[x];
      }
    }
    // Rho + Pi
    for (let dst = 0; dst < 25; dst += 1) {
      const src = KECCAK_SRC[dst];
      const rot = KECCAK_ROT[dst];
      const l = lo[src];
      const h = hi[src];
      let rl;
      let rh;
      if (rot === 0) {
        rl = l;
        rh = h;
      } else if (rot < 32) {
        rl = (l << rot) | (h >>> (32 - rot));
        rh = (h << rot) | (l >>> (32 - rot));
      } else if (rot === 32) {
        rl = h;
        rh = l;
      } else {
        const shift = rot - 32;
        rl = (h << shift) | (l >>> (32 - shift));
        rh = (l << shift) | (h >>> (32 - shift));
      }
      KECCAK_B_LO[dst] = rl;
      KECCAK_B_HI[dst] = rh;
    }
    // Chi
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x += 1) {
        const i = y + x;
        const i1 = y + ((x + 1) % 5);
        const i2 = y + ((x + 2) % 5);
        lo[i] = KECCAK_B_LO[i] ^ ((~KECCAK_B_LO[i1]) & KECCAK_B_LO[i2]);
        hi[i] = KECCAK_B_HI[i] ^ ((~KECCAK_B_HI[i1]) & KECCAK_B_HI[i2]);
      }
    }
    // Iota
    lo[0] ^= KECCAK_RC_LO[round];
    hi[0] ^= KECCAK_RC_HI[round];
  }
}

function absorbRateBlock(block, lo, hi) {
  for (let word = 0; word < 34; word += 1) {
    const offset = word * 4;
    const value = block[offset] | (block[offset + 1] << 8) | (block[offset + 2] << 16) | (block[offset + 3] << 24);
    if (word & 1) hi[word >>> 1] ^= value;
    else lo[word >>> 1] ^= value;
  }
}

function hashState(input, startRound = 0) {
  let bytes;
  if (typeof input === 'string') bytes = Buffer.from(input, 'utf8');
  else if (input instanceof Uint8Array) bytes = input;
  else bytes = Buffer.from(input || '');
  const lo = new Uint32Array(25);
  const hi = new Uint32Array(25);
  let offset = 0;
  while (bytes.length - offset >= KECCAK_RATE) {
    absorbRateBlock(bytes.subarray(offset, offset + KECCAK_RATE), lo, hi);
    keccakF1600(lo, hi, startRound);
    offset += KECCAK_RATE;
  }
  const block = new Uint8Array(KECCAK_RATE);
  const remaining = bytes.length - offset;
  if (remaining > 0) block.set(bytes.subarray(offset), 0);
  block[remaining] ^= 0x06;
  block[KECCAK_RATE - 1] ^= 0x80;
  absorbRateBlock(block, lo, hi);
  keccakF1600(lo, hi, startRound);
  return { lo, hi };
}

function bytesToHex(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 1) {
    text += bytes[i].toString(16).padStart(2, '0');
  }
  return text;
}

function stateToBytes(lo, hi) {
  const out = new Uint8Array(32);
  for (let lane = 0; lane < 4; lane += 1) {
    const l = lo[lane];
    const h = hi[lane];
    const base = lane * 8;
    out[base] = l & 255;
    out[base + 1] = (l >>> 8) & 255;
    out[base + 2] = (l >>> 16) & 255;
    out[base + 3] = (l >>> 24) & 255;
    out[base + 4] = h & 255;
    out[base + 5] = (h >>> 8) & 255;
    out[base + 6] = (h >>> 16) & 255;
    out[base + 7] = (h >>> 24) & 255;
  }
  return out;
}

function sha3_256_hex(input) {
  const { lo, hi } = hashState(input, 0);
  return bytesToHex(stateToBytes(lo, hi));
}

/**
 * DeepSeekHashV1：与 SHA3-256 相同的 rate=136 / padding=0x06 / 输出字节序，
 * 但 Keccak-f[1600] 跳过第 0 轮，只执行最后 23 轮。服务端返回的 challenge
 * 是某个 0 <= answer < difficulty 的完整 32 字节摘要。
 */
function deepseekHashV1_hex(input) {
  const { lo, hi } = hashState(input, 1);
  return bytesToHex(stateToBytes(lo, hi));
}

/** 兼容旧版 12 位十六进制 challenge（标准 SHA3-256 前 6 字节）。 */
function powDigest(prefix, answer) {
  const { lo, hi } = hashState(`${prefix}${answer}`, 0);
  const l = lo[0];
  const h = hi[0];
  return bytesToHex([l & 255, (l >>> 8) & 255, (l >>> 16) & 255, (l >>> 24) & 255, h & 255, (h >>> 8) & 255]);
}

/**
 * DeepSeekHashV1：在 0 <= answer < difficulty 中找到使
 * DeepSeekHashV1(`${salt}_${expire_at}_${answer}`) 等于 challenge 的答案。
 * 兼容旧版 12 位截断 challenge。分片让出事件循环，避免卡住界面。
 */
async function solvePow(challenge, options = {}) {
  if (!challenge || typeof challenge !== 'object') {
    throw webError('DeepSeek 网页服务返回的工作量证明为空，请稍后重试。', { status: 502, code: 'WEB_POW_INVALID' });
  }
  if (challenge.algorithm !== 'DeepSeekHashV1') {
    throw webError(`DeepSeek 网页工作量证明算法不受支持：${String(challenge.algorithm || '未知')}。`, {
      status: 502,
      code: 'WEB_POW_UNSUPPORTED',
    });
  }
  const target = String(challenge.challenge || '').toLowerCase();
  const current = /^[0-9a-f]{64}$/.test(target);
  const legacy = /^[0-9a-f]{12}$/.test(target);
  if (!current && !legacy) {
    throw webError('DeepSeek 网页服务返回了异常的工作量证明，请稍后重试。', { status: 502, code: 'WEB_POW_INVALID' });
  }
  const difficulty = Number(challenge.difficulty);
  if (!Number.isSafeInteger(difficulty) || difficulty <= 0) {
    throw webError('DeepSeek 网页服务返回了异常的 PoW 难度，请稍后重试。', { status: 502, code: 'WEB_POW_INVALID' });
  }
  const signal = options.signal;
  const yieldEvery = Number.isInteger(options.yieldEvery) && options.yieldEvery > 0 ? options.yieldEvery : 4000;
  const prefix = `${challenge.salt}_${challenge.expire_at}_`;
  for (let answer = 0; answer < difficulty; answer += 1) {
    if (answer > 0 && answer % yieldEvery === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (signal && signal.aborted) throw abortError();
    const digest = current ? deepseekHashV1_hex(`${prefix}${answer}`) : powDigest(prefix, answer);
    if (digest === target) return answer;
  }
  throw webError('DeepSeek 网页工作量证明求解超时，请稍后重试。', { status: 502, code: 'WEB_POW_FAILED' });
}

function buildPowHeaderValue(challenge, answer) {
  const payload = {
    algorithm: challenge.algorithm,
    challenge: challenge.challenge,
    salt: challenge.salt,
    answer,
    signature: challenge.signature,
    target_path: DEEPSEEK_COMPLETION_PATH,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

function bizErrorFrom(data, status = 200) {
  if (!data || typeof data !== 'object') return null;
  const wrapped = data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : null;
  const topCode = data.code;
  const bizCode = wrapped ? wrapped.biz_code : undefined;
  const topBad = topCode !== undefined && topCode !== null && Number(topCode) !== 0;
  const bizBad = bizCode !== undefined && bizCode !== null && Number(bizCode) !== 0;
  if (!topBad && !bizBad) return null;
  const code = topBad ? topCode : bizCode;
  const detail = String(
    (wrapped && (wrapped.biz_msg || (wrapped.biz_toast && wrapped.biz_toast.content)))
    || data.msg
    || (data.toast && data.toast.content)
    || data.message
    || '',
  ).replace(/\s+/g, ' ').trim().slice(0, 300);
  const numeric = Number(code);
  if (status === 401 || [40001, 40002, 40003].includes(numeric)) {
    return webError('DeepSeek 网页账号未登录或登录已失效，请在 Navi 设置中重新登录网页账号。', {
      status: 401,
      code: 'WEB_AUTH_REQUIRED',
    });
  }
  if (status === 429 || numeric === 429 || /quota|exhaust|too many|rate.?limit|额度|上限|频繁|限流/i.test(detail)) {
    const suffix = detail ? `（${detail}）` : '';
    return webError(`DeepSeek 网页额度请求受限或已用尽，请稍后再试，并在网页确认账号额度${suffix}。`, {
      status: 429,
      code: 'WEB_RATE_LIMIT',
    });
  }
  if (/invalid\s+chat\s+session|chat\s+session\s+(?:not\s+found|expired|invalid)|chat_session_id.{0,4}(?:无效|不存在|已过期|非法)|会话.{0,8}(?:无效|不存在|已过期)/i.test(detail)) {
    return webError('DeepSeek 网页会话已失效，请重新发送消息。', {
      status: 502,
      code: 'WEB_SESSION_EXPIRED',
    });
  }
  return webError(`DeepSeek 网页接口返回错误（${String(code)}）${detail ? `：${detail}` : '，请稍后重试。'}`, {
    status: 502,
    code: 'WEB_UPSTREAM',
  });
}

function httpErrorFrom(status, bodyText) {
  let data = null;
  try { data = JSON.parse(bodyText); } catch (_) { /* 可能是网关 HTML */ }
  const biz = data ? bizErrorFrom(data, status) : null;
  if (biz) return biz;
  if (status === 401) {
    return webError('DeepSeek 网页账号未登录或登录已失效，请在 Navi 设置中重新登录网页账号。', {
      status: 401,
      code: 'WEB_AUTH_REQUIRED',
    });
  }
  if (status === 403) {
    return webError('DeepSeek 网页请求被拒绝（HTTP 403），请确认账号状态，或稍后通过系统浏览器重新登录网页账号完成验证。', {
      status: 403,
      code: 'WEB_FORBIDDEN',
    });
  }
  if (status === 429) {
    return webError('DeepSeek 网页请求受限（HTTP 429）：可能触发了人机验证、频率限制或额度上限，请稍后再试。', {
      status: 429,
      code: 'WEB_RATE_LIMIT',
    });
  }
  if (status >= 500) {
    return webError(`DeepSeek 网页服务暂时不可用（HTTP ${status}），请稍后重试。`, {
      status: 502,
      code: 'WEB_UPSTREAM_UNAVAILABLE',
    });
  }
  return webError(`DeepSeek 网页接口请求失败（HTTP ${status}），请稍后重试或重新登录网页账号。`, {
    status: status >= 400 && status < 500 ? status : 502,
    code: 'WEB_HTTP_ERROR',
  });
}

function toText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(toText).join('');
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.content === 'string') return value.content;
    if (value.content !== undefined) return toText(value.content);
    if (value.value !== undefined) return toText(value.value);
  }
  return '';
}

/** 把 response/fragments 的 THINK / RESPONSE 片段还原为思考与最终回复。 */
function readResponse(root) {
  const response = root && root.response && typeof root.response === 'object' ? root.response : {};
  const fragments = response.fragments;
  let answer = '';
  let reasoning = '';
  if (fragments && typeof fragments === 'object') {
    let list = [];
    if (Array.isArray(fragments)) {
      list = fragments;
    } else {
      const keys = Object.keys(fragments);
      const ordered = keys.filter((key) => /^\d+$/.test(key)).sort((a, b) => Number(a) - Number(b));
      if (keys.includes('-1')) ordered.push('-1');
      list = ordered.map((key) => fragments[key]);
    }
    for (const fragment of list) {
      if (!fragment) continue;
      if (typeof fragment === 'string') {
        answer += fragment;
        continue;
      }
      if (typeof fragment !== 'object') continue;
      const type = String(fragment.type || 'RESPONSE').toUpperCase();
      const content = toText(fragment.content);
      if (type === 'THINK') reasoning += content;
      else if (type === 'RESPONSE') answer += content;
    }
  }
  // 兼容网页采用扁平 response/content 的旧格式。
  if (!answer && typeof response.content === 'string') answer = response.content;
  if (!reasoning && typeof response.thinking_content === 'string') reasoning = response.thinking_content;
  return { answer, reasoning };
}

/** 应用一条 DeepSeek JSON delta（SET / APPEND / BATCH），并返回相对上次的文本增量。 */
class DeepSeekResponseState {
  constructor() {
    this.root = {};
    this.lastOp = 'SET';
    this.lastPath = '';
    this.answer = '';
    this.reasoning = '';
    this.finishReason = 'stop';
    this.errorMessage = '';
    this.closed = false;
  }

  apply(delta) {
    if (!delta || typeof delta !== 'object') return { answerDelta: '', reasoningDelta: '' };
    const op = delta.o !== undefined ? delta.o : this.lastOp;
    const path = delta.p !== undefined ? delta.p : this.lastPath;
    this.lastOp = op;
    this.lastPath = path;
    this._apply(path, op, delta.v);
    return this._diff();
  }

  _apply(basePath, op, value) {
    if (op === 'BATCH') {
      if (!Array.isArray(value)) return;
      for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const childPath = item.p !== undefined ? item.p : '';
        const joined = [basePath, childPath].map((part) => String(part || '').replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
        this._apply(joined, item.o !== undefined ? item.o : 'SET', item.v);
      }
      return;
    }
    const segments = String(basePath || '').split('/').filter(Boolean);
    if (!segments.length) {
      // 首条 delta 的 path 为空、op 为 SET，value 是完整的 { response: {...} }。
      if (op === 'SET' && value && typeof value === 'object') this.root = value;
      return;
    }
    let parent = this.root;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const segment = segments[i];
      if (Array.isArray(parent)) {
        let index = segment === '-1' ? parent.length - 1 : Number(segment);
        if (!Number.isInteger(index) || index < 0) {
          index = parent.length;
          parent.push({});
        } else if (parent[index] == null || typeof parent[index] !== 'object') {
          parent[index] = {};
        }
        parent = parent[index];
      } else {
        if (!parent[segment] || typeof parent[segment] !== 'object') parent[segment] = {};
        parent = parent[segment];
      }
    }
    const last = segments[segments.length - 1];
    if (Array.isArray(parent)) {
      let index = last === '-1' ? parent.length - 1 : Number(last);
      if (!Number.isInteger(index) || index < 0) {
        if (last === '-1' || Number.isNaN(index)) {
          if (op === 'APPEND' && Array.isArray(value)) parent.push(...value);
          else parent.push(value);
          return;
        }
        index = parent.length;
      }
      this._write(parent, index, op, value);
    } else {
      this._write(parent, last, op, value);
    }
  }

  _write(parent, key, op, value) {
    const old = parent[key];
    if (op === 'APPEND') {
      if (Array.isArray(old) && Array.isArray(value)) parent[key] = old.concat(value);
      else if (old === undefined || old === null) parent[key] = value == null ? '' : value;
      else parent[key] = `${typeof old === 'string' ? old : toText(old)}${value == null ? '' : String(value)}`;
    } else {
      parent[key] = value;
    }
  }

  _diff() {
    const next = readResponse(this.root);
    let answerDelta = '';
    let reasoningDelta = '';
    if (next.answer !== this.answer) {
      answerDelta = next.answer.startsWith(this.answer) ? next.answer.slice(this.answer.length) : next.answer;
      this.answer = next.answer;
    }
    if (next.reasoning !== this.reasoning) {
      reasoningDelta = next.reasoning.startsWith(this.reasoning) ? next.reasoning.slice(this.reasoning.length) : next.reasoning;
      this.reasoning = next.reasoning;
    }
    return { answerDelta, reasoningDelta };
  }
}

/** 标准 SSE 帧解析（兼容 CRLF/LF/CR、跨 chunk 行、多行 data 与注释）。 */
class SseParser {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.buffer = '';
    this.eventName = '';
    this.dataLines = [];
  }

  feed(chunk) {
    this.buffer += String(chunk || '');
    this._drain(false);
  }

  end() {
    this._drain(true);
    if (this.buffer) {
      this._line(this.buffer);
      this.buffer = '';
    }
    this._dispatch();
  }

  _drain(final) {
    while (this.buffer) {
      const match = /\r\n|\n|\r/.exec(this.buffer);
      if (!match) {
        if (final) {
          const line = this.buffer;
          this.buffer = '';
          this._line(line);
        }
        break;
      }
      if (match[0] === '\r' && match.index === this.buffer.length - 1 && !final) break;
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      this._line(line);
      if (final && !this.buffer) break;
    }
    if (final) this.buffer = '';
  }

  _line(line) {
    if (line === '') {
      this._dispatch();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.eventName = value;
    else if (field === 'data') this.dataLines.push(value);
  }

  _dispatch() {
    if (!this.dataLines.length && !this.eventName) return;
    const eventName = this.eventName;
    const data = this.dataLines.join('\n');
    this.eventName = '';
    this.dataLines = [];
    this.onEvent({ event: eventName, data });
  }
}

class DeepSeekWebAdapter {
  constructor(options = {}) {
    this.origin = String(options.origin || DEEPSEEK_WEB_ORIGIN).replace(/\/+$/, '');
    this.token = String(options.token || '');
    this.cookie = String(options.cookie || '');
    const version = String(options.clientVersion || '').trim();
    this.clientVersion = /^[0-9A-Za-z._-]{1,32}$/.test(version) ? version : DEEPSEEK_DEFAULT_CLIENT_VERSION;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof this.fetchImpl !== 'function') throw new Error('当前 Node.js 环境不支持 fetch。');
  }

  _headers(extra = {}) {
    return {
      Accept: '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Content-Type': 'application/json',
      Origin: DEEPSEEK_WEB_ORIGIN,
      Referer: `${DEEPSEEK_WEB_ORIGIN}/`,
      'User-Agent': DEEPSEEK_USER_AGENT,
      'x-client-platform': 'web',
      'x-client-version': this.clientVersion,
      'x-client-locale': 'zh_CN',
      'x-client-timezone-offset': String(new Date().getTimezoneOffset()),
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      Authorization: `Bearer ${this.token}`,
      ...extra,
    };
  }

  async _postJson(path, body, signal, extraHeaders = {}) {
    let res;
    try {
      res = await this.fetchImpl(`${this.origin}${path}`, {
        method: 'POST',
        headers: this._headers(extraHeaders),
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (isAbort(err, signal)) throw abortError();
      throw webError(`无法连接 DeepSeek 网页服务（${err && err.cause && err.cause.code ? err.cause.code : (err && err.message) || '网络错误'}），请检查网络后重试。`, {
        status: 502,
        code: 'WEB_NETWORK',
      });
    }
    const raw = await res.text().catch(() => '');
    if (!res.ok) throw httpErrorFrom(res.status, raw);
    let data;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) {
      throw webError('DeepSeek 网页接口返回了非 JSON 响应，可能触发了人机验证，请稍后通过系统浏览器重新登录网页账号完成验证。', {
        status: 502,
        code: 'WEB_BAD_RESPONSE',
      });
    }
    const bizError = bizErrorFrom(data, res.status);
    if (bizError) throw bizError;
    if (!data || typeof data !== 'object') {
      throw webError('DeepSeek 网页接口返回了空响应，请稍后重试。', { status: 502, code: 'WEB_BAD_RESPONSE' });
    }
    return data;
  }

  async _createSession(signal) {
    const data = await this._postJson(DEEPSEEK_SESSION_PATH, {}, signal);
    const session = data && data.data && data.data.biz_data && data.data.biz_data.chat_session;
    const id = session && session.id;
    if (!id || typeof id !== 'string') {
      throw webError('DeepSeek 网页账号没有返回有效的对话会话，请稍后重试或重新登录。', {
        status: 502,
        code: 'WEB_BAD_RESPONSE',
      });
    }
    return id;
  }

  async _getPow(signal) {
    const data = await this._postJson(DEEPSEEK_POW_PATH, { target_path: DEEPSEEK_COMPLETION_PATH }, signal);
    const challenge = data && data.data && data.data.biz_data && data.data.biz_data.challenge;
    if (!challenge || typeof challenge !== 'object') {
      throw webError('DeepSeek 网页账号没有返回工作量证明，请稍后重试或重新登录。', {
        status: 502,
        code: 'WEB_BAD_RESPONSE',
      });
    }
    return challenge;
  }

  async chat(options = {}) {
    const model = DEEPSEEK_MODEL_MAP[options.model];
    if (!model) {
      throw webError(`不支持网页模型“${String(options.model || '')}”，请重新选择模型。`, {
        status: 400,
        code: 'WEB_MODEL_UNSUPPORTED',
      });
    }
    const prompt = String(options.prompt || '').trim();
    if (!prompt) throw webError('请求中没有可发送给网页模型的文字内容。', { status: 400, code: 'WEB_EMPTY_PROMPT' });
    if (!this.token) {
      throw webError('尚未登录 DeepSeek 网页账号，请在 Navi 设置中点击“系统浏览器登录”。', {
        status: 401,
        code: 'WEB_AUTH_REQUIRED',
      });
    }
    const signal = options.signal;
    if (signal && signal.aborted) throw abortError();

    const providedSessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
    const sessionId = providedSessionId || await this._createSession(signal);
    const parentMessageId = options.parentMessageId === undefined ? null : options.parentMessageId;
    const challenge = await this._getPow(signal);
    const answer = await solvePow(challenge, { signal, yieldEvery: options.yieldEvery });
    const powHeader = buildPowHeaderValue(challenge, answer);
    const body = {
      chat_session_id: sessionId,
      parent_message_id: parentMessageId,
      model_type: model.modelType || model.model,
      prompt,
      ref_file_ids: [],
      thinking_enabled: Boolean(options.thinkingEnabled),
      search_enabled: false,
      action: null,
      preempt: false,
    };

    let res;
    try {
      res = await this.fetchImpl(`${this.origin}${DEEPSEEK_COMPLETION_PATH}`, {
        method: 'POST',
        headers: this._headers({
          Accept: 'text/event-stream, application/json',
          'x-ds-pow-response': powHeader,
        }),
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (isAbort(err, signal)) throw abortError();
      throw webError(`无法连接 DeepSeek 网页对话接口（${err && err.cause && err.cause.code ? err.cause.code : (err && err.message) || '网络错误'}），请检查网络后重试。`, {
        status: 502,
        code: 'WEB_NETWORK',
      });
    }

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      throw httpErrorFrom(res.status, raw);
    }
    if (!contentType.includes('text/event-stream') || !res.body) {
      const raw = await res.text().catch(() => '');
      let data = null;
      try { data = JSON.parse(raw); } catch (_) { /* ignore */ }
      const bizError = data ? bizErrorFrom(data, res.status) : null;
      if (bizError) throw bizError;
      throw webError('DeepSeek 网页对话接口没有返回流式响应，可能触发人机验证或接口已变更，请稍后重试。', {
        status: 502,
        code: 'WEB_BAD_RESPONSE',
      });
    }

    const state = new DeepSeekResponseState();
    const normalizeMessageId = (value) => {
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value === 'string' && value.trim()) return value.trim();
      return null;
    };
    let requestMessageId = null;
    let responseMessageId = null;
    const parser = new SseParser((frame) => {
      const eventName = String(frame.event || '').trim().toLowerCase();
      let payload = {};
      if (frame.data) {
        if (frame.data === '[DONE]') {
          state.closed = true;
          return;
        }
        try {
          payload = JSON.parse(frame.data);
        } catch (_) {
          // 少数网关会在 data: 后加一层包裹；保留原始字符串用于错误提示。
          payload = frame.data;
        }
      }
      if (eventName === 'ready') {
        if (payload && typeof payload === 'object') {
          const nextResponseId = normalizeMessageId(payload.response_message_id);
          if (nextResponseId !== null) responseMessageId = nextResponseId;
          const nextRequestId = normalizeMessageId(payload.request_message_id);
          if (nextRequestId !== null) requestMessageId = nextRequestId;
        }
        return;
      }
      if (!eventName || eventName === 'delta' || eventName === 'message') {
        if (payload && typeof payload === 'object') {
          if (responseMessageId === null && payload.v && typeof payload.v === 'object') {
            const snapshot = payload.v.response;
            const snapshotId = snapshot && typeof snapshot === 'object'
              ? normalizeMessageId(snapshot.message_id !== undefined ? snapshot.message_id : snapshot.id)
              : null;
            if (snapshotId !== null) responseMessageId = snapshotId;
          }
          const diff = state.apply(payload);
          if (diff.reasoningDelta && typeof options.onReasoningDelta === 'function') options.onReasoningDelta(diff.reasoningDelta);
          if (diff.answerDelta && typeof options.onTextDelta === 'function') options.onTextDelta(diff.answerDelta);
        }
        return;
      }
      if (eventName === 'finish') {
        state.closed = true;
        if (payload && typeof payload === 'object' && payload.finish_reason) {
          const reason = String(payload.finish_reason).toLowerCase();
          state.finishReason = /length/.test(reason) ? 'length' : (/content|filter/.test(reason) ? 'content_filter' : 'stop');
        }
        return;
      }
      if (eventName === 'close') {
        state.closed = true;
        return;
      }
      if (eventName === 'hint' || eventName === 'toast') {
        if (payload && typeof payload === 'object') {
          const kind = String(payload.type || '').toLowerCase();
          const content = String(payload.content || '').trim();
          if (content && (kind === 'error' || eventName === 'toast')) state.errorMessage = content.slice(0, 400);
          if (payload.finish_reason) {
            const reason = String(payload.finish_reason).toLowerCase();
            if (/length/.test(reason)) state.finishReason = 'length';
            else if (/content|filter/.test(reason)) state.finishReason = 'content_filter';
          }
          if (payload.clear_response === true) {
            state.answer = '';
            state.reasoning = '';
          }
        }
        return;
      }
      if (eventName === 'error') {
        const message = typeof payload === 'string'
          ? payload
          : String((payload && (payload.message || payload.msg || payload.content)) || '未知错误');
        state.errorMessage = `DeepSeek 网页对话失败：${message.slice(0, 400)}`;
      }
      // title / update_* 等事件与正文无关，直接忽略。
    });

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.feed(decoder.decode(value, { stream: true }));
      }
      parser.feed(decoder.decode());
      parser.end();
    } catch (err) {
      if (isAbort(err, signal)) throw abortError();
      throw webError(`读取 DeepSeek 网页回复时网络中断：${err && err.message ? err.message : '未知错误'}`, {
        status: 502,
        code: 'WEB_STREAM_INTERRUPTED',
      });
    } finally {
      try { await reader.cancel(); } catch (_) { /* ignore */ }
    }
    if (signal && signal.aborted) throw abortError();
    if (state.errorMessage && !state.answer.trim()) {
      throw webError(state.errorMessage, { status: 502, code: 'WEB_STREAM_ERROR' });
    }
    if (!state.answer.trim() && !state.reasoning.trim()) {
      throw webError('DeepSeek 网页账号返回了空回复，请稍后重试；若网页要求验证，请通过系统浏览器重新登录网页账号完成验证。', {
        status: 502,
        code: 'WEB_EMPTY_RESPONSE',
      });
    }
    return {
      text: state.answer,
      reasoning: state.reasoning,
      finishReason: state.finishReason,
      model: model.id,
      usage: null,
      sessionId,
      requestMessageId,
      responseMessageId,
    };
  }
}

module.exports = {
  DEEPSEEK_WEB_ORIGIN,
  DEEPSEEK_WEB_LOGIN_URL,
  DEEPSEEK_WEB_MODELS,
  DEEPSEEK_MODEL_MAP,
  DeepSeekWebAdapter,
  DeepSeekResponseState,
  SseParser,
  normalizeWebToken,
  solvePow,
  powDigest,
  deepseekHashV1_hex,
  sha3_256_hex,
  buildPowHeaderValue,
  readResponse,
  bizErrorFrom,
  httpErrorFrom,
  toText,
};
