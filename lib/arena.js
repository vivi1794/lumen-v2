/**
 * 擂台：单张作品 1v1 对决 + ELO 段位 + 积分经济
 * ---------------------------------------------------------------
 * 生命周期：pending（等应战）→ voting（投票中）→ finished（已结算）
 *           pending 72 小时未应战自动 expired
 * 投票期 48 小时，到期由 settleDueBattles() 惰性结算（服务启动 + 每分钟 + 读接口前）
 */
import { db, transaction } from './db.js';
import { HttpError } from './util.js';
import { POINT_RULES, awardPoints, reversePoints } from './points.js';
// 段位表住在 lib/tiers.js（纯数据）：lib/db.js 也要按赛道算段位，
// 从 arena.js 取会形成循环依赖。老引用路径不变 —— 这里照旧 re-export。
import { TIERS, tierOf } from './tiers.js';

// 积分能力住在 lib/points.js（db.js ← points.js ← arena.js，单向依赖）。
// 这里再导出一次，server.js 从 lib/arena.js 取积分接口的旧路径继续可用。
export { POINT_RULES, awardPoints, pointsHistory, reversePoints } from './points.js';
export { TIERS, tierOf };

export const VOTE_WINDOW_MS = 48 * 3600 * 1000;
const PENDING_TTL_MS = 72 * 3600 * 1000;

/* ------------------------------------------------------------------ 赛道 */

/**
 * 两条赛道（迁移 v17）：
 *   real —— 实拍作品之间对决，用 users.rating 那套 ELO
 *   aigc —— AI 生成作品之间对决，用 users.rating_ai 那套**独立** ELO
 *
 * 赛道由作品的 is_ai 推导，与 media_type（照片/视频）正交：
 * 实拍视频进 real 赛道，AI 视频进 aigc 赛道。
 *
 * 对局一旦创建就把 lane **钉死**：之后作品哪怕被改判（审核确认 AI 冒充实拍），
 * 也不会让一场历史对局的赛道语义漂移。
 */
export const LANE_REAL = 'real';
export const LANE_AIGC = 'aigc';

/** 作品属于哪条赛道 */
export function laneOfWork(work) {
  return work && work.is_ai ? LANE_AIGC : LANE_REAL;
}

/**
 * 赛道 → 用户表里的分数列名。
 *
 * 列名不能参数化（SQL 不允许），但取值只来自这张固定的白名单表，
 * 不存在注入面 —— 传进来的 lane 先被规整成 LANE_REAL / LANE_AIGC 两个值之一。
 */
const LANE_COLS = {
  real: {
    rating: 'rating',
    peak: 'peak_rating',
    battles: 'battle_count',
    wins: 'wins',
    losses: 'losses',
  },
  aigc: {
    rating: 'rating_ai',
    peak: 'peak_rating_ai',
    battles: 'battle_count_ai',
    wins: 'wins_ai',
    losses: 'losses_ai',
  },
};

/** 取赛道对应的列名组；非法 lane 一律当实拍 */
export function laneCols(lane) {
  return LANE_COLS[lane === LANE_AIGC ? LANE_AIGC : LANE_REAL];
}

/** 把任意输入规整成合法赛道 */
export function normalizeLane(lane) {
  return lane === LANE_AIGC ? LANE_AIGC : LANE_REAL;
}

/* ------------------------------------------------------------------ ELO */

function kFactor(battleCount) {
  if (battleCount < 10) return 40;
  if (battleCount < 30) return 32;
  return 24;
}

function expectedScore(ra, rb) {
  return 1 / (1 + 10 ** ((rb - ra) / 400));
}

/* ------------------------------------------------------------------ 查询 */

