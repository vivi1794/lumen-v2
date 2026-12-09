/**
 * 命题（设计文档 §3.1 主题挑战 / §3.2 练习场深化）。
 *
 * 一张 briefs 表用 kind 区分赛道：
 *   · theme  主题挑战 —— 管理员命题，窗口内带该标签的作品自动参赛，按点赞出榜
 *   · advice 诊断任务 / 构图练习 —— 作品由作者手动挂到命题下，带一句「我想问的问题」
 *
 * 不做两套结构近似的子系统。
 */
import { db, transaction } from './db.js';
import { HttpError } from './util.js';
import { awardPoints } from './points.js';

/** 主题挑战冠军一次性奖励 */
export const THEME_CHAMPION_POINTS = 200;

const KINDS = ['theme', 'advice'];

function now() {
  return Date.now();
}

/** 创建命题（管理员）。 */
export function createBrief({ kind = 'theme', title, brief = '', tag = '', startsAt = 0, endsAt = 0, createdBy }) {
  const k = KINDS.includes(kind) ? kind : 'theme';
  const t = String(title || '').trim();
  if (!t) throw new HttpError(400, '请填写命题标题');
  if (t.length > 60) throw new HttpError(400, '命题标题太长了');
  const start = Number(startsAt) || now();
  const end = Number(endsAt) || start + 7 * 24 * 3600 * 1000;
  if (end <= start) throw new HttpError(400, '结束时间要晚于开始时间');

  const info = db
    .prepare(
      `INSERT INTO briefs (kind, title, brief, tag, starts_at, ends_at, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    )
    .run(k, t, String(brief || '').slice(0, 1000), String(tag || '').trim().slice(0, 20), start, end, createdBy, now());
  return Number(info.lastInsertRowid);
}

/** 关闭命题（不再收作品，但已有记录与榜单保留）。 */
export function closeBrief(briefId) {
  const r = db.prepare("UPDATE briefs SET status = 'closed' WHERE id = ? AND status = 'active'").run(briefId);
  if (!r.changes) throw new HttpError(404, '命题不存在或已结束');
  return true;
}

/** 命题列表：进行中的在前，过期按结束时间倒序。 */
export function listBriefs({ kind = '', includeClosed = true, limit = 30 } = {}) {
  const where = [];
  const args = [];
  if (kind && KINDS.includes(kind)) {
    where.push('kind = ?');
    args.push(kind);
  }
  if (!includeClosed) where.push("status = 'active'");
  const sql = `SELECT * FROM briefs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, ends_at DESC LIMIT ?`;
  return db.prepare(sql).all(...args, limit).map(shapeBrief);
}

function shapeBrief(r) {
  const t = now();
  const live = r.status === 'active' && t >= r.starts_at && t <= r.ends_at;
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    brief: r.brief,
    tag: r.tag,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    status: r.status,
    live,
    createdBy: r.created_by,
    createdAt: r.created_at,
  };
}

/**
 * 取命题详情：含参赛作品与榜单。
 * 主题挑战按点赞排序出榜（设计文档 §3.1）。
 */
export function getBrief(briefId, { limit = 50 } = {}) {
  const r = db.prepare('SELECT * FROM briefs WHERE id = ?').get(briefId);
  if (!r) throw new HttpError(404, '命题不存在');
  const brief = shapeBrief(r);
  const entries = db
    .prepare(
      `SELECT be.work_id, be.note, be.created_at, w.title, w.thumb, w.file, w.kind, w.like_count,
              w.user_id, u.display_name, u.avatar_color
         FROM brief_entries be
         JOIN works w ON w.id = be.work_id
         JOIN users u ON u.id = w.user_id
        WHERE be.brief_id = ?
        ORDER BY w.like_count DESC, be.created_at ASC
        LIMIT ?`,
    )
    .all(briefId, limit);
  return {
    ...brief,
    entries: entries.map((e) => ({
      workId: e.work_id,
      note: e.note,
      createdAt: e.created_at,
      title: e.title,
      thumb: e.thumb,
      file: e.file,
      kind: e.kind,
      likes: e.like_count,
      author: { id: e.user_id, displayName: e.display_name, avatarColor: e.avatar_color },
    })),
    count: entries.length,
  };
}

/**
 * 把作品挂到命题下（作者自己的作品）。
 * 主题挑战走 `autoJoin`：窗口内带该标签的作品自动参赛，作者无需手动报名。
 */
export function joinBrief(briefId, workId, userId, note = '') {
  const b = db.prepare('SELECT * FROM briefs WHERE id = ?').get(briefId);
  if (!b) throw new HttpError(404, '命题不存在');
  if (b.status !== 'active') throw new HttpError(409, '命题已经结束了');
  const t = now();
  if (t < b.starts_at) throw new HttpError(409, '命题还没开始');
  if (t > b.ends_at) throw new HttpError(409, '命题已经结束');

  const w = db.prepare("SELECT * FROM works WHERE id = ? AND status = 'published'").get(workId);
  if (!w) throw new HttpError(404, '作品不存在');
  if (w.user_id !== userId) throw new HttpError(403, '只能挂自己的作品');

  db.prepare(
    `INSERT OR IGNORE INTO brief_entries (brief_id, work_id, note, created_at) VALUES (?, ?, ?, ?)`,
  ).run(briefId, workId, String(note || '').slice(0, 200), t);
  return true;
}

/**
 * 主题挑战自动收作品：发布作品时若带命题标签且在窗口内，自动算参赛。
 * 返回被自动加入的命题 id 列表（没有则空数组）。
 */
export function autoJoinByTag(userId, workId, tags) {
  const list = Array.isArray(tags) ? tags : [];
  if (!list.length) return [];
  const t = now();
  const briefs = db
    .prepare("SELECT id, tag FROM briefs WHERE kind = 'theme' AND status = 'active' AND starts_at <= ? AND ends_at >= ?")
    .all(t, t);
  const joined = [];
  for (const b of briefs) {
    if (!b.tag || !list.includes(b.tag)) continue;
    db.prepare(
      `INSERT OR IGNORE INTO brief_entries (brief_id, work_id, note, created_at) VALUES (?, ?, '', ?)`,
    ).run(b.id, workId, t);
    joined.push(b.id);
  }
  return joined;
}

/**
 * 结算主题挑战：按点赞第一名，一次性 +200 积分。
 *
 * 只发一次 —— 用 `point_logs` 的 ref_type='brief' 查是否已发过，
 * 重复结算不会再发第二笔。
 */
export function settleBrief(briefId) {
  return transaction(() => {
    const b = db.prepare('SELECT * FROM briefs WHERE id = ?').get(briefId);
    if (!b) throw new HttpError(404, '命题不存在');

    const champ = db
      .prepare(
        `SELECT be.work_id, w.user_id, w.like_count
           FROM brief_entries be JOIN works w ON w.id = be.work_id
          WHERE be.brief_id = ?
          ORDER BY w.like_count DESC, be.created_at ASC
          LIMIT 1`,
      )
      .get(briefId);
    if (!champ) {
      // 没人参赛也要把命题收尾 —— 管理员点了「结算」就是这一季到此为止，
      // 否则命题会一直挂在「进行中」里反复被结算。
      db.prepare("UPDATE briefs SET status = 'closed' WHERE id = ?").run(briefId);
      return { champion: null, points: 0 };
    }

    // 已经发过冠军奖励就不再发
    const paid = db
      .prepare("SELECT 1 AS ok FROM point_logs WHERE ref_type = 'brief' AND ref_id = ? AND delta > 0")
      .get(briefId);
    if (paid) {
      db.prepare("UPDATE briefs SET status = 'closed' WHERE id = ?").run(briefId);
      return { champion: champ.user_id, points: 0, alreadyPaid: true };
    }

    awardPoints(champ.user_id, THEME_CHAMPION_POINTS, `主题挑战冠军：${b.title}`, {
      type: 'brief',
      id: briefId,
    });
    db.prepare("UPDATE briefs SET status = 'closed' WHERE id = ?").run(briefId);
    return { champion: champ.user_id, points: THEME_CHAMPION_POINTS, workId: champ.work_id };
  });
}
