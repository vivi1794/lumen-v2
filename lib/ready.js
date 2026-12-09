/**
 * 就绪检查
 * ---------------------------------------------------------------
 * `/api/health` 是**存活**探针：只要进程还在跑就返回 ok，永不碰数据库
 * —— 用它可以判断「进程死了没有」，但不能判断「能不能服务请求」。
 *
 * `/api/ready` 才是**就绪**探针：数据库能读、文件结构没坏，才返回 200。
 * 负载均衡 / 部署脚本据此决定要不要把流量切进来：
 *
 *   - 存活检查挂到 ready 上 → 数据库一抖动，编排器就会反复重启进程，
 *     而重启根本修不好磁盘问题，只会让服务一直起不来；
 *   - 就绪检查挂到 health 上 → 数据库坏了它照样报 ok，流量进来了才 500。
 *
 * ## 为什么是「抽样」integrity_check
 * 完整 `PRAGMA integrity_check` 会扫全库，库大了要几秒到几分钟，
 * 每次探针都跑会把 IO 打满。`integrity_check(1)` 只做一遍检查就返回，
 * 代价是毫秒级 —— 它证明不了整个库干净，但能抓住「页结构已经坏了」这类
 * 一旦发生就必然报错的问题，作为探针足够。
 *
 * 这里没有任何依赖：只吃一个 DatabaseSync 实例，方便单元测试传入内存库。
 */

/** 单条检查的返回形状：{ name, ok, detail } */
function check(name, fn) {
  const startedAt = Date.now();
  try {
    const detail = fn();
    return { name, ok: true, ms: Date.now() - startedAt, detail: detail ?? '' };
  } catch (err) {
    return { name, ok: false, ms: Date.now() - startedAt, detail: err?.message || String(err) };
  }
}

/**
 * 跑一遍就绪检查。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ integrity?: boolean }} [opts] integrity=false 可跳过页结构检查（大库 / 高频探针）
 * @returns {{ ok: boolean, checks: Array<{name:string,ok:boolean,ms:number,detail:string}>, ts: number }}
 */
export function runReadinessChecks(db, { integrity = true } = {}) {
  const checks = [];

  // 1. 能执行语句：连接没关、锁没被独占、文件还在
  checks.push(
    check('db.query', () => {
      const row = db.prepare('SELECT 1 AS ok').get();
      if (!row || row.ok !== 1) throw new Error('数据库查询没有返回预期结果');
      return 'SELECT 1';
    }),
  );

  // 2. 表结构在：迁移跑完之前的库不能接流量（否则所有接口都会 500）
  checks.push(
    check('db.schema', () => {
      const row = db
        .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('users','works','sessions')")
        .get();
      if (!row || row.n !== 3) throw new Error(`核心表缺失（找到 ${row?.n ?? 0}/3）`);
      return '核心表齐全';
    }),
  );

  // 3. 页结构抽样：integrity_check(1) 只做一遍，毫秒级
  if (integrity) {
    checks.push(
      check('db.integrity', () => {
        const rows = db.prepare('PRAGMA integrity_check(1)').all();
        const verdict = rows?.[0]?.integrity_check;
        if (verdict !== 'ok') throw new Error(String(verdict || '未知结果'));
        return 'ok';
      }),
    );
  }

  return { ok: checks.every((c) => c.ok), checks, ts: Date.now() };
}

/**
 * 从环境变量读取是否做页结构检查。
 * `GUANGYU_READY_INTEGRITY=off` 可关掉（超大库或探针间隔很短时用）：
 * 关掉只影响这一条检查，db.query / db.schema 仍然照查。
 */
export function integrityEnabled(env = process.env) {
  return String(env.GUANGYU_READY_INTEGRITY || 'on').trim().toLowerCase() !== 'off';
}