function workLite(id, lane = LANE_REAL) {
  if (!id) return null;
  const r = db
    .prepare(
      `SELECT w.id, w.title, w.thumb, w.file, w.kind, w.color, w.user_id,
              w.media_type, w.is_ai, w.duration,
              u.display_name, u.avatar_color, u.rating, u.rating_ai
       FROM works w JOIN users u ON u.id = w.user_id WHERE w.id = ?`,
    )
    .get(id);
  if (!r) return null;
  // 段位徽章按**当前对局的赛道**取对应分数 —— 实拍榜显示 rating，AIGC 榜显示 rating_ai
  const rating = lane === LANE_AIGC ? r.rating_ai : r.rating;
  return {
    id: r.id,
    title: r.title,
    thumb: r.thumb,
    file: r.file,
    kind: r.kind || 'showcase',
    color: r.color,
    mediaType: r.media_type || 'photo',
    isAi: r.is_ai ? 1 : 0,
    duration: r.duration || 0,
    author: {
      id: r.user_id,
      displayName: r.display_name,
      avatarColor: r.avatar_color,
      rating,
      tier: tierOf(rating).name,
    },
  };
}

function voteOf(battleId, userId) {
  if (!userId) return null;
  const r = db.prepare('SELECT side FROM battle_votes WHERE battle_id = ? AND user_id = ?').get(battleId, userId);
  return r ? r.side : null;
}

export function shapeBattle(b, viewerId = 0) {
  const isChallenger = viewerId && b.challenger_id === viewerId;
  const isOpponent = viewerId && b.opponent_id === viewerId;
  const myVote = voteOf(b.id, viewerId);
  const finished = b.status === 'finished';
  const revealed = Boolean(myVote) || finished || isChallenger || isOpponent;
  const lane = normalizeLane(b.lane);

  const sideA = workLite(b.work_a, lane);
  const sideB = workLite(b.work_b, lane);
  const reveal = (side) =>
    side && {
      ...side,
      author: revealed ? side.author : { ...side.author, displayName: '神秘摄影师', avatarColor: '#3a3a40', rating: null, tier: null },
    };

  const total = b.votes_a + b.votes_b;
  return {
    id: b.id,
    status: b.status,
    theme: b.theme,
    // 赛道：real（实拍）/ aigc（AI 生成）。两榜独立，跨赛道不能约。
    lane,
    message: b.message,
    createdAt: b.created_at,
    acceptedAt: b.accepted_at,
    endsAt: b.ends_at,
    finishedAt: b.finished_at,
    votesA: b.votes_a,
    votesB: b.votes_b,
    totalVotes: total,
    percentA: total ? Math.round((b.votes_a / total) * 100) : 0,
    percentB: total ? 100 - Math.round((b.votes_a / total) * 100) : 0,
    revealed,
    myVote,
    canVote: b.status === 'voting' && viewerId && !isChallenger && !isOpponent && !myVote,
    isChallenger,
    isOpponent,
    canAccept: b.status === 'pending' && isOpponent,
    canDecline: b.status === 'pending' && isOpponent,
    sideA: reveal(sideA),
    sideB: reveal(sideB),
    winnerId: b.winner_id,
    ratingADelta: b.rating_a_delta,
    ratingBDelta: b.rating_b_delta,
    pointsA: b.points_a,
    pointsB: b.points_b,
    ratingABefore: b.rating_a_before,
    ratingBBefore: b.rating_b_before,
    myResult:
      finished && (isChallenger || isOpponent)
        ? b.winner_id === null
          ? 'draw'
          : b.winner_id === viewerId
            ? 'win'
            : 'lose'
        : null,
  };
}

export function getBattle(id, viewerId = 0) {
  settleDueBattles();
  const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(id);
  return b ? shapeBattle(b, viewerId) : null;
}

/**
 * 对局列表。lane 非空时只返回该赛道的对局 ——
 * 擂台页要能切赛道，两条赛道的对局流互不混。
 */
