import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';

import { UPLOAD_DIR, db, sessions } from './lib/db.js';
import { startGarbageCollector } from './lib/gc.js';
import { settleDueBattles } from './lib/arena.js';
import { fail, HttpError, json, readBody, readJson, safeDecode, serveStatic } from './lib/util.js';
import { currentUser, publicUser } from './lib/auth.js';
import { ensureProvisionedAdmin } from './lib/admin.js';
import { logError, logInfo, logRequest } from './lib/log.js';

import { registerAll } from './routes/index.js';
// 状态型依赖（CSP、来源校验）由共享层唯一持有；
// 敏感词实例与限流桶也只在 routes/shared.js 建一份，
// 否则词库重载与限流计数会作用在没人用的副本上。
import { CSP, originAllowed, reloadLexicon as reloadSharedLexicon } from './routes/shared.js';

const ROOT = import.meta.dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

/**
 * 是否信任反向代理 / 隧道传来的客户端 IP 头。
 *
 * 默认关闭：直连时 socket 地址就是真实客户端，没理由采信任何请求头。
 * 一旦走反代（Nginx / Caddy）或隧道（Cloudflare Tunnel / frp），
 * socket 地址会变成代理自己的地址 —— 全站请求被算成同一个 IP，
 * 限流、验证码计数、反作弊聚集检测会一起误伤所有人。
 * 所以反代场景必须显式设 GUANGYU_TRUST_PROXY=1。
 *
 * 注意：只在「服务器不直接对外、只有一层可信代理」时才开。
 * 若端口同时能被公网直连，客户端可伪造这些头。
 */
const TRUST_PROXY = process.env.GUANGYU_TRUST_PROXY === '1';

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV6 = /^[0-9a-fA-F:]{2,45}$/;

function isIp(value) {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (!v) return false;
  // ::ffff:127.0.0.1 这类 IPv4 映射写法先剥前缀再判
  const bare = v.startsWith('::ffff:') ? v.slice(7) : v;
  return IPV4.test(bare) || IPV6.test(bare);
}

/** 取真实客户端 IP：直连走 socket，反代场景优先读代理头。 */
export function clientIp(req) {
  const direct = req.socket.remoteAddress || '0.0.0.0';
  if (!TRUST_PROXY) return direct;
  // Cloudflare Tunnel 提供的最可靠
  const cf = req.headers['cf-connecting-ip'];
  if (isIp(cf)) return cf.trim();
  // X-Forwarded-For 的第一段是最初的客户端
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string') {
    const first = xff.split(',')[0]?.trim();
    if (isIp(first)) return first;
  }
  const real = req.headers['x-real-ip'];
  if (isIp(real)) return real.trim();
  return direct;
}

/** 重新加载敏感词库。供外部（脚本）调用，作用到路由实际使用的那份实例。 */
export function reloadLexicon() {
  reloadSharedLexicon();
}

// ---------------------------------------------------------------- 路由框架
const routes = [];
function add(method, pattern, handler, opts = {}) {
  const keys = [];
  const src = '^' + pattern.replace(/:([A-Za-z_]+)/g, (_, k) => {
    keys.push(k);
    return '([^/]+)';
  }) + '$';
  routes.push({ method, re: new RegExp(src), keys, handler, opts });
}

