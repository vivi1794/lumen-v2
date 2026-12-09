/**
 * 赛季制（设计文档 §3.1）。
 *
 * 核心约定：
 *   · `users.rating` 永远是「当前赛季的实时分」；历史留在 `user_seasons`。
 *   · 赛季到点在**读接口前惰性结算**，与 `settleDueBattles()` 同一模式 ——
 *     不依赖定时任务的准时性，任何一次读都能把过期的赛季收掉。
 *   · 软重置保留 40% 进度：`1000 + round((old - 1000) * 0.4)`。
 *     清零会让一整季的努力凭空消失，纯 ELO 又会长期通胀，40% 是两者的折中。
 */
import { db, transaction } from './db.js';

/** 赛季长度：28 天 */
export const SEASON_MS = 28 * 24 * 3600 * 1000;
/** 软重置保留比例 */
export const SEASON_KEEP_RATIO = 0.4;
/** 新赛季起始分 */
export const BASE_RATING = 1000;

/** 段位软重置：1000 + round((old - 1000) * 0.4) */
export function softReset(rating) {
  // 注意不能用 `Number(rating) || BASE_RATING`：0 分是合法输入，
  // 会被 || 吞成 1000 —— 软重置最该救的就是 0 分玩家。
  const n = Number(rating);
  const r = Number.isFinite(n) ? n : BASE_RATING;
  return BASE_RATING + Math.round((r - BASE_RATING) * SEASON_KEEP_RATIO);
}

function now() {
  return Date.now();
}

/** 当前进行中的赛季；没有就开一个（服务首次启动自动开局）。 */
export function currentSeason() {
  const active = db
    .prepare("SELECT * FROM seasons WHERE status = 'active' ORDER BY started_at DESC LIMIT 1")
    .get();
  if (active) return active;
  return openSeason();
}

/** 开一个新赛季。同一时刻只允许一个 active 赛季。 */
export function openSeason(name = '') {
  return transaction(() => {
    const t = now();
    // 已有 active 就先不重复开
    const active = db.prepare("SELECT * FROM seasons WHERE status = 'active' LIMIT 1").get();
    if (active) return active;

    const label = String(name || '').trim() || defaultSeasonName(t);
    const info = db
      .prepare("INSERT INTO seasons (name, started_at, status, created_at) VALUES (?, ?, 'active', ?)")
      .run(label, t, t);
    return db.prepare('SELECT * FROM seasons WHERE id = ?').get(info.lastInsertRowid);
  });
}

function defaultSeasonName(startedAt) {
  const d = new Date(startedAt);
  return `${d.getFullYear()} 第 ${Math.floor(d.getMonth() / 2) + 1} 赛季`;
}

/**
 * 结算一个赛季（写快照 + 软重置 + 计数归零）。
 * 幂等：已 closed 的赛季返回 null，不做第二次。
 */
