import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_LEXICON } from './moderation.js';
import { runMigrations } from './migrations.js';
import { SMS_CODE_MAX_ATTEMPTS } from './sms.js';
import { tierInfo } from './tiers.js';

const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA_DIR = process.env.GUANGYU_DATA || path.join(ROOT, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const DB_FILE = process.env.GUANGYU_DB || path.join(DATA_DIR, 'app.db');
export const db = new DatabaseSync(DB_FILE);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`);

// 建表与迁移：幂等，每次启动只应用未执行的版本。
// 必须在词库初始化之前执行——词库初始化要读写 lexicon 表。
export const appliedMigrations = runMigrations(db);

// ---------- 初始化默认词库（只做一次） ----------
const lexiconCount = db.prepare('SELECT COUNT(*) AS n FROM lexicon').get().n;
if (lexiconCount === 0) {
  const ins = db.prepare(
    'INSERT OR IGNORE INTO lexicon (word, level, category, enabled, created_at) VALUES (?, ?, ?, 1, ?)',
  );
  const t = Date.now();
  for (const [word, level, category] of DEFAULT_LEXICON) ins.run(word, level, category, t);
}

/**
 * 事务：可重入。
 *   最外层：BEGIN IMMEDIATE … COMMIT，出错 ROLLBACK（整体回滚）
 *   内  层：SAVEPOINT … RELEASE，出错 ROLLBACK TO + RELEASE 后继续向上抛，
 *           由外层做整体 ROLLBACK。
 * 内层不执行 BEGIN IMMEDIATE——那会抛 "cannot start a transaction within a transaction"。
 */
let txDepth = 0;
let txSeq = 0;

/** 回滚当前层：最外层整体 ROLLBACK，内层回滚到 SAVEPOINT 后释放 */
function rollbackLayer(depth, name) {
  try {
    if (depth === 0) db.exec('ROLLBACK');
    else {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
    }
  } catch {
    // 回滚本身失败不掩盖原始异常
  }
}

export function transaction(fn) {
  const depth = txDepth;
  const name = `gy_sp_${depth}_${txSeq++}`;

  if (depth === 0) db.exec('BEGIN IMMEDIATE');
  else db.exec(`SAVEPOINT ${name}`);
  txDepth = depth + 1;

  let out;
  try {
    out = fn();
  } catch (err) {
    txDepth = depth;
    rollbackLayer(depth, name);
    throw err;
  }

  txDepth = depth;
  try {
    if (depth === 0) db.exec('COMMIT');
    else db.exec(`RELEASE ${name}`);
  } catch (err) {
    rollbackLayer(depth, name);
    throw err;
  }
  return out;
}

const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

// ---------------- 用户 ----------------
export const users = {
  create({ username, passwordHash, displayName, avatarColor }) {
    const t = Date.now();
    const info = db
      .prepare(
        `INSERT INTO users (username, password_hash, display_name, avatar_color, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(username, passwordHash, displayName, avatarColor, t);
    return Number(info.lastInsertRowid);
  },
  byUsername(username) {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  },
  byId(id) {
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  },
  update(id, { displayName, bio, avatarColor }) {
    db.prepare(
      `UPDATE users SET
        display_name = COALESCE(?, display_name),
        bio = COALESCE(?, bio),
        avatar_color = COALESCE(?, avatar_color)
       WHERE id = ?`,
    ).run(displayName ?? null, bio ?? null, avatarColor ?? null, id);
  },
  setStatus(id, status) {
    db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
  },
  setRole(id, role) {
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  },
  /** 绑定手机号（未验证状态） */
  setPhone(id, phone) {
    db.prepare('UPDATE users SET phone = ?, phone_verified_at = 0 WHERE id = ?').run(phone, id);
  },
  /** 标记手机号已验证 */
  verifyPhone(id) {
    db.prepare('UPDATE users SET phone_verified_at = ? WHERE id = ?').run(Date.now(), id);
  },
  /** 解除手机号绑定 */
  clearPhone(id) {
    db.prepare("UPDATE users SET phone = '', phone_verified_at = 0 WHERE id = ?").run(id);
  },
  byPhone(phone) {
    // 注意：空串要用单引号，双引号会被 SQLite 当成标识符
    return db.prepare("SELECT * FROM users WHERE phone = ? AND phone <> ''").get(String(phone || ''));
  },
  /** 标记已实名 */
  setVerified(id, at = Date.now()) {
    db.prepare('UPDATE users SET verified_at = ? WHERE id = ?').run(at, id);
  },
  clearVerified(id) {
    db.prepare('UPDATE users SET verified_at = 0 WHERE id = ?').run(id);
  },
  /** 改密码 */
  setPassword(id, passwordHash) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, id);
  },
  list({ q = '', limit = 50, offset = 0 }) {
    const like = `%${likeEscape(q)}%`;
    return db
      .prepare(
        `SELECT u.*,
          (SELECT COUNT(*) FROM works w WHERE w.user_id = u.id AND w.status = 'published') AS work_count
         FROM users u
         WHERE (? = '' OR u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')
         ORDER BY u.id DESC LIMIT ? OFFSET ?`,
      )
      .all(q, like, like, limit, offset);
  },
  count() {
    return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  },
  /** 公开的用户检索（用于 PK 选对手） */
  listPublic({ q = '', limit = 20, excludeId = 0 } = {}) {
    const like = `%${likeEscape(q)}%`;
    return db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_color, u.rating, u.rating_ai, u.points, u.wins, u.losses,
           (SELECT COUNT(*) FROM works w WHERE w.user_id = u.id AND w.status = 'published') AS work_count
         FROM users u
         WHERE u.status = 'active' AND u.id != ?
           AND (? = '' OR u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')
         ORDER BY u.rating DESC, u.id ASC LIMIT ?`,
      )
      .all(excludeId, q, like, like, limit);
  },
  ladder(limit = 30) {
    return db
      .prepare(
        `SELECT id, username, display_name, avatar_color, rating, points, wins, losses, battle_count
         FROM users WHERE status = 'active' AND battle_count > 0
         ORDER BY rating DESC, wins DESC LIMIT ?`,
      )
      .all(limit);
  },
  /**
   * 排名。lane='aigc' 时按 AIGC 赛道的独立分数排名（只统计打过 AIGC 赛道对局的人）。
   */
  rankOf(userId, lane = 'real') {
    if (lane === 'aigc') {
      const me = db.prepare('SELECT rating_ai FROM users WHERE id = ?').get(userId);
      if (!me) return null;
      const n = db
        .prepare('SELECT COUNT(*) AS n FROM users WHERE status = ? AND battle_count_ai > 0 AND rating_ai > ?')
        .get('active', me.rating_ai).n;
      return { rank: n + 1, rating: me.rating_ai };
    }
    const me = db.prepare('SELECT rating FROM users WHERE id = ?').get(userId);
    if (!me) return null;
    const n = db
      .prepare('SELECT COUNT(*) AS n FROM users WHERE status = ? AND rating > ?')
      .get('active', me.rating).n;
    return { rank: n + 1, rating: me.rating };
  },
};

// ---------------- 会话 ----------------
export const sessions = {
  create({ token, userId, ttlMs }) {
    const t = Date.now();
    db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      token,
      userId,
      t,
      t + ttlMs,
    );
  },
  find(token) {
    if (!token) return null;
    const row = db
      .prepare(
        `SELECT s.token, s.expires_at, u.* FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = ?`,
      )
      .get(token);
    if (!row) return null;
    if (row.expires_at < Date.now()) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    return row;
  },
  destroy(token) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  },
  /**
   * 踢掉某个用户的**其他**会话（保留 keepToken 那个）。
   * 改密码后必须调用：密码泄露过，所有旧会话都应失效。
   */
  destroyAllFor(userId, keepToken = '') {
    const info = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, keepToken || '');
    return Number(info.changes || 0);
  },
  countFor(userId) {
    return db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(userId).n;
  },
  purgeExpired() {
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  },
};

// ---------------- 作品 ----------------
const workSelect = `
  SELECT w.*, u.username, u.display_name, u.avatar_color, u.status AS author_status,
         u.rating AS author_rating, u.rating_ai AS author_rating_ai
  FROM works w JOIN users u ON u.id = w.user_id
`;

export const works = {
  create(w) {
    const info = db
      .prepare(
        `INSERT INTO works (user_id, title, description, tags, camera, lens, aperture, shutter, iso,
                            file, file_md, thumb, color, width, height, status, kind,
                            download_policy, download_points, moderation_status, moderation_note, created_at,
                            media_type, is_ai, ai_tool, ai_note, video_url, duration, video_bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        w.userId,
        w.title,
        w.description,
        JSON.stringify(w.tags || []),
        w.camera || '',
        w.lens || '',
        w.aperture || '',
        w.shutter || '',
        w.iso || '',
        w.file,
        w.fileMd || '',
        w.thumb,
        w.color || '#1a1a1a',
        w.width || 0,
        w.height || 0,
        w.status || 'published',
        w.kind === 'practice' ? 'practice' : 'showcase',
        w.downloadPolicy || 'none',
        w.downloadPoints || 0,
        w.moderationStatus || 'ok',
        w.moderationNote || '',
        Date.now(),
        // 媒体形态与赛道归属（迁移 v17）
        w.mediaType === 'video' ? 'video' : 'photo',
        w.isAi ? 1 : 0,
        w.aiTool || '',
        w.aiNote || '',
        w.videoUrl || '',
        w.duration || 0,
        w.videoBytes || 0,
      );
    return Number(info.lastInsertRowid);
  },
  /** 管理员审核队列：待审作品 */
  pendingReview(limit = 50) {
    return db
      .prepare(
        `SELECT w.*, u.username, u.display_name, u.avatar_color
         FROM works w JOIN users u ON u.id = w.user_id
         WHERE w.moderation_status = 'pending' AND w.status = 'published'
         ORDER BY w.created_at ASC LIMIT ?`,
      )
      .all(limit)
      .map((r) => shapeWork(r, 0));
  },
  /** 审核动作：放行 / 驳回 */
  moderate(id, action, moderatorId, note = '') {
    const status = action === 'reject' ? 'rejected' : 'ok';
    db.prepare(
      'UPDATE works SET moderation_status = ?, moderation_note = ?, moderated_by = ?, moderated_at = ? WHERE id = ?',
    ).run(status, String(note || '').slice(0, 200), moderatorId, Date.now(), id);
    return db.prepare('SELECT * FROM works WHERE id = ?').get(id);
  },
  list({ viewerId = 0, sort = 'latest', tag = '', q = '', authorId = 0, kind = '', media = '', ai = '', limit = 24, offset = 0, isAdmin = false }) {
    const where = [`w.status = 'published'`, `u.status = 'active'`];
    const args = [];
    // 待审作品（先审后发）：**只有作者本人与管理员能看见**。
    // 别人在 feed 里看不到它，它也不进作品数与标签统计。
    if (!isAdmin) {
      where.push("(w.moderation_status != 'pending' OR w.user_id = ?)");
      args.push(viewerId);
    }
    if (kind === 'practice' || kind === 'showcase') {
      where.push('w.kind = ?');
      args.push(kind);
    }
    // 媒体形态：photo / video（与 is_ai 正交 —— 实拍视频也归 real 赛道）
    if (media === 'photo' || media === 'video') {
      where.push('w.media_type = ?');
      args.push(media);
    }
    // 赛道归属：ai=1 只看 AI 作品，ai=0 只看实拍作品，空 = 不限
    if (ai === '1') where.push('w.is_ai = 1');
    else if (ai === '0') where.push('w.is_ai = 0');
    if (tag) {
      where.push(`w.tags LIKE ? ESCAPE '\\'`);
      args.push(`%"${likeEscape(tag)}"%`);
    }
    if (q) {
      const like = `%${likeEscape(q)}%`;
      where.push(
        `(w.title LIKE ? ESCAPE '\\' OR w.description LIKE ? ESCAPE '\\' OR w.tags LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')`,
      );
      args.push(like, like, like, like);
    }
    if (authorId) {
      where.push('w.user_id = ?');
      args.push(authorId);
    }
    const order =
      sort === 'hot'
        ? 'ORDER BY (w.like_count * 4 + w.comment_count * 6) DESC, w.created_at DESC'
        : sort === 'advice'
          ? 'ORDER BY w.comment_count DESC, w.created_at DESC'
          : 'ORDER BY w.created_at DESC';
    const rows = db
      .prepare(`${workSelect} WHERE ${where.join(' AND ')} ${order} LIMIT ? OFFSET ?`)
      .all(...args, limit + 1, offset);
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map((r) => shapeWork(r, viewerId));
    return { items, hasMore };
  },
  byId(id, viewerId = 0) {
    const row = db.prepare(`${workSelect} WHERE w.id = ?`).get(id);
    if (!row) return null;
    return shapeWork(row, viewerId);
  },
  /**
   * 下载用：拿**未经门槛屏蔽**的原始大图信息。
   * 调用方必须自己校验门槛（作者是否开放、积分是否够），不能直接暴露给前端。
   */
  rawForDownload(id) {
    const r = db
      .prepare(
        `SELECT id, title, user_id, file, video_url, media_type, download_policy, download_points, status
         FROM works WHERE id = ?`,
      )
      .get(id);
    return r || null;
  },
  setDownloadPolicy(id, policy, points) {
    db.prepare('UPDATE works SET download_policy = ?, download_points = ? WHERE id = ?').run(policy, points, id);
  },
  setStatus(id, status) {
    db.prepare('UPDATE works SET status = ? WHERE id = ?').run(status, id);
  },
  /** 取消采纳：作品作者撤回某条建议时调用。命中返回 true。 */
  clearBestAdvice(workId, commentId) {
    const r = db
      .prepare('UPDATE works SET best_advice_id = 0, best_advice_awarded = 0 WHERE id = ? AND best_advice_id = ?')
      .run(workId, commentId);
    if (r.changes > 0) {
      db.prepare('UPDATE comments SET is_best = 0 WHERE id = ?').run(commentId);
      return true;
    }
    return false;
  },
  /**
   * 下架作品（软删除）——**作者删除与管理员下架共用同一个原语**。
   *
   * 不做物理删除——battles.work_a 外键是 ON DELETE CASCADE，
   * 物理删除会连带抹掉已结算的对决记录，而用户段位与积分不会回滚。
   * 文件保留，由管理员的后台清理动作负责删除。
   *
   * 一并承担 v1 里由物理删除的级联顺带完成的事：
   * ① 该作品的评论一并软删除（v1 物理删除会 CASCADE 掉评论；
   *    不软删的话，管理员因违规移除作品后，其评论仍可被查到 —— 审核语义回退）
   * ② deleted_at 只在**首次**下架时写入（重复下架不刷新时间戳）
   * ③ 「已被采纳」的事实作废（best_advice_id / best_advice_awarded 清空）
   *
   * 冲正信息（是否冲正、冲多少由上层决定）：
   *   bestAdviceId / bestAdviceUserId —— 被采纳的那条建议（= 要冲正的 30 分的归属人）
   *   hasAward —— 账上**确实有一笔** ref_type='best_advice' AND ref_id=<commentId> AND delta>0
   *               的发放流水。只有它为 true 时才允许冲正：
   *               v1 老库的发放行没有 ref_type/ref_id（v2 才加），配不上 → 不冲正，
   *               否则会出现「扣了用户可能从没拿到的分」的孤儿扣分。
   *   adoptUnresolved —— 作品有「已采纳」标记，但建议评论行已不存在：
   *               认不出建议者是谁 → 不冲正，**也不清标记**（清了就等于静默吞掉那笔 +30）。
   *
   * 冲正由 server.js 调用 lib/points.js 的 reversePoints 完成：
   * lib/db.js 不能 import lib/points.js，否则会形成 db.js ↔ points.js 循环依赖。
   */
  takeDown(id) {
    return transaction(() => {
      const w = db.prepare('SELECT best_advice_id, best_advice_awarded FROM works WHERE id = ?').get(id);
      let bestAdviceId = 0;
      let bestAdviceUserId = 0;
      let adoptUnresolved = false;
      if (w?.best_advice_id && w.best_advice_awarded) {
        const c = comments.byId(w.best_advice_id);
        if (c) {
          bestAdviceId = c.id;
          bestAdviceUserId = c.user_id;
        } else {
          adoptUnresolved = true;
        }
      }
      db.prepare("UPDATE comments SET status = 'deleted' WHERE work_id = ? AND status = 'published'").run(id);
      if (bestAdviceId) db.prepare('UPDATE comments SET is_best = 0 WHERE id = ?').run(bestAdviceId);
      const n = db
        .prepare("SELECT COUNT(*) AS n FROM comments WHERE work_id = ? AND status = 'published'")
        .get(id).n;
      db.prepare('UPDATE works SET comment_count = ? WHERE id = ?').run(n, id);
      // 采纳关系作废（认不出建议者时保留标记，避免静默吞掉那笔 +30）
      if (!adoptUnresolved) {
        db.prepare('UPDATE works SET best_advice_id = 0, best_advice_awarded = 0 WHERE id = ?').run(id);
      }
      // deleted_at 只在首次下架时写入
      db.prepare(
        "UPDATE works SET status = 'removed', deleted_at = CASE WHEN deleted_at = 0 THEN ? ELSE deleted_at END WHERE id = ?",
      ).run(Date.now(), id);
      const hasAward = bestAdviceId
        ? Boolean(
            db
              .prepare(
                "SELECT 1 AS ok FROM point_logs WHERE ref_type = 'best_advice' AND ref_id = ? AND delta > 0 LIMIT 1",
              )
              .get(bestAdviceId),
          )
        : false;
      return { bestAdviceId, bestAdviceUserId, hasAward, adoptUnresolved };
    });
  },
  /** 清掉「已被采纳」标记（采纳关系作废）——管理员下架时无条件执行 */
  clearAdoptMark(id) {
    db.prepare('UPDATE works SET best_advice_id = 0, best_advice_awarded = 0 WHERE id = ?').run(id);
  },
  countByUser(userId, viewerId = 0) {
    return db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(like_count), 0) AS likes
         FROM works WHERE user_id = ? AND status = 'published'`,
      )
      .get(userId);
  },
  countAll(status) {
    if (status) return db.prepare('SELECT COUNT(*) AS n FROM works WHERE status = ?').get(status).n;
    return db.prepare('SELECT COUNT(*) AS n FROM works WHERE status = ?').get('published').n;
  },
  /** 标签统计。media / ai 与 list 用同一套正交过滤条件，保证标签页的标签与作品对得上 */
  addTagStats(limit = 12, kind = '', media = '', ai = '') {
    const where = ["status = 'published'"];
    const args = [];
    if (kind === 'practice' || kind === 'showcase') {
      where.push('kind = ?');
      args.push(kind);
    }
    if (media === 'photo' || media === 'video') {
      where.push('media_type = ?');
      args.push(media);
    }
    if (ai === '1') where.push('is_ai = 1');
    else if (ai === '0') where.push('is_ai = 0');
    const rows = db.prepare(`SELECT tags FROM works WHERE ${where.join(' AND ')}`).all(...args);
    const counter = new Map();
    for (const r of rows) {
      let tags = [];
      try {
        tags = JSON.parse(r.tags);
      } catch {
        tags = [];
      }
      for (const t of tags) counter.set(t, (counter.get(t) || 0) + 1);
    }
    return [...counter.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([tag, count]) => ({ tag, count }));
  },
};

function shapeWork(r, viewerId) {
  const uid = Number(viewerId) || 0;
  let tags = [];
  try {
    tags = JSON.parse(r.tags);
  } catch {
    tags = [];
  }
  // 积分门槛保护的是 1800px 大图档。
  // 门槛生效时，大图 URL 不能出现在响应里 —— 否则知道地址就能直接拿走，门槛形同虚设。
  // 谁能拿到：作者本人、管理员、已经付费下载过的人。
  // 视频作品的「大图档」是原片：门槛管的是 video_url，封面（poster）照常可见。
  const policy = r.download_policy || 'none';
  const mediaType = r.media_type || 'photo';
  let file = r.file;
  let videoUrl = r.video_url || '';
  if (policy === 'points' && uid && r.user_id !== uid) {
    const viewer = db.prepare('SELECT role FROM users WHERE id = ?').get(uid);
    const isAdmin = viewer?.role === 'admin';
    if (!isAdmin) {
      const paid = db
        .prepare('SELECT 1 AS ok FROM work_downloads WHERE work_id = ? AND user_id = ? AND cost > 0')
        .get(r.id, uid);
      if (!paid) {
        if (mediaType === 'video') videoUrl = '';
        else file = '';
      }
    }
  }
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    kind: r.kind || 'showcase',
    tags,
    camera: r.camera,
    lens: r.lens,
    aperture: r.aperture,
    shutter: r.shutter,
    iso: r.iso,
    file: file,
    fileMd: r.file_md || '',
    thumb: r.thumb,
    // 媒体形态：photo / video。与 is_ai 正交。
    mediaType,
    // 赛道归属：0 实拍 / 1 AI 生成。角标不可隐藏，所以直接进响应体。
    isAi: r.is_ai ? 1 : 0,
    lane: r.is_ai ? 'aigc' : 'real',
    aiTool: r.ai_tool || '',
    aiNote: r.ai_note || '',
    videoUrl,
    duration: r.duration || 0,
    videoBytes: r.video_bytes || 0,
    downloadPolicy: r.download_policy || 'none',
    downloadPoints: r.download_points || 0,
    color: r.color,
    width: r.width,
    height: r.height,
    status: r.status,
    // 审核状态：pending（待审）| ok | rejected。只有作者与管理员会看到非 ok 的。
    moderationStatus: r.moderation_status || 'ok',
    moderationNote: r.moderation_note || '',
    likeCount: r.like_count,
    commentCount: r.comment_count,
    createdAt: r.created_at,
    author: {
      id: r.user_id,
      username: r.username,
      displayName: r.display_name,
      avatarColor: r.avatar_color,
      // 段位按**当前赛道的分数**取：AIGC 作品挂 AIGC 榜的段位，实拍挂实拍榜的。
      // 两套段位各看各的，不能混 —— 这是赛道隔离在界面上的体现。
      rating: r.is_ai ? r.author_rating_ai : r.author_rating,
      tier: tierInfo(r.is_ai ? r.author_rating_ai : r.author_rating).name,
      tierColor: tierInfo(r.is_ai ? r.author_rating_ai : r.author_rating).color,
    },
    liked: uid
      ? Boolean(db.prepare('SELECT 1 FROM likes WHERE user_id = ? AND work_id = ?').get(uid, r.id))
      : false,
    bookmarked: uid
      ? Boolean(db.prepare('SELECT 1 FROM bookmarks WHERE user_id = ? AND work_id = ?').get(uid, r.id))
      : false,
  };
}

export const likes = {
  toggle(userId, workId) {
    return transaction(() => {
      const exists = db.prepare('SELECT 1 FROM likes WHERE user_id = ? AND work_id = ?').get(userId, workId);
      if (exists) {
        db.prepare('DELETE FROM likes WHERE user_id = ? AND work_id = ?').run(userId, workId);
      } else {
        db.prepare('INSERT INTO likes (user_id, work_id, created_at) VALUES (?, ?, ?)').run(
          userId,
          workId,
          Date.now(),
        );
      }
      const n = db.prepare('SELECT COUNT(*) AS n FROM likes WHERE work_id = ?').get(workId).n;
      db.prepare('UPDATE works SET like_count = ? WHERE id = ?').run(n, workId);
      return { liked: !exists, likeCount: n };
    });
  },
};

export const bookmarks = {
  toggle(userId, workId) {
    const exists = db
      .prepare('SELECT 1 FROM bookmarks WHERE user_id = ? AND work_id = ?')
      .get(userId, workId);
    if (exists) {
      db.prepare('DELETE FROM bookmarks WHERE user_id = ? AND work_id = ?').run(userId, workId);
      return { bookmarked: false };
    }
    db.prepare('INSERT INTO bookmarks (user_id, work_id, created_at) VALUES (?, ?, ?)').run(
      userId,
      workId,
      Date.now(),
    );
    return { bookmarked: true };
  },
  listByUser(userId, limit = 50) {
    return db
      .prepare(
        `SELECT w.*, u.username, u.display_name, u.avatar_color
         FROM bookmarks b JOIN works w ON w.id = b.work_id JOIN users u ON u.id = w.user_id
         WHERE b.user_id = ? AND w.status = 'published'
         ORDER BY b.created_at DESC LIMIT ?`,
      )
      .all(userId, limit)
      .map((r) => shapeWork(r, userId));
  },
};

// ---------------- 评论 ----------------
export const comments = {
  create({ workId, userId, parentId, content, kind = 'comment' }) {
    return transaction(() => {
      const info = db
        .prepare(
          'INSERT INTO comments (work_id, user_id, parent_id, content, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(workId, userId, parentId ?? null, content, kind === 'advice' ? 'advice' : 'comment', Date.now());
      const n = db.prepare("SELECT COUNT(*) AS n FROM comments WHERE work_id = ? AND status = 'published'").get(workId).n;
      db.prepare('UPDATE works SET comment_count = ? WHERE id = ?').run(n, workId);
      return Number(info.lastInsertRowid);
    });
  },
  list(workId, { limit = 100 } = {}) {
    return db
      .prepare(
        `SELECT c.*, u.username, u.display_name, u.avatar_color, u.status AS author_status,
                p.content AS parent_content, pu.display_name AS parent_display_name
         FROM comments c
         JOIN users u ON u.id = c.user_id
         LEFT JOIN comments p ON p.id = c.parent_id
         LEFT JOIN users pu ON pu.id = p.user_id
         WHERE c.work_id = ? AND c.status = 'published'
         ORDER BY c.is_best DESC, c.helpful DESC, c.created_at ASC LIMIT ?`,
      )
      .all(workId, limit)
      .map(shapeComment);
  },
  byIdPublic(id) {
    const r = db
      .prepare(
        `SELECT c.*, u.username, u.display_name, u.avatar_color,
                p.content AS parent_content, pu.display_name AS parent_display_name
         FROM comments c
         JOIN users u ON u.id = c.user_id
         LEFT JOIN comments p ON p.id = c.parent_id
         LEFT JOIN users pu ON pu.id = p.user_id
         WHERE c.id = ?`,
      )
      .get(id);
    return r ? shapeComment(r) : null;
  },
  byId(id) {
    return db.prepare('SELECT * FROM comments WHERE id = ?').get(id);
  },
  setStatus(id, status) {
    db.prepare('UPDATE comments SET status = ? WHERE id = ?').run(status, id);
  },
  /**
   * 软删除评论：标记 status='deleted'，不物理删除。
   * 物理删除会连带抹掉 is_best 标记，导致「删除后重新采纳」重复发分。
   * 返回 { workId, wasBest, adviceUserId } 供上层冲正积分。
   */
  remove(id) {
    const c = comments.byId(id);
    if (!c) return null;
    return transaction(() => {
      db.prepare("UPDATE comments SET status = 'deleted' WHERE id = ?").run(id);
      const n = db
        .prepare("SELECT COUNT(*) AS n FROM comments WHERE work_id = ? AND status = 'published'")
        .get(c.work_id).n;
      db.prepare('UPDATE works SET comment_count = ? WHERE id = ?').run(n, c.work_id);
      const work = db.prepare('SELECT best_advice_id FROM works WHERE id = ?').get(c.work_id);
      const wasBest = Boolean(work && work.best_advice_id === id);
      return { workId: c.work_id, wasBest, adviceUserId: c.user_id };
    });
  },
  countAll() {
    return db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status = 'published'").get().n;
  },
  /** 「这条建议有用」：每人每条只能点一次，可取消 */
  toggleHelpful(commentId, userId) {
    return transaction(() => {
      const exists = db
        .prepare('SELECT 1 FROM comment_helpful WHERE comment_id = ? AND user_id = ?')
        .get(commentId, userId);
      if (exists) {
        db.prepare('DELETE FROM comment_helpful WHERE comment_id = ? AND user_id = ?').run(commentId, userId);
      } else {
        db.prepare('INSERT INTO comment_helpful (comment_id, user_id, created_at) VALUES (?, ?, ?)').run(
          commentId,
          userId,
          Date.now(),
        );
      }
      const n = db.prepare('SELECT COUNT(*) AS n FROM comment_helpful WHERE comment_id = ?').get(commentId).n;
      db.prepare('UPDATE comments SET helpful = ? WHERE id = ?').run(n, commentId);
      return { helpful: n, on: !exists };
    });
  },
  /**
   * 作者采纳最佳建议：同一作品只采纳一条
   * 校验顺序（控制方验收要点）：作品状态先判、输入合法性后判
   *   404 目标不存在 → 404 作品不存在 → 409 作品已被采纳过 → 400 非建议类型 → 400 自采纳
   * 「已被采纳」是作品的状态，作品一旦采纳过，任何再次采纳的尝试都统一报 409。
   * 判定「已被采纳」用 works.best_advice_id（权威来源），不依赖 comments.is_best 标记。
   */
  setBest(workId, commentId) {
    return transaction(() => {
      const target = db
        .prepare("SELECT * FROM comments WHERE id = ? AND work_id = ? AND status = 'published'")
        .get(commentId, workId);
      if (!target) throw Object.assign(new Error('建议不存在'), { status: 404 });

      const work = db.prepare('SELECT user_id, best_advice_id FROM works WHERE id = ?').get(workId);
      if (!work) throw Object.assign(new Error('作品不存在'), { status: 404 });
      if (work.best_advice_id) throw Object.assign(new Error('这个作品已经采纳过建议了'), { status: 409 });

      if (target.kind !== 'advice') throw Object.assign(new Error('只能采纳「建议」类型的评论'), { status: 400 });
      if (target.user_id === work.user_id) throw Object.assign(new Error('不能采纳自己写的建议'), { status: 400 });

      db.prepare('UPDATE comments SET is_best = 1 WHERE id = ?').run(commentId);
      db.prepare('UPDATE works SET best_advice_id = ?, best_advice_awarded = 1 WHERE id = ?').run(commentId, workId);
      return target;
    });
  },
  bestOf(workId) {
    return db.prepare('SELECT * FROM comments WHERE work_id = ? AND is_best = 1').get(workId) || null;
  },
};

function shapeComment(r) {
  return {
    id: r.id,
    content: r.content,
    createdAt: r.created_at,
    kind: r.kind || 'comment',
    isBest: !!r.is_best,
    helpful: r.helpful || 0,
    parentId: r.parent_id,
    parentExcerpt: r.parent_content ? String(r.parent_content).slice(0, 60) : null,
    parentAuthor: r.parent_display_name || null,
    author: {
      id: r.user_id,
      username: r.username,
      displayName: r.display_name,
      avatarColor: r.avatar_color,
    },
  };
}

// ---------------- 线下活动 ----------------
function shapeEvent(r, viewerId = 0) {
  const uid = Number(viewerId) || 0;
  const going = db
    .prepare("SELECT COUNT(*) AS n FROM event_signups WHERE event_id = ? AND status = 'going'")
    .get(r.id).n;
  return {
    id: r.id,
    title: r.title,
    cover: r.cover,
    city: r.city,
    venue: r.venue,
    address: r.address,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    capacity: r.capacity,
    feeCents: r.fee_cents,
    description: r.description,
    status: r.status,
    checkinCode: r.checkin_code,
    createdAt: r.created_at,
    goingCount: going,
    remaining: r.capacity > 0 ? Math.max(0, r.capacity - going) : null,
    isFull: r.capacity > 0 && going >= r.capacity,
    joined: uid
      ? Boolean(
          db
            .prepare("SELECT 1 FROM event_signups WHERE event_id = ? AND user_id = ? AND status = 'going'")
            .get(r.id, uid),
        )
      : false,
    host: r.host_name
      ? { id: r.creator_id, displayName: r.host_name, avatarColor: r.host_color }
      : null,
  };
}

const eventSelect = `
  SELECT e.*, u.display_name AS host_name, u.avatar_color AS host_color
  FROM events e JOIN users u ON u.id = e.creator_id
`;

export const events = {
  create(e) {
    const info = db
      .prepare(
        `INSERT INTO events (creator_id, title, cover, city, venue, address, starts_at, ends_at,
                             capacity, fee_cents, description, status, checkin_code, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.creatorId,
        e.title,
        e.cover || '',
        e.city || '',
        e.venue || '',
        e.address || '',
        e.startsAt,
        e.endsAt || 0,
        e.capacity || 0,
        e.feeCents || 0,
        e.description || '',
        e.status || 'published',
        e.checkinCode || '',
        Date.now(),
      );
    return Number(info.lastInsertRowid);
  },
  list({ scope = 'upcoming', viewerId = 0, city = '', limit = 30, includeDrafts = false }) {
    const t = Date.now();
    const where = [];
    const args = [];
    if (!includeDrafts) where.push(`e.status = 'published'`);
    if (scope === 'upcoming') {
      where.push('(e.ends_at > ? OR (e.ends_at = 0 AND e.starts_at > ?))');
      args.push(t, t - 6 * 3600_000);
    } else if (scope === 'past') {
      where.push('(e.ends_at > 0 AND e.ends_at <= ?) OR (e.ends_at = 0 AND e.starts_at <= ?)');
      args.push(t, t);
    }
    if (city) {
      where.push('e.city = ?');
      args.push(city);
    }
    const sql = `${eventSelect} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY ${scope === 'past' ? 'e.starts_at DESC' : 'e.starts_at ASC'} LIMIT ?`;
    return db
      .prepare(sql)
      .all(...args, limit)
      .map((r) => shapeEvent(r, viewerId));
  },
  byId(id, viewerId = 0) {
    const r = db.prepare(`${eventSelect} WHERE e.id = ?`).get(id);
    return r ? shapeEvent(r, viewerId) : null;
  },
  update(id, patch) {
    const fields = {
      title: 'title',
      cover: 'cover',
      city: 'city',
      venue: 'venue',
      address: 'address',
      startsAt: 'starts_at',
      endsAt: 'ends_at',
      capacity: 'capacity',
      feeCents: 'fee_cents',
      description: 'description',
      status: 'status',
      checkinCode: 'checkin_code',
    };
    for (const [k, col] of Object.entries(fields)) {
      if (patch[k] !== undefined) {
        db.prepare(`UPDATE events SET ${col} = ? WHERE id = ?`).run(patch[k], id);
      }
    }
  },
  remove(id) {
    db.prepare('DELETE FROM events WHERE id = ?').run(id);
  },
  signup(eventId, userId, note = '') {
    return transaction(() => {
      const ev = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
      if (!ev) throw Object.assign(new Error('活动不存在'), { status: 404 });
      const existing = db
        .prepare('SELECT * FROM event_signups WHERE event_id = ? AND user_id = ?')
        .get(eventId, userId);
      if (existing && existing.status === 'going') {
        db.prepare("UPDATE event_signups SET status = 'cancelled' WHERE id = ?").run(existing.id);
        return { joined: false, message: '已取消报名' };
      }
      const going = db
        .prepare("SELECT COUNT(*) AS n FROM event_signups WHERE event_id = ? AND status = 'going'")
        .get(eventId).n;
      if (ev.capacity > 0 && going >= ev.capacity) {
        throw Object.assign(new Error('名额已满，可以关注主办方下一场活动'), { status: 409 });
      }
      if (existing) {
        db.prepare("UPDATE event_signups SET status = 'going', note = ?, created_at = ? WHERE id = ?").run(
          note,
          Date.now(),
          existing.id,
        );
      } else {
        db.prepare(
          "INSERT INTO event_signups (event_id, user_id, status, note, created_at) VALUES (?, ?, 'going', ?, ?)",
        ).run(eventId, userId, note, Date.now());
      }
      return { joined: true, message: '报名成功' };
    });
  },
  attendees(eventId, limit = 100) {
    return db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_color, s.created_at, s.note
         FROM event_signups s JOIN users u ON u.id = s.user_id
         WHERE s.event_id = ? AND s.status = 'going'
         ORDER BY s.created_at ASC LIMIT ?`,
      )
      .all(eventId, limit);
  },
  mine(userId) {
    return db
      .prepare(
        `SELECT e.*, u.display_name AS host_name, u.avatar_color AS host_color, s.status AS signup_status
         FROM event_signups s JOIN events e ON e.id = s.event_id JOIN users u ON u.id = e.creator_id
         WHERE s.user_id = ? AND s.status = 'going' ORDER BY e.starts_at ASC`,
      )
      .all(userId)
      .map((r) => shapeEvent(r, userId));
  },
  countUpcoming() {
    return db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE status = 'published' AND starts_at > ?")
      .get(Date.now()).n;
  },
};

// ---------------- 举报与审核日志 ----------------
export const reports = {
  create({ targetType, targetId, reporterId, reason }) {
    db.prepare(
      'INSERT INTO reports (target_type, target_id, reporter_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(targetType, targetId, reporterId, reason, Date.now());
  },
  list(status = 'open', limit = 100) {
    return db
      .prepare(
        `SELECT r.*, u.display_name AS reporter_name, u.username AS reporter_username
         FROM reports r JOIN users u ON u.id = r.reporter_id
         WHERE (? = '' OR r.status = ?) ORDER BY r.created_at DESC LIMIT ?`,
      )
      .all(status, status, limit)
      .map((r) => ({ ...r, target: resolveTarget(r.target_type, r.target_id) }));
  },
  resolve(id, resolverId, status) {
    db.prepare('UPDATE reports SET status = ?, resolver_id = ?, resolved_at = ? WHERE id = ?').run(
      status,
      resolverId,
      Date.now(),
      id,
    );
  },
  openCount() {
    return db.prepare("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").get().n;
  },
};

function resolveTarget(type, id) {
  if (type === 'work') {
    const w = db
      .prepare('SELECT w.id, w.title, w.thumb, w.status, u.display_name AS author FROM works w JOIN users u ON u.id = w.user_id WHERE w.id = ?')
      .get(id);
    return w ? { type, id, label: w.title, thumb: w.thumb, status: w.status, author: w.author } : { type, id, label: '已删除' };
  }
  if (type === 'comment') {
    const c = db
      .prepare('SELECT c.id, c.content, c.status, c.work_id FROM comments c WHERE c.id = ?')
      .get(id);
    return c ? { type, id, label: c.content.slice(0, 80), status: c.status, workId: c.work_id } : { type, id, label: '已删除' };
  }
  if (type === 'user') {
    const u = db.prepare('SELECT id, display_name, status FROM users WHERE id = ?').get(id);
    return u ? { type, id, label: u.display_name, status: u.status } : { type, id, label: '已删除' };
  }
  return { type, id, label: '' };
}

export const modlogs = {
  add({ targetType, targetId = 0, userId = 0, action, categories = '', excerpt = '' }) {
    db.prepare(
      'INSERT INTO moderation_logs (target_type, target_id, user_id, action, categories, excerpt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(targetType, targetId, userId, action, categories, excerpt.slice(0, 120), Date.now());
  },
  list(limit = 100) {
    return db
      .prepare(
        `SELECT m.*, u.display_name AS user_name, u.username
         FROM moderation_logs m LEFT JOIN users u ON u.id = m.user_id
         ORDER BY m.id DESC LIMIT ?`,
      )
      .all(limit);
  },
};

// ---------------- 词库 ----------------
export const lexicon = {
  all() {
    return db.prepare('SELECT * FROM lexicon ORDER BY category, word').all();
  },
  enabled() {
    return db.prepare('SELECT word, level, category, enabled FROM lexicon WHERE enabled = 1').all();
  },
  add({ word, level, category }) {
    db.prepare(
      'INSERT INTO lexicon (word, level, category, enabled, created_at) VALUES (?, ?, ?, 1, ?)',
    ).run(word, level, category, Date.now());
  },
  update(id, patch) {
    for (const k of ['level', 'category', 'enabled']) {
      if (patch[k] !== undefined) db.prepare(`UPDATE lexicon SET ${k} = ? WHERE id = ?`).run(patch[k], id);
    }
  },
  remove(id) {
    db.prepare('DELETE FROM lexicon WHERE id = ?').run(id);
  },
  byWord(word) {
    return db.prepare('SELECT * FROM lexicon WHERE word = ?').get(word);
  },
};

export const stats = {
  overview() {
    const t = Date.now();
    return {
      users: users.count(),
      works: works.countAll('published'),
      pendingWorks: db.prepare("SELECT COUNT(*) AS n FROM works WHERE status = 'pending'").get().n,
      comments: comments.countAll(),
      events: events.countUpcoming(),
      openReports: reports.openCount(),
      todayWorks: db
        .prepare("SELECT COUNT(*) AS n FROM works WHERE status = 'published' AND created_at > ?")
        .get(t - 86400_000).n,
      blockedToday: db
        .prepare("SELECT COUNT(*) AS n FROM moderation_logs WHERE created_at > ? AND action IN ('block','review')")
        .get(t - 86400_000).n,
      maskedToday: db
        .prepare("SELECT COUNT(*) AS n FROM moderation_logs WHERE created_at > ? AND action = 'mask'")
        .get(t - 86400_000).n,
    };
  },
};

// ---------------- 下载记录 ----------------
export const workDownloads = {
  record({ workId, userId, cost = 0 }) {
    const info = db
      .prepare('INSERT INTO work_downloads (work_id, user_id, cost, created_at) VALUES (?, ?, ?, ?)')
      .run(workId, userId, cost, Date.now());
    return Number(info.lastInsertRowid);
  },
  /** 是否已经付费下载过 —— 积分档每人每作品只扣一次 */
  hasPaid(workId, userId) {
    return !!db
      .prepare('SELECT 1 AS ok FROM work_downloads WHERE work_id = ? AND user_id = ? AND cost > 0')
      .get(workId, userId);
  },
  countByWork(workId) {
    return db.prepare('SELECT COUNT(*) AS n FROM work_downloads WHERE work_id = ?').get(workId).n;
  },
  countByUser(userId) {
    return db.prepare('SELECT COUNT(*) AS n FROM work_downloads WHERE user_id = ?').get(userId).n;
  },
  /** 摄影师累计收到的下载积分 */
  earnedByUser(userId) {
    return db
      .prepare(
        'SELECT COALESCE(SUM(cost),0) AS s FROM work_downloads WHERE work_id IN (SELECT id FROM works WHERE user_id = ?)',
      )
      .get(userId).s;
  },
};

// ---------------- 关注 ----------------
export const follows = {
  /**
   * 关注。返回**是否真的新增**：
   * 重复关注是幂等的（INSERT OR IGNORE），而且不能重复给被关注者发通知。
   */
  add(followerId, followingId) {
    if (followerId === followingId) return false;
    const info = db
      .prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)')
      .run(followerId, followingId, Date.now());
    return Number(info.changes || 0) > 0;
  },
  /** 取关。返回是否真的删掉了一行。 */
  remove(followerId, followingId) {
    const info = db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(followerId, followingId);
    return Number(info.changes || 0) > 0;
  },
  isFollowing(followerId, followingId) {
    return !!db
      .prepare('SELECT 1 AS ok FROM follows WHERE follower_id = ? AND following_id = ?')
      .get(followerId, followingId);
  },
  countFollowing(userId) {
    return db.prepare('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?').get(userId).n;
  },
  countFollowers(userId) {
    return db.prepare('SELECT COUNT(*) AS n FROM follows WHERE following_id = ?').get(userId).n;
  },
  /** 关注我的人（最近优先） */
  followers(userId, limit = 50) {
    return db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_color, f.created_at
         FROM follows f JOIN users u ON u.id = f.follower_id
         WHERE f.following_id = ? AND u.status = 'active'
         ORDER BY f.created_at DESC LIMIT ?`,
      )
      .all(userId, limit);
  },
  /** 我关注的人 */
  following(userId, limit = 50) {
    return db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_color, f.created_at
         FROM follows f JOIN users u ON u.id = f.following_id
         WHERE f.follower_id = ? AND u.status = 'active'
         ORDER BY f.created_at DESC LIMIT ?`,
      )
      .all(userId, limit);
  },
};

// ---------------- 策展合集 ----------------
export const curations = {
  create({ userId, title, description = '', cover = '', visibility = 'public' }) {
    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO curations (user_id, title, description, cover, visibility, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(userId, title, description, cover, visibility, now, now);
    return Number(info.lastInsertRowid);
  },
  byId(id) {
    return db.prepare('SELECT * FROM curations WHERE id = ?').get(id) || null;
  },
  listByUser(userId) {
    return db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM curation_works cw WHERE cw.curation_id = c.id) AS work_count
         FROM curations c WHERE c.user_id = ? ORDER BY c.updated_at DESC`,
      )
      .all(userId);
  },
  /** 公开合集流（别人的合集也能看） */
  listPublic(limit = 30) {
    return db
      .prepare(
        `SELECT c.*, u.username, u.display_name, u.avatar_color,
                (SELECT COUNT(*) FROM curation_works cw WHERE cw.curation_id = c.id) AS work_count
         FROM curations c JOIN users u ON u.id = c.user_id
         WHERE c.visibility = 'public' AND u.status = 'active'
         ORDER BY c.updated_at DESC LIMIT ?`,
      )
      .all(limit);
  },
  update(id, { title, description, cover, visibility }) {
    db.prepare(
      `UPDATE curations SET
         title = COALESCE(?, title),
         description = COALESCE(?, description),
         cover = COALESCE(?, cover),
         visibility = COALESCE(?, visibility),
         updated_at = ?
       WHERE id = ?`,
    ).run(title ?? null, description ?? null, cover ?? null, visibility ?? null, Date.now(), id);
  },
  touch(id) {
    db.prepare('UPDATE curations SET updated_at = ? WHERE id = ?').run(Date.now(), id);
  },
  remove(id) {
    const info = db.prepare('DELETE FROM curations WHERE id = ?').run(id);
    return Number(info.changes || 0);
  },
  addWork(curationId, workId) {
    const info = db
      .prepare('INSERT OR IGNORE INTO curation_works (curation_id, work_id, created_at) VALUES (?, ?, ?)')
      .run(curationId, workId, Date.now());
    if (info.changes > 0) this.touch(curationId);
    return info.changes > 0;
  },
  removeWork(curationId, workId) {
    const info = db.prepare('DELETE FROM curation_works WHERE curation_id = ? AND work_id = ?').run(curationId, workId);
    if (info.changes > 0) this.touch(curationId);
    return info.changes > 0;
  },
  workIds(curationId) {
    return db
      .prepare('SELECT work_id FROM curation_works WHERE curation_id = ? ORDER BY created_at DESC')
      .all(curationId)
      .map((r) => r.work_id);
  },
  /** 某个作品在哪些合集里 */
  curationIdsOfWork(workId) {
    return db
      .prepare('SELECT curation_id FROM curation_works WHERE work_id = ?')
      .all(workId)
      .map((r) => r.curation_id);
  },
};

