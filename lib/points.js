/**
 * 积分规则与流水
 * ---------------------------------------------------------------
 * 从 lib/arena.js 拆出，避免 db.js ↔ arena.js 循环依赖。
 * 通过 API 走积分的路径只有 awardPoints / reversePoints。
 *
 * 注意：库里还有两处直接写余额的「第二个记账人」，它们没有走本模块——
 *   1. lib/arena.js 的兑换与兑换取消（redeemReward / setRedemptionStatus）
 *   2. scripts/seed.mjs 的初始化与灌数据
 * 这两处目前是配平的（改余额与写流水同时发生、金额一致），
 * 但要冲正兑换相关积分时，必须把它们也算进账，不能只认本模块的流水。
 */
import { db, transaction } from './db.js';
import { HttpError } from './util.js';

export const POINT_RULES = {
  publish: 5,
  practice: 10,
  advice: 3,
  bestAdvice: 30,
  win: 100,
  lose: 20,
  draw: 50,
};

function writeLog(userId, delta, reason, ref) {
  db.prepare(
    'INSERT INTO point_logs (user_id, delta, reason, ref_type, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(userId, delta, reason, ref?.type ?? '', ref?.id ?? 0, Date.now());
}

/**
 * 发放积分。余额下限为 0：被截断时补写一条同额流水，
 * 保证 SUM(point_logs.delta) === SUM(users.points) 恒成立。
 *
 * 余额写入是原子的相对更新（MAX(0, points + ?)），不是「读旧值再绝对赋值」，
 * 免得并发写者互相覆盖。补偿额用写完之后的实际余额算。
 */
export function awardPoints(userId, delta, reason, ref) {
  const d = Math.round(delta);
  if (!d) return;
  return transaction(() => {
    const user = db.prepare('SELECT points FROM users WHERE id = ?').get(userId);
    if (!user) throw new HttpError(404, '用户不存在');
    const before = user.points;

    db.prepare('UPDATE users SET points = MAX(0, points + ?) WHERE id = ?').run(d, userId);
    // 重新读回 SQLite 实际产生的余额，用它算补偿额
    const after = db.prepare('SELECT points FROM users WHERE id = ?').get(userId).points;

    writeLog(userId, d, reason, ref);
    if (after !== before + d) {
      writeLog(userId, after - (before + d), '余额下限截断', ref);
    }
  });
}

/** 冲正一笔已发放的积分（建议被删除、兑换取消等） */
export function reversePoints(userId, amount, reason, ref) {
  awardPoints(userId, -Math.abs(Math.round(amount)), reason, ref);
}

/**
 * 用户之间的积分转移（例如：下载作品大图，积分归摄影师）。
 *
 * 与 awardPoints 的两处关键区别：
 * 1. 余额不足时**拒绝**，而不是截断到 0 —— 转移是"付款"，付不出就不能付
 * 2. 写两条流水（付款方 -N、收款方 +N），双方的账本各自仍然配平：
 *    SUM(point_logs.delta) === users.points 对每个用户都成立
 */
export function transferPoints(fromUserId, toUserId, amount, reason, ref) {
  const n = Math.round(amount);
  if (!n || n <= 0) throw new HttpError(400, '积分数额无效');
  if (fromUserId === toUserId) throw new HttpError(400, '不能给自己转账');
  return transaction(() => {
    const from = db.prepare('SELECT points FROM users WHERE id = ?').get(fromUserId);
    if (!from) throw new HttpError(404, '用户不存在');
    const to = db.prepare('SELECT id FROM users WHERE id = ?').get(toUserId);
    if (!to) throw new HttpError(404, '收款用户不存在');
    if (from.points < n) {
      throw new HttpError(400, `积分不足，还差 ${n - from.points} 分`, { need: n - from.points });
    }
    db.prepare('UPDATE users SET points = points - ? WHERE id = ?').run(n, fromUserId);
    db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(n, toUserId);
    writeLog(fromUserId, -n, reason, ref);
    writeLog(toUserId, n, reason, ref);
    return { from: fromUserId, to: toUserId, amount: n };
  });
}

export function pointsHistory(userId, limit = 30) {
  return db
    .prepare('SELECT id, delta, reason, ref_type, ref_id, created_at FROM point_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?')
    .all(userId, limit);
}