export function closeSeason(seasonId) {
  return transaction(() => {
    const s = db.prepare('SELECT * FROM seasons WHERE id = ?').get(seasonId);
    if (!s) return null;
    if (s.status === 'closed') return null;

    const t = now();
    // 本季排名：按实时分降序，分相同按 id 升序（稳定）
    const ranking = db
      .prepare('SELECT id, rating, battle_count, wins, losses, peak_rating FROM users ORDER BY rating DESC, id ASC')
      .all();

    const insert = db.prepare(
      `INSERT OR REPLACE INTO user_seasons
         (season_id, user_id, rating_before, rating_after, peak_rating, rank_at_close, battles, wins, losses, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const resetUser = db.prepare(
      `UPDATE users SET rating = ?, season_battle_count = 0, peak_rating = ? WHERE id = ?`,
    );

    let rank = 0;
    for (const u of ranking) {
      rank += 1;
      const before = u.rating;
      const after = softReset(before);
      insert.run(
        seasonId,
        u.id,
        before,
        after,
        Math.max(u.peak_rating || 0, before),
        rank,
        u.battle_count || 0,
        u.wins || 0,
        u.losses || 0,
        t,
      );
      // 新赛季从软重置分起步，峰值也重置为这个分
      resetUser.run(after, after, u.id);
    }

    db.prepare("UPDATE seasons SET status = 'closed', ended_at = ? WHERE id = ?").run(t, seasonId);
    return {
      seasonId,
      name: s.name,
      users: ranking.length,
      startedAt: s.started_at,
      endedAt: t,
    };
  });
}

/**
 * 惰性结算：把已经到期的赛季收掉，必要时开新赛季。
 * 返回本次结算掉的赛季列表（通常为空）。
 *
 * 与 settleDueBattles() 放在同一个入口里调用，避免某个读接口漏调。
 */
export function settleDueSeasons() {
  const closed = [];
  // 一次可能积压多个过期赛季（服务停了很久），循环收干净。
  for (let guard = 0; guard < 24; guard += 1) {
    const active = db
      .prepare("SELECT * FROM seasons WHERE status = 'active' ORDER BY started_at DESC LIMIT 1")
      .get();
    if (!active) {
      openSeason();
      break;
    }
    if (now() - active.started_at < SEASON_MS) break;
    const r = closeSeason(active.id);
    if (r) closed.push(r);
    openSeason();
  }
  return closed;
}

/** 当前赛季信息（含剩余时间），供前端展示。 */
export function seasonInfo() {
  const s = currentSeason();
  const elapsed = now() - s.started_at;
  const remain = Math.max(0, SEASON_MS - elapsed);
  const total = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  return {
    id: s.id,
    name: s.name,
    status: s.status,
    startedAt: s.started_at,
    endsAt: s.started_at + SEASON_MS,
    remainMs: remain,
    days: Math.ceil(remain / (24 * 3600 * 1000)),
    lengthDays: Math.round(SEASON_MS / (24 * 3600 * 1000)),
    users: total,
  };
}

/** 排行榜：当前赛季实时榜，或指定历史赛季的快照榜。 */
/**
 * 天梯榜。
 *
 * lane='aigc' 走 AIGC 赛道的**独立**一套分数（rating_ai / battle_count_ai / wins_ai / losses_ai），
 * 与实拍榜互不干扰 —— AI 刷分刷不动实拍段位。
 *
 * AIGC 榜**不读赛季快照**：赛季快照只记实拍成绩，AIGC 赛道是后加的独立赛道，
 * 强行套用历史赛季会把两套语义混在一起。要看历史用实拍榜。
 */
export function ladder({ seasonId = 0, limit = 50, lane = 'real' } = {}) {
  if (lane === 'aigc') {
    const rows = db
      .prepare(
        `SELECT id, username, display_name, avatar_color, rating_ai, battle_count_ai, wins_ai, losses_ai, peak_rating_ai
           FROM users WHERE battle_count_ai > 0
          ORDER BY rating_ai DESC, wins_ai DESC, id ASC LIMIT ?`,
      )
      .all(limit);
    return {
      season: null,
      lane: 'aigc',
      items: rows.map((r, i) => ({
        rank: i + 1,
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        avatarColor: r.avatar_color,
        rating: r.rating_ai,
        peakRating: Math.max(r.peak_rating_ai || 0, r.rating_ai),
        battles: r.battle_count_ai,
        wins: r.wins_ai,
        losses: r.losses_ai,
      })),
    };
  }

  const season = seasonId ? db.prepare('SELECT * FROM seasons WHERE id = ?').get(seasonId) : null;

  if (season && season.status === 'closed') {
    // 历史赛季读快照，不再受当前 rating 影响
    const rows = db
      .prepare(
        `SELECT us.user_id AS id, us.rating_after AS rating, us.rank_at_close AS rank,
                us.battles, us.wins, us.losses, us.peak_rating,
                u.username, u.display_name, u.avatar_color
           FROM user_seasons us JOIN users u ON u.id = us.user_id
          WHERE us.season_id = ?
          ORDER BY us.rank_at_close ASC
          LIMIT ?`,
      )
      .all(season.id, limit);
    return {
      season: { id: season.id, name: season.name, status: season.status, endedAt: season.ended_at },
      lane: 'real',
      items: rows.map((r) => ({
        rank: r.rank,
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        avatarColor: r.avatar_color,
        rating: r.rating,
        peakRating: r.peak_rating,
        battles: r.battles,
        wins: r.wins,
        losses: r.losses,
      })),
    };
  }

  const rows = db
    .prepare(
      `SELECT id, username, display_name, avatar_color, rating, battle_count, wins, losses, peak_rating
         FROM users ORDER BY rating DESC, id ASC LIMIT ?`,
    )
    .all(limit);
  return {
    season: seasonInfo(),
    lane: 'real',
    items: rows.map((r, i) => ({
      rank: i + 1,
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      avatarColor: r.avatar_color,
      rating: r.rating,
      peakRating: Math.max(r.peak_rating || 0, r.rating),
      battles: r.battle_count,
      wins: r.wins,
      losses: r.losses,
    })),
  };
}

/** 历史赛季列表（已结束的，新的在前）。 */
export function listSeasons(limit = 20) {
  return db
    .prepare("SELECT * FROM seasons WHERE status = 'closed' ORDER BY started_at DESC LIMIT ?")
    .all(limit)
    .map((s) => ({ id: s.id, name: s.name, startedAt: s.started_at, endedAt: s.ended_at }));
}

/** 记录本赛季出战并更新峰值分（结算时调用）。 */
export function noteBattleForSeason(userId, newRating) {
  db.prepare(
    `UPDATE users SET season_battle_count = season_battle_count + 1,
       peak_rating = MAX(peak_rating, ?) WHERE id = ?`,
  ).run(Math.round(Number(newRating) || 0), userId);
}

/** 某个用户在历届赛季的成绩（个人主页/后台用）。 */
export function userSeasonHistory(userId, limit = 10) {
  return db
    .prepare(
      `SELECT us.*, s.name AS season_name, s.started_at, s.ended_at
         FROM user_seasons us JOIN seasons s ON s.id = us.season_id
        WHERE us.user_id = ? ORDER BY s.started_at DESC LIMIT ?`,
    )
    .all(userId, limit)
    .map((r) => ({
      seasonId: r.season_id,
      name: r.season_name,
      ratingBefore: r.rating_before,
      ratingAfter: r.rating_after,
      peakRating: r.peak_rating,
      rank: r.rank_at_close,
      battles: r.battles,
      wins: r.wins,
      losses: r.losses,
      endedAt: r.ended_at,
    }));
}