// ---------------- 实名认证 ----------------
export const verifications = {
  create({ userId, realNameEnc, idCardEnc, realNameMask, idCardMask, idCardHash }) {
    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO verifications
           (user_id, real_name_enc, id_card_enc, real_name_mask, id_card_mask, id_card_hash,
            status, reason, reviewed_by, reviewed_at, created_at, updated_at, delete_after)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', '', 0, 0, ?, ?, 0)`,
      )
      .run(userId, realNameEnc, idCardEnc, realNameMask, idCardMask, idCardHash, now, now);
    return Number(info.lastInsertRowid);
  },
  byUser(userId) {
    return db.prepare('SELECT * FROM verifications WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId) || null;
  },
  byId(id) {
    return db.prepare('SELECT * FROM verifications WHERE id = ?').get(id) || null;
  },
  /** 待审核列表（只给脱敏值） */
  pending(limit = 50) {
    return db
      .prepare(
        `SELECT v.*, u.username, u.display_name, u.avatar_color
         FROM verifications v JOIN users u ON u.id = v.user_id
         WHERE v.status = 'pending' ORDER BY v.created_at ASC LIMIT ?`,
      )
      .all(limit);
  },
  listAll(limit = 100) {
    return db
      .prepare(
        `SELECT v.*, u.username, u.display_name, u.avatar_color
         FROM verifications v JOIN users u ON u.id = v.user_id
         ORDER BY v.created_at DESC LIMIT ?`,
      )
      .all(limit);
  },
  /** 通过：清掉加密原文，只留脱敏值与审核痕迹 */
  approve(id, reviewerId, reason = '') {
    const now = Date.now();
    db.prepare(
      `UPDATE verifications
       SET status = 'approved', reviewed_by = ?, reviewed_at = ?, reason = ?, updated_at = ?,
           real_name_enc = '', id_card_enc = ''
       WHERE id = ?`,
    ).run(reviewerId, now, reason, now, id);
    db.prepare('UPDATE users SET verified_at = ? WHERE id = (SELECT user_id FROM verifications WHERE id = ?)').run(now, id);
  },
  /** 驳回：清掉加密原文，30 天后彻底删除记录 */
  reject(id, reviewerId, reason = '') {
    const now = Date.now();
    db.prepare(
      `UPDATE verifications
       SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, reason = ?, updated_at = ?,
           real_name_enc = '', id_card_enc = '', delete_after = ?
       WHERE id = ?`,
    ).run(reviewerId, now, reason, now, now + 30 * 86400_000, id);
  },
  /** 用户发起删除：立即清除全部内容 */
  purgeByUser(userId) {
    const info = db.prepare('DELETE FROM verifications WHERE user_id = ?').run(userId);
    db.prepare('UPDATE users SET verified_at = 0 WHERE id = ?').run(userId);
    return Number(info.changes || 0);
  },
  /** 到期的驳回记录自动清除 */
  purgeExpired() {
    const info = db
      .prepare('DELETE FROM verifications WHERE status = ? AND delete_after > 0 AND delete_after < ?')
      .run('rejected', Date.now());
    return Number(info.changes || 0);
  },
  /** 同一身份证是否已被别人占用 */
  idCardTaken(idCardHash, exceptUserId = 0) {
    const r = db
      .prepare('SELECT user_id FROM verifications WHERE id_card_hash = ? AND user_id != ?')
      .get(idCardHash, exceptUserId);
    return !!r;
  },
};