export function listBattles({ scope = 'arena', viewerId = 0, limit = 20, lane = '' } = {}) {
  settleDueBattles();
  const only = lane ? normalizeLane(lane) : '';
  const laneSql = only ? ' AND lane = ?' : '';
  const laneArgs = only ? [only] : [];
  let rows;
  if (scope === 'mine') {
    rows = db
      .prepare(
        `SELECT * FROM battles WHERE (challenger_id = ? OR opponent_id = ?)${laneSql}
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'voting' THEN 1 ELSE 2 END, id DESC LIMIT ?`,
      )
      .all(viewerId, viewerId, ...laneArgs, limit);
  } else if (scope === 'history') {
    rows = db
      .prepare(
        `SELECT * FROM battles WHERE status = 'finished'${laneSql} ORDER BY finished_at DESC LIMIT ?`,
      )
      .all(...laneArgs, limit);
  } else {
    rows = db
      .prepare(`SELECT * FROM battles WHERE status = 'voting'${laneSql} ORDER BY ends_at ASC LIMIT ?`)
      .all(...laneArgs, limit);
  }
  return rows.map((b) => shapeBattle(b, viewerId));
}

/* ------------------------------------------------------------------ 生命周期 */

export function createBattle({ challengerId, opponentId, workId, theme = '', message = '' }) {
  const work = db.prepare("SELECT * FROM works WHERE id = ? AND status = 'published'").get(workId);
  if (!work || work.user_id !== challengerId) throw new HttpError(400, '请选择自己已发布的作品');
  if (opponentId === challengerId) throw new HttpError(400, '不能挑战自己');

  const opponent = db.prepare('SELECT * FROM users WHERE id = ?').get(opponentId);
  if (!opponent || opponent.status !== 'active') throw new HttpError(404, '对方不存在或已停用');

  // 赛道由发起方的作品决定，当场钉死。
  // 跨赛道不是这里拒 —— 发起时还不知道对方会用哪件作品；
  // 真正拦跨赛道是在应战时（acceptBattle），那时两侧作品都确定了。
  const lane = laneOfWork(work);

  const pending = db
    .prepare("SELECT COUNT(*) AS n FROM battles WHERE challenger_id = ? AND status = 'pending'")
    .get(challengerId).n;
  if (pending >= 3) throw new HttpError(429, '你还有 3 场等待应战，先等对方回应吧');

  const dup = db
    .prepare(
      "SELECT 1 FROM battles WHERE status IN ('pending','voting') AND ((challenger_id = ? AND opponent_id = ?) OR (challenger_id = ? AND opponent_id = ?))",
    )
    .get(challengerId, opponentId, opponentId, challengerId);
  if (dup) throw new HttpError(409, '你们之间已有一场进行中的对决');

  const info = db
    .prepare(
      `INSERT INTO battles (challenger_id, opponent_id, work_a, status, theme, message, lane, created_at)
       VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)`,
    )
    .run(challengerId, opponentId, workId, String(theme).slice(0, 20), String(message).slice(0, 60), lane, Date.now());
  return Number(info.lastInsertRowid);
}

export function acceptBattle(battleId, opponentId, workId) {
  return transaction(() => {
    const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(battleId);
    if (!b) throw new HttpError(404, '对决不存在');
    if (b.opponent_id !== opponentId) throw new HttpError(403, '这场对决不是发给你的');
    if (b.status !== 'pending') throw new HttpError(409, '这场对决已经不能应战了');

    const work = db.prepare("SELECT * FROM works WHERE id = ? AND status = 'published'").get(workId);
    if (!work || work.user_id !== opponentId) throw new HttpError(400, '请选择自己已发布的作品');

    // 赛道隔离的闸门：两侧作品必须同赛道。
    // 实拍只跟实拍 PK，AI 只跟 AI PK —— 跨赛道直接拒绝，不给「硬拼一次」的机会。
    const battleLane = normalizeLane(b.lane);
    const workLane = laneOfWork(work);
    if (battleLane !== workLane) {
      throw new HttpError(
        400,
        battleLane === LANE_AIGC
          ? '这是 AI 生成赛道的对决，请用 AI 生成的作品应战'
          : '这是实拍赛道的对决，请用实拍作品应战',
      );
    }

    const now = Date.now();
    // 段位取当前赛道的分数：实拍用 rating，AIGC 用 rating_ai
    const rc = laneCols(battleLane).rating;
    const ca = db.prepare(`SELECT ${rc} AS rating FROM users WHERE id = ?`).get(b.challenger_id).rating;
    const cb = db.prepare(`SELECT ${rc} AS rating FROM users WHERE id = ?`).get(opponentId).rating;
    db.prepare(
      `UPDATE battles SET work_b = ?, status = 'voting', accepted_at = ?, ends_at = ?,
        rating_a_before = ?, rating_b_before = ? WHERE id = ?`,
    ).run(workId, now, now + VOTE_WINDOW_MS, ca, cb, battleId);
    return battleId;
  });
}

