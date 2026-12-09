/**
 * 结构化日志
 * ---------------------------------------------------------------
 * 每请求一行 JSON，便于网关/日志系统采集。
 * 可选 GUANGYU_LOG_FILE 追加写文件；错误堆栈单独落 stderr。
 */
import fs from 'node:fs';

const LOG_FILE = process.env.GUANGYU_LOG_FILE || '';

function write(line) {
  if (LOG_FILE) {
    try {
      fs.appendFileSync(LOG_FILE, line + '\n');
    } catch {
      /* 落盘失败不阻塞请求 */
    }
  }
  process.stdout.write(line + '\n');
}

export function logRequest(req, res, ctx, startedAt) {
  const ms = Date.now() - startedAt;
  const rec = {
    t: new Date().toISOString(),
    level: res.statusCode >= 500 ? 'error' : 'info',
    msg: 'request',
    reqId: ctx.reqId,
    method: req.method,
    path: (req.url || '').split('?')[0],
    status: res.statusCode,
    ms,
    user: ctx.user?.id || 0,
    ip: ctx.ip,
  };
  write(JSON.stringify(rec));
}

export function logError(err, req) {
  write(
    JSON.stringify({
      t: new Date().toISOString(),
      level: 'error',
      msg: 'exception',
      method: req?.method || '',
      path: (req?.url || '').split('?')[0],
      stack: err?.stack || String(err),
    }),
  );
}

export function logInfo(msg, extra = {}) {
  write(JSON.stringify({ t: new Date().toISOString(), level: 'info', msg, ...extra }));
}
