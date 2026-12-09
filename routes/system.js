/**
 * 系统探针。
 * 从 routes/moderation.js 逐字搬迁，行为不变。
 */
import { db } from '../lib/db.js';
import { integrityEnabled, runReadinessChecks } from '../lib/ready.js';
import { HttpError, json } from '../lib/util.js';
import { limiter } from './shared.js';

export function register(add) {
  // 存活探针：进程还在就 ok，**永不碰数据库**。
  // 编排器用它决定「要不要重启进程」—— 数据库坏了重启没用，所以这里不能查库。
  add('GET', '/api/health', async () => ({ status: 'ok', ts: Date.now() }));

  /**
   * 就绪探针：能服务请求才算就绪。
   * 交出 200 才能接流量，否则 503 —— 部署脚本 / 负载均衡要认这个，不要认 /api/health。
   */
  add('GET', '/api/ready', async (ctx) => {
    if (!limiter(`ready:${ctx.ip}`, 120, 60 * 1000)) throw new HttpError(429, '探针过于频繁');
    const report = runReadinessChecks(db, { integrity: integrityEnabled() });
    if (!report.ok) {
      // 探针失败要带上「哪一条挂了」，否则运维只能看到 503 无从下手。
      return json(ctx.res, 503, {
        ok: false,
        error: '服务尚未就绪',
        ready: false,
        checks: report.checks,
        ts: report.ts,
      });
    }
    return { ready: true, checks: report.checks, ts: report.ts };
  });
}