export function declineBattle(battleId, opponentId) {
  const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(battleId);
  if (!b) throw new HttpError(404, '对决不存在');
  if (b.opponent_id !== opponentId) throw new HttpError(403, '这场对决不是发给你的');
  if (b.status !== 'pending') throw new HttpError(409, '这场对决已经不能拒绝了');
  db.prepare("UPDATE battles SET status = 'declined', finished_at = ? WHERE id = ?").run(Date.now(), battleId);
}

export function voteBattle(battleId, userId, side) {
  if (side !== 'a' && side !== 'b') throw new HttpError(400, '投票方向无效');
  settleDueBattles();
  return transaction(() => {
    const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(battleId);
    if (!b) throw new HttpError(404, '对决不存在');
    if (b.status !== 'voting') throw new HttpError(409, '这场对决不在投票中');
    if (b.ends_at <= Date.now()) throw new HttpError(409, '投票已结束');
    if (b.challenger_id === userId || b.opponent_id === userId) {
      throw new HttpError(403, '不能给自己的对决投票');
    }
    const exists = db
      .prepare('SELECT 1 FROM battle_votes WHERE battle_id = ? AND user_id = ?')
      .get(battleId, userId);
    if (exists) throw new HttpError(409, '你已经投过票了');
    db.prepare('INSERT INTO battle_votes (battle_id, user_id, side, created_at) VALUES (?, ?, ?, ?)').run(
      battleId,
      userId,
      side,
      Date.now(),
    );
    const a = db.prepare("SELECT COUNT(*) AS n FROM battle_votes WHERE battle_id = ? AND side = 'a'").get(battleId).n;
    const bb = db.prepare("SELECT COUNT(*) AS n FROM battle_votes WHERE battle_id = ? AND side = 'b'").get(battleId).n;
    db.prepare('UPDATE battles SET votes_a = ?, votes_b = ? WHERE id = ?').run(a, bb, battleId);
    return { votesA: a, votesB: bb };
  });
}

/** 结算：写 ELO、积分、战绩 */
/* ------------------------------------------------------------------ 复仇赛 */

/** 复赛免改 ELO 的窗口：7 天 */
export const REMATCH_GUARD_MS = 7 * 24 * 3600 * 1000;

/**
 * 判断这局是不是「短期复赛」。
 *
 * 判定看的是**原局**（`battles.rematch_of` 指向的那一场）的结束时间：
 * 结束不满 7 天 → 视为互刷嫌疑，本轮不改 ELO、积分减半。
 * 原局已不存在或超过 7 天 → 按普通局完整结算。
 */
export function isShortRematch(battle) {
  const b = typeof battle === 'number' ? db.prepare('SELECT * FROM battles WHERE id = ?').get(battle) : battle;
  if (!b || !b.rematch_of) return false;
  const origin = db.prepare('SELECT finished_at, status FROM battles WHERE id = ?').get(b.rematch_of);
  if (!origin || origin.status !== 'finished' || !origin.finished_at) return false;
  return Date.now() - origin.finished_at < REMATCH_GUARD_MS;
}

/**
 * 对一场已结束的对决发起复赛。
 * `battles.rematch_of` 指向原局，结算时据此判断是否免改 ELO。
 */