// ---------------- 协议同意留痕 ----------------
export const consents = {
  /** 记一条同意。同一用户 + 同一文档 + 同一版本只记一次（补记不会重复） */
  add({ userId, doc, version, ipHash = '' }) {
    db.prepare(
      'INSERT OR IGNORE INTO user_consents (user_id, doc, version, agreed_at, ip_hash) VALUES (?, ?, ?, ?, ?)',
    ).run(userId, doc, version, Date.now(), ipHash);
  },
  listByUser(userId) {
    return db
      .prepare('SELECT doc, version, agreed_at, ip_hash FROM user_consents WHERE user_id = ? ORDER BY agreed_at DESC')
      .all(userId);
  },
  listAll(limit = 200) {
    return db
      .prepare(
        `SELECT c.*, u.username FROM user_consents c
         LEFT JOIN users u ON u.id = c.user_id
         ORDER BY c.agreed_at DESC LIMIT ?`,
      )
      .all(limit);
  },
};

// ---------------- PII 审计 ----------------
export const piiAudit = {
  add({ actorId, targetUserId, action }) {
    db.prepare('INSERT INTO pii_audit (actor_id, target_user_id, action, created_at) VALUES (?, ?, ?, ?)').run(
      actorId,
      targetUserId,
      action,
      Date.now(),
    );
  },
  listByTarget(targetUserId, limit = 50) {
    return db
      .prepare('SELECT * FROM pii_audit WHERE target_user_id = ? ORDER BY id DESC LIMIT ?')
      .all(targetUserId, limit);
  },
  listRecent(limit = 100) {
    return db.prepare('SELECT * FROM pii_audit ORDER BY id DESC LIMIT ?').all(limit);
  },
};