async function dispatch(req, res) {
  const startedAt = Date.now();
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch (err) {
    // Host 头畸形（如 "a b"）会让 new URL 抛错，走不到下面的 finally。
    // 对外表现与以前完全一致：500 / 服务器内部错误；
    // 但这里必须补一行 msg=request —— 否则以 msg=request 为准的监控会漏掉这条 500。
    logError(err, req);
    fail(res, 500, '服务器内部错误');
    logRequest(req, res, {
      reqId: crypto.randomUUID(),
      user: null,
      ip: clientIp(req),
    }, startedAt);
    return;
  }
  const pathname = url.pathname;

  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('content-security-policy', CSP);

  const ctx = {
    req,
    res,
    reqId: crypto.randomUUID(),
    url,
    query: url.searchParams,
    params: {},
    body: {},
    user: currentUser(req),
    ip: clientIp(req),
    get publicUser() {
      return publicUser(this.user);
    },
  };

  // 静态资源
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (pathname === '/' || pathname === '/index.html') {
      return serveStatic(req, res, PUBLIC_DIR, 'index.html');
    }
    if (pathname.startsWith('/uploads/')) {
      return serveStatic(req, res, UPLOAD_DIR, pathname.slice('/uploads/'.length), { immutable: true });
    }
    if (/^\/(css|js|img|assets)\//.test(pathname) || pathname === '/favicon.svg') {
      return serveStatic(req, res, PUBLIC_DIR, pathname.slice(1));
    }
  }

  if (!pathname.startsWith('/api/')) {
    return fail(res, 404, '页面不存在');
  }

  // 每个 /api/ 请求恰好一行结构化日志：路由命中、鉴权失败（401/403）、
  // 参数错误（400）、未匹配到路由的 404、handler 抛错（500）都算。
  // 静态资源在上一段就 return 了，刻意不记 —— 否则图片与 CSS 会把日志刷爆。
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !originAllowed(req)) {
      return fail(res, 403, '跨站请求被拒绝');
    }

    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(pathname);
      if (!m) continue;
      const decoded = r.keys.map((k, i) => safeDecode(m[i + 1]));
      if (decoded.some((v) => v === null)) return fail(res, 400, '请求路径编码无效');
      ctx.params = Object.fromEntries(r.keys.map((k, i) => [k, decoded[i]]));

      if (r.opts.auth) {
        if (!ctx.user) return fail(res, 401, '请先登录');
        if (r.opts.auth === 'admin' && ctx.user.role !== 'admin') return fail(res, 403, '需要管理员权限');
        if (ctx.user.status === 'banned') return fail(res, 403, '账号已被封禁');
        if (ctx.user.status === 'deleted') return fail(res, 403, '账号已注销');
      }

      if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && r.opts.body !== false) {
        if (r.opts.raw) {
          // 图片直传：请求体就是图片字节本身，不能走 JSON 解析
          ctx.raw = await readBody(req, r.opts.limit || 1024 * 1024);
          ctx.body = {};
        } else {
          ctx.body = await readJson(req, r.opts.limit || 256 * 1024);
        }
      }

      try {
        const out = await r.handler(ctx);
        if (res.writableEnded) return;
        if (out === undefined) {
          res.writeHead(204);
          return res.end();
        }
        return json(res, r.opts.status || 200, { ok: true, ...out });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : Number(err?.status);
        if (status >= 400 && status < 600) {
          return json(res, status, { ok: false, error: err.message, ...(err.extra || {}) });
        }
        logError(err, req);
        return fail(res, 500, '服务器开小差了，请稍后再试');
      }
    }

    return fail(res, 404, '接口不存在');
  } catch (err) {
    // 兜底：请求体解析（readBody / readJson）失败等「进入 handler 之前就抛出」的错误。
    // 对外表现与原先 createServer 里的兜底保持一致：500 / 服务器内部错误。
    logError(err, req);
    if (!res.headersSent) fail(res, 500, '服务器内部错误');
    else res.end();
    return;
  } finally {
    logRequest(req, res, ctx, startedAt);
  }
}


// ---------------------------------------------------------------- 路由注册
// 路由 handler 已按领域搬到 routes/*.js；注册顺序即匹配优先级。
registerAll(add);

// ---------------------------------------------------------------- 启动
const server = http.createServer((req, res) => {
  dispatch(req, res).catch((err) => {
    logError(err, req);
    if (!res.headersSent) fail(res, 500, '服务器内部错误');
    else res.end();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`\n  光屿 Lumen 已启动 → http://${HOST}:${PORT}\n`);
  // 管理员预置：环境变量给了手机号与口令就自动就位（全新安装也有后台可进）
  try {
    ensureProvisionedAdmin();
  } catch (err) {
    console.error('[admin] 预置管理员失败', err);
  }
  try {
    settleDueBattles();
  } catch (err) {
    console.error('[arena] 启动结算失败', err);
  }
  // 孤儿文件回收：启动后延迟跑一次，之后每 6 小时一次。
  // 上传文件以前从不回收，磁盘只增不减 —— 这是「服务器存储空间需求大」的另一半原因。
  startGarbageCollector();
});

setInterval(() => {
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  } catch {
    /* 忽略 */
  }
}, 3600_000).unref();

// 擂台到期结算：每分钟检查一次
setInterval(() => {
  try {
    settleDueBattles();
  } catch (err) {
    console.error('[arena] 定时结算失败', err);
  }
}, 60_000).unref();

// ---------------------------------------------------------------- 优雅退出
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logInfo('shutdown', { signal });
  server.close(() => {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.close();
    } catch (err) {
      logError(err);
    }
    process.exit(0);
  });
  // 最多等 10s 让 in-flight 请求完成
  setTimeout(() => process.exit(0), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  logError(err);
  shutdown('uncaughtException');
});
process.on('unhandledRejection', (err) => {
  logError(err instanceof Error ? err : new Error(String(err)));
});

export { server };