export function createRematch({ battleId, challengerId, workId }) {
  const origin = db.prepare('SELECT * FROM battles WHERE id = ?').get(battleId);
  if (!origin) throw new HttpError(404, '原对决不存在');
  if (origin.status !== 'finished') throw new HttpError(409, '只能在已结束的对决上发起复赛');
  // 复赛必须是原局的两位当事人之一发起，对手自动取另一方
  const isA = origin.challenger_id === challengerId;
  const isB = origin.opponent_id === challengerId;
  if (!isA && !isB) throw new HttpError(403, '只有当事人才能发起复赛');
  const opponentId = isA ? origin.opponent_id : origin.challenger_id;

  const work = db.prepare("SELECT * FROM works WHERE id = ? AND status = 'published'").get(workId);
  if (!work || work.user_id !== challengerId) throw new HttpError(400, '请选择自己已发布的作品');

  // 复赛沿用原局赛道：换赛道就不是复赛了
  const originLane = normalizeLane(origin.lane);
  if (laneOfWork(work) !== originLane) {
    throw new HttpError(400, '复赛要在同一条赛道内发起');
  }

  const pending = db
    .prepare("SELECT COUNT(*) AS n FROM battles WHERE challenger_id = ? AND status = 'pending'")
    .get(challengerId).n;
  if (pending >= 3) throw new HttpError(429, '你还有 3 场等待应战，先等对方回应吧');

  const dup = db
    .prepare(
      "SELECT 1 FROM battles WHERE status IN ('pending','voting') AND ((challenger_id = ? AND opponent_id = ?) OR (challenger_id = ? AND opponent_id = ?))",
    )
    .get(challengerId, opponentId, opponentId, challengerId);
  if (dup) throw new HttpError(409, '你们之间已有一场进行中的对决');

  const info = db
    .prepare(
      `INSERT INTO battles (challenger_id, opponent_id, work_a, status, theme, message, rematch_of, lane, created_at)
       VALUES (?, ?, ?, 'pending', ?, '', ?, ?, ?)`,
    )
    .run(
      challengerId,
      opponentId,
      workId,
      String(origin.theme || '').slice(0, 20),
      battleId,
      // 复赛沿用原局赛道：跨赛道复赛等于换了一场比赛
      originLane,
      Date.now(),
    );
  return Number(info.lastInsertRowid);
}

