import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const now = () => Date.now();

/** 生成短 ID，用作公开的展示标识 */
export function shortId(n = 8) {
  return crypto.randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n);
}

export function json(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

export function fail(res, status, message, extra = {}) {
  json(res, status, { ok: false, error: message, ...extra });
}

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** 读取请求体，超过 limit 抛 413 */
export async function readBody(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw new HttpError(413, '请求内容过大');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 1_000_000) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON 格式错误');
  }
}

/** 文本清洗：统一全角/兼容字符，去掉零宽字符与控制符，压缩空白 */
export function cleanText(input, maxLen = 2000) {
  if (typeof input !== 'string') return '';
  let s = input.normalize('NFKC');
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/[ \t]{2,}/g, ' ');
  return s.trim().slice(0, maxLen);
}

export function clampInt(v, min, max, fallback) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/**
 * 安全 URL 解码：畸形百分号编码（如 /css/%）不应抛 URIError。
 * 解码失败返回 null，调用方据此回 400/404 而不是 500。
 */
export function safeDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return null;
  }
}

/**
 * 解析 Range 请求头 → { start, end }（闭区间，字节）。
 *
 * 只认 `bytes=` 单区间（视频拖进度条只会用这一种）。
 * 解析不出来（多区间、语法错、越界）一律返回 null —— 退回整段 200，
 * 而不是回 416：浏览器对 416 的处理比「多发一次」糟糕得多。
 */
function parseRange(header, size) {
  if (!header || typeof header !== 'string') return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, rawStart, rawEnd] = m;
  if (rawStart === '' && rawEnd === '') return null;
  let start;
  let end;
  if (rawStart === '') {
    // 后缀区间：bytes=-500 → 最后 500 字节
    const len = Number(rawEnd);
    if (!len) return null;
    start = Math.max(0, size - len);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Number(rawEnd);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start > end || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}

/**
 * 安全的静态文件服务：限制在 root 之内，防目录穿越。
 *
 * 支持 Range（206 Partial Content）—— 视频原片要能拖进度条。
 * 只有请求带了合法的 Range 头才走 206 分支；其余请求的行为与从前完全一致。
 */
export function serveStatic(req, res, root, relPath, { immutable = false } = {}) {
  const raw = safeDecode(relPath);
  if (raw === null) return fail(res, 404, '文件不存在');
  const safeRel = raw.replace(/\\/g, '/');
  const full = path.resolve(root, '.' + path.posix.normalize('/' + safeRel));
  const rootResolved = path.resolve(root);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) {
    return fail(res, 403, '禁止访问');
  }
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    return fail(res, 404, '文件不存在');
  }
  if (!stat.isFile()) return fail(res, 404, '文件不存在');

  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag, 'accept-ranges': 'bytes' });
    return res.end();
  }
  const baseHeaders = {
    'content-type': mimeOf(full),
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    etag,
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
  };

  // 带 Range 头 → 206 分段响应
  const range = parseRange(req.headers.range, stat.size);
  if (range) {
    const length = range.end - range.start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      'content-length': length,
      'content-range': `bytes ${range.start}-${range.end}/${stat.size}`,
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(full, { start: range.start, end: range.end }).pipe(res);
    return undefined;
  }

  res.writeHead(200, { ...baseHeaders, 'content-length': stat.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(full).pipe(res);
  return undefined;
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    const v = safeDecode(part.slice(i + 1).trim());
    if (v === null) continue; // 畸形百分号编码：只跳过这一项，不影响同头里的其它 cookie
    out[k] = v;
  }
  return out;
}

/**
 * 简易令牌桶：按 key + 路由限流。
 * store 接口：默认内存 Map；换网关 / Redis 时只替换 store，不改限流逻辑。
 * 外部 store 需实现五个能力：get(key) / set(key, bucket) / size / delete(key) / 迭代器。
 * （get / set / size / 迭代器 是 Map 自带的；delete 是桶数超阈值时清理过期桶要用的，
 *   少了它上限一到就清理不动，store 会无限涨。）
 */
export function createRateLimiter(store = null) {
  const buckets = store || new Map();
  return function limit(key, max, windowMs) {
    const t = now();
    const b = buckets.get(key) || { tokens: max, ts: t };
    const refill = ((t - b.ts) / windowMs) * max;
    b.tokens = Math.min(max, b.tokens + refill);
    b.ts = t;
    if (b.tokens < 1) {
      buckets.set(key, b);
      return false;
    }
    b.tokens -= 1;
    buckets.set(key, b);
    if (buckets.size > 20000) {
      for (const [k, v] of buckets) if (t - v.ts > windowMs * 2) buckets.delete(k);
    }
    return true;
  };
}