// ---------------- 短信验证码 ----------------
export const smsCodes = {
  create({ id, userId = 0, phone, codeHash, codePlain = '', purpose, expiresAt }) {
    db.prepare(
      `INSERT INTO sms_codes (id, user_id, phone, code_hash, code_plain, purpose, attempts, created_at, expires_at, used_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 0)`,
    ).run(id, userId, phone, codeHash, codePlain, purpose, Date.now(), expiresAt);
    return id;
  },
  /** 找一个还没用、没过期、尝试次数未超限的码 */
  find({ phone, purpose }) {
    return db
      .prepare(
        `SELECT * FROM sms_codes
         WHERE phone = ? AND purpose = ? AND used_at = 0 AND expires_at > ? AND attempts < ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(String(phone || ''), purpose, Date.now(), SMS_CODE_MAX_ATTEMPTS);
  },
  markUsed(id) {
    db.prepare('UPDATE sms_codes SET used_at = ? WHERE id = ?').run(Date.now(), id);
  },
  bumpAttempts(id) {
    db.prepare('UPDATE sms_codes SET attempts = attempts + 1 WHERE id = ?').run(id);
  },
  /** 这个号码最近是否刚发过（防短信轰炸） */
  recentCount(phone, purpose, since) {
    return db
      .prepare('SELECT COUNT(*) AS n FROM sms_codes WHERE phone = ? AND purpose = ? AND created_at > ?')
      .get(String(phone || ''), purpose, since).n;
  },
  /** 清理过期与已用的码 */
  cleanup() {
    const info = db.prepare('DELETE FROM sms_codes WHERE expires_at < ? OR used_at > 0').run(Date.now() - 86400_000);
    return Number(info.changes || 0);
  },
  /** 后台可见：最近的验证码 */
  listRecent(limit = 50) {
    return db
      .prepare('SELECT id, user_id, phone, code_plain, purpose, attempts, created_at, expires_at, used_at FROM sms_codes ORDER BY created_at DESC LIMIT ?')
      .all(limit);
  },
};

// ---------------- 上传票据 ----------------
// 票据 = 一次「先传后发」的凭据。客户端先申请票据拿到每个尺寸的上传目标，
// 直传完成后带着票据 id 发布作品。票据一次性，用完即置为 consumed。
export const uploadTickets = {
  create({ id, userId, kind = 'work', slots = [], expiresAt = 0 }) {
    db.prepare(
      `INSERT INTO upload_tickets (id, user_id, kind, slots, state, created_at, expires_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
    ).run(id, userId, kind, JSON.stringify(slots), Date.now(), expiresAt);
    return this.byId(id);
  },
  byId(id) {
    const r = db.prepare('SELECT * FROM upload_tickets WHERE id = ?').get(id);
    if (!r) return null;
    let slots = [];
    try {
      slots = JSON.parse(r.slots);
    } catch {
      slots = [];
    }
    return {
      id: r.id,
      userId: r.user_id,
      kind: r.kind,
      slots,
      state: r.state,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    };
  },
  saveSlots(id, slots) {
    db.prepare('UPDATE upload_tickets SET slots = ? WHERE id = ?').run(JSON.stringify(slots), id);
  },
  consume(id) {
    db.prepare("UPDATE upload_tickets SET state = 'consumed' WHERE id = ?").run(id);
  },
  /** 把过期的 pending 票据标记为 expired，返回条数 */
  expirePending(before = Date.now()) {
    const info = db
      .prepare("UPDATE upload_tickets SET state = 'expired' WHERE state = 'pending' AND expires_at < ?")
      .run(before);
    return Number(info.changes || 0);
  },
  pendingCount() {
    return db.prepare("SELECT COUNT(*) AS n FROM upload_tickets WHERE state = 'pending'").get().n;
  },
};