export function finishBattle(battle) {
  const b = typeof battle === 'number' ? db.prepare('SELECT * FROM battles WHERE id = ?').get(battle) : battle;
  if (!b || b.status !== 'voting') return null;

  const a = db.prepare('SELECT * FROM users WHERE id = ?').get(b.challenger_id);
  const c = db.prepare('SELECT * FROM users WHERE id = ?').get(b.opponent_id);
  if (!a || !c) return null;

  const votesA = db.prepare("SELECT COUNT(*) AS n FROM battle_votes WHERE battle_id = ? AND side = 'a'").get(b.id).n;
  const votesB = db.prepare("SELECT COUNT(*) AS n FROM battle_votes WHERE battle_id = ? AND side = 'b'").get(b.id).n;

  let winnerId = null;
  let scoreA = 0.5;
  if (votesA > votesB) {
    winnerId = a.id;
    scoreA = 1;
  } else if (votesB > votesA) {
    winnerId = c.id;
    scoreA = 0;
  }

  // 赛道决定读写哪一套分数与战绩。
  // AIGC 赛道用 rating_ai / battle_count_ai / wins_ai / losses_ai ——
  // AI 刷分刷不动实拍段位，两条赛道各算各的。
  const lane = normalizeLane(b.lane);
  const cols = laneCols(lane);
  const ra = b.rating_a_before || a[cols.rating];
  const rb = b.rating_b_before || c[cols.rating];

  // 复仇赛（设计文档 §3.1）：同一对用户 7 天内的复赛不改 ELO、积分减半。
  // 目的是掐掉「互刷」—— 约好来回打，用同一对局刷分刷段位。
  const isRematch = isShortRematch(b);

  const ea = expectedScore(ra, rb);
  // K 因子看的是**近期**场次：实拍赛道用本季场次，AIGC 赛道没有赛季概念，用 AIGC 累计场次。
  const kCount = lane === LANE_AIGC ? a[cols.battles] : (a.season_battle_count ?? a.battle_count);
  const rawDeltaA = Math.round(kFactor(kCount) * (scoreA - ea));
  const deltaA = isRematch ? 0 : rawDeltaA;
  // 零和，保证天梯稳定。用 `0 - deltaA` 而不是 `-deltaA`：
  // 后者在 deltaA=0 时得到 -0，写进库里与 JSON 序列化都会带上负零的怪相。
  const deltaB = 0 - deltaA;

  // 复赛积分减半（胜 100→50 / 平 50→25 / 负 20→10）
  const scale = isRematch ? 0.5 : 1;
  const ptsOf = (result) => Math.round(POINT_RULES[result] * scale);
  const ptsA = winnerId === a.id ? ptsOf('win') : winnerId === c.id ? ptsOf('lose') : ptsOf('draw');
  const ptsB = winnerId === c.id ? ptsOf('win') : winnerId === a.id ? ptsOf('lose') : ptsOf('draw');

  transaction(() => {
    db.prepare(
      `UPDATE battles SET status = 'finished', winner_id = ?, votes_a = ?, votes_b = ?,
         rating_a_delta = ?, rating_b_delta = ?, points_a = ?, points_b = ?, finished_at = ?
       WHERE id = ?`,
    ).run(winnerId, votesA, votesB, deltaA, deltaB, ptsA, ptsB, Date.now(), b.id);

    // 复仇赛不改 ELO，但仍计出战数与胜负 —— 场次是事实，分数才是被限制的部分。
    // 注意 battle_count 是生涯累计、season_battle_count 是本季，两者都要涨。
    // AIGC 赛道不碰实拍赛季计数：那是实拍榜的账，跟 AI 赛道无关。
    const seasonPart = lane === LANE_AIGC ? '' : ', season_battle_count = season_battle_count + 1';
    db.prepare(
      `UPDATE users SET ${cols.rating} = MAX(0, ${cols.rating} + ?), ${cols.battles} = ${cols.battles} + 1${seasonPart},
        ${cols.peak} = MAX(${cols.peak}, MAX(0, ${cols.rating} + ?)),
        ${cols.wins} = ${cols.wins} + ?, ${cols.losses} = ${cols.losses} + ? WHERE id = ?`,
    ).run(deltaA, deltaA, winnerId === a.id ? 1 : 0, winnerId === c.id ? 1 : 0, a.id);

    db.prepare(
      `UPDATE users SET ${cols.rating} = MAX(0, ${cols.rating} + ?), ${cols.battles} = ${cols.battles} + 1${seasonPart},
        ${cols.peak} = MAX(${cols.peak}, MAX(0, ${cols.rating} + ?)),
        ${cols.wins} = ${cols.wins} + ?, ${cols.losses} = ${cols.losses} + ? WHERE id = ?`,
    ).run(deltaB, deltaB, winnerId === c.id ? 1 : 0, winnerId === a.id ? 1 : 0, c.id);

    const tag = isRematch ? '（复赛）' : '';
    const laneTag = lane === LANE_AIGC ? 'AIGC 赛道' : '实拍赛道';
    awardPoints(a.id, ptsA, `擂台${laneTag}${tag}：${winnerId === a.id ? '胜' : winnerId === c.id ? '负' : '平'}`);
    awardPoints(c.id, ptsB, `擂台${laneTag}${tag}：${winnerId === c.id ? '胜' : winnerId === a.id ? '负' : '平'}`);
  });

  return { winnerId, deltaA, deltaB, votesA, votesB, rematch: isRematch, lane };
}

/**
 * 作废一局可疑对决（管理员在风控看板里点「作废」）。
 *
 * 为什么不删：v1 的教训 —— 物理删除 `battles` 会级联抹掉证据
 * （`battle_votes` / 风控标记全都指向它）。所以走明确的 `voided` 状态，
 * 记下原因与操作人，记录永远留档。
 *
 * 两种起点：
 *   · voting  —— 还没结算，直接作废，不产生任何 ELO / 积分
 *   · finished —— 已经结算过，必须**把发出去的都收回来**：
 *       ① 段位分按当时的 delta 反向执行（零和仍然成立：两边各反向一次）
 *       ② battle_count / wins / losses 减回去
 *       ③ 已发的胜/平/负积分走 reversePoints 冲正
 *
 * 幂等：已 voided 或还在 pending 的返回 null，不做第二次。
 */
export function voidBattle(battleId, reason, adminId) {
  return transaction(() => {
    const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(battleId);
    if (!b) throw new HttpError(404, '对决不存在');
    if (b.status === 'voided') return null;
    if (b.status !== 'voting' && b.status !== 'finished') {
      throw new HttpError(409, '这局对决还不能作废');
    }

    const note = String(reason || '').trim().slice(0, 200) || '风控作废';

    if (b.status === 'finished') {
      const a = db.prepare('SELECT * FROM users WHERE id = ?').get(b.challenger_id);
      const c = db.prepare('SELECT * FROM users WHERE id = ?').get(b.opponent_id);
      const wonByA = b.winner_id === b.challenger_id;
      const wonByB = b.winner_id === b.opponent_id;
      // 段位冲正也按赛道分列：作废一局 AIGC 对局不能动实拍段位。
      const cols = laneCols(normalizeLane(b.lane));

      if (a) {
        db.prepare(
          `UPDATE users SET ${cols.rating} = MAX(0, ${cols.rating} - ?), ${cols.battles} = MAX(0, ${cols.battles} - 1),
             ${cols.wins} = MAX(0, ${cols.wins} - ?), ${cols.losses} = MAX(0, ${cols.losses} - ?) WHERE id = ?`,
        ).run(b.rating_a_delta, wonByA ? 1 : 0, wonByB ? 1 : 0, a.id);
      }
      if (c) {
        db.prepare(
          `UPDATE users SET ${cols.rating} = MAX(0, ${cols.rating} - ?), ${cols.battles} = MAX(0, ${cols.battles} - 1),
             ${cols.wins} = MAX(0, ${cols.wins} - ?), ${cols.losses} = MAX(0, ${cols.losses} - ?) WHERE id = ?`,
        ).run(b.rating_b_delta, wonByB ? 1 : 0, wonByA ? 1 : 0, c.id);
      }

      // 积分冲正：负分在 awardPoints 里会被截断到 0，这里按「发出去多少就收回多少」，
      // 不制造负数余额（那会让用户莫名其妙欠账）。
      if (b.points_a > 0) reversePoints(b.challenger_id, b.points_a, `对决作废退回：${note}`, { type: 'battle_void', id: b.id });
      if (b.points_b > 0) reversePoints(b.opponent_id, b.points_b, `对决作废退回：${note}`, { type: 'battle_void', id: b.id });
    }

    db.prepare(
      `UPDATE battles SET status = 'voided', void_reason = ?, voided_at = ?, voided_by = ?,
         rating_a_delta = 0, rating_b_delta = 0, points_a = 0, points_b = 0 WHERE id = ?`,
    ).run(note, Date.now(), adminId, battleId);

    return { id: b.id, fromStatus: b.status };
  });
}

export function settleDueBattles() {
  const now = Date.now();
  const due = db.prepare("SELECT * FROM battles WHERE status = 'voting' AND ends_at > 0 AND ends_at <= ?").all(now);
  for (const b of due) {
    try {
      finishBattle(b);
    } catch (err) {
      console.error('[arena] 结算失败', b.id, err);
    }
  }
  db.prepare("UPDATE battles SET status = 'expired', finished_at = ? WHERE status = 'pending' AND created_at <= ?").run(
    now,
    now - PENDING_TTL_MS,
  );
}

/* ------------------------------------------------------------------ 兑换商城 */

export function listRewards({ includeHidden = false } = {}) {
  const where = includeHidden ? '' : "WHERE status = 'published'";
  return db
    .prepare(`SELECT * FROM rewards ${where} ORDER BY status DESC, cost ASC`)
    .all()
    .map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      cost: r.cost,
      stock: r.stock,
      image: r.image,
      status: r.status,
      createdAt: r.created_at,
    }));
}

export function redeemReward(userId, rewardId, contact) {
  if (!contact || String(contact).trim().length < 4) {
    throw new HttpError(400, '请填写收货信息（姓名 + 电话 + 地址）');
  }
  return transaction(() => {
    const reward = db.prepare('SELECT * FROM rewards WHERE id = ?').get(rewardId);
    if (!reward || reward.status !== 'published') throw new HttpError(404, '奖品不存在或已下架');
    if (reward.stock <= 0) throw new HttpError(409, '这件奖品已经兑完了');
    const u = db.prepare('SELECT points FROM users WHERE id = ?').get(userId);
    if (!u || u.points < reward.cost) throw new HttpError(400, `积分不足，还差 ${reward.cost - (u?.points || 0)} 分`);

    db.prepare('UPDATE users SET points = points - ? WHERE id = ?').run(reward.cost, userId);
    db.prepare('UPDATE rewards SET stock = stock - 1 WHERE id = ?').run(rewardId);
    const info = db
      .prepare(
        'INSERT INTO redemptions (user_id, reward_id, cost, contact, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(userId, rewardId, reward.cost, String(contact).slice(0, 200), 'pending', Date.now());
    db.prepare('INSERT INTO point_logs (user_id, delta, reason, created_at) VALUES (?, ?, ?, ?)').run(
      userId,
      -reward.cost,
      `兑换：${reward.title}`,
      Date.now(),
    );
    return { id: Number(info.lastInsertRowid), pointsLeft: u.points - reward.cost, title: reward.title };
  });
}

export function myRedemptions(userId, limit = 20) {
  return db
    .prepare(
      `SELECT r.*, w.title AS reward_title FROM redemptions r JOIN rewards w ON w.id = r.reward_id
       WHERE r.user_id = ? ORDER BY r.id DESC LIMIT ?`,
    )
    .all(userId, limit)
    .map((r) => ({
      id: r.id,
      rewardId: r.reward_id,
      title: r.reward_title,
      cost: r.cost,
      contact: r.contact,
      status: r.status,
      createdAt: r.created_at,
    }));
}

export function adminRedemptions(limit = 100) {
  return db
    .prepare(
      `SELECT r.*, w.title AS reward_title, u.display_name, u.username
       FROM redemptions r JOIN rewards w ON w.id = r.reward_id JOIN users u ON u.id = r.user_id
       ORDER BY r.id DESC LIMIT ?`,
    )
    .all(limit)
    .map((r) => ({
      id: r.id,
      title: r.reward_title,
      cost: r.cost,
      contact: r.contact,
      status: r.status,
      createdAt: r.created_at,
      user: { id: r.user_id, displayName: r.display_name, username: r.username },
    }));
}

export function setRedemptionStatus(id, status) {
  if (!['pending', 'shipped', 'cancelled'].includes(status)) throw new HttpError(400, '状态无效');
  const r = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(id);
  if (!r) throw new HttpError(404, '记录不存在');
  if (r.status !== status) {
    transaction(() => {
      db.prepare('UPDATE redemptions SET status = ?, updated_at = ? WHERE id = ?').run(status, Date.now(), id);
      // 取消则退回积分与库存
      if (status === 'cancelled') {
        db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(r.cost, r.user_id);
        db.prepare('UPDATE rewards SET stock = stock + 1 WHERE id = ?').run(r.reward_id);
        db.prepare('INSERT INTO point_logs (user_id, delta, reason, created_at) VALUES (?, ?, ?, ?)').run(
          r.user_id,
          r.cost,
          '兑换取消退回',
          Date.now(),
        );
      }
    });
  }
  return { status };
}
