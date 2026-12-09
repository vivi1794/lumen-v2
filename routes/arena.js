/**
 * 擂台（PK）。
 * 从 server.js 逐字搬迁，handler 逻辑不变；共享符号来自 ./shared.js。
 */
import {
  CAPTCHA_THRESHOLD,
  CSP,
  HOST,
  HttpError,
  LEGAL_DOCS,
  LEGAL_KEYS,
  LIMITS_ON,
  Moderator,
  PHONE_2FA,
  PII_KEY,
  POINT_RULES,
  PORT,
  PUBLIC_DIR,
  RISK_RULES,
  ROOT,
  SEASON_MS,
  SMS_CODE_TTL_MS,
  SMS_COOLDOWN_MS,
  SMS_HOURLY_LIMIT,
  STORAGE_ORIGINS,
  TICKET_TTL_MS,
  TIERS,
  UPLOAD_DIR,
  UPLOAD_EXTS,
  UPLOAD_SLOTS,
  acceptBattle,
  adminRedemptions,
  afterVote,
  assertMessageable,
  awardPoints,
  blocks,
  bookmarks,
  bucket,
  checkImage,
  checkSmsCode,
  clampInt,
  cleanText,
  clearSession,
  closeSeason,
  collectOrphanFiles,
  comments,
  consents,
  conversations,
  createBattle,
  createCaptcha,
  createRateLimiter,
  createRematch,
  createSmsProvider,
  crypto,
  curations,
  currentSeason,
  currentUser,
  db,
  declineBattle,
  decodeImage,
  decryptPii,
  encryptPii,
  events,
  expireStaleTickets,
  fail,
  failures,
  fingerprintOf,
  finishBattle,
  follows,
  fs,
  generateCode,
  getBattle,
  getStorage,
  guardText,
  hashCode,
  hashPassword,
  http,
  idCardBirthday,
  idCardHash,
  integrityEnabled,
  invalidateCaptcha,
  isShortRematch,
  isValidIdCard,
  isValidPhone,
  isValidRealName,
  issueSession,
  json,
  ladder,
  legalDoc,
  legalVersions,
  lexicon,
  likes,
  limiter,
  listBattles,
  listDevices,
  listRewards,
  listRiskFlags,
  listSeasons,
  liveWork,
  logError,
  logInfo,
  logRequest,
  maskIdCard,
  maskName,
  maskPhone,
  moderator,
  modlogs,
  myRedemptions,
  notifications,
  notifyMentions,
  openSeason,
  originAllowed,
  path,
  pickColor,
  piiAudit,
  piiEnabled,
  pointsHistory,
  pubEvent,
  publicUser,
  publicUsers,
  readBody,
  readJson,
  readPiiKey,
  redeemReward,
  reloadLexicon,
  removeUpload,
  reports,
  requireCaptcha,
  resolveRiskFlag,
  reversePoints,
  riskSummary,
  runReadinessChecks,
  safeDecode,
  saveUpload,
  seasonInfo,
  sendMessage,
  sendSmsCode,
  serveStatic,
  sessions,
  setRedemptionStatus,
  settleDueBattles,
  settleDueSeasons,
  smsCodes,
  smsProvider,
  sniffImage,
  softReset,
  startGarbageCollector,
  stats,
  takeDownWork,
  tierOf,
  titleExcerpt,
  transaction,
  transferPoints,
  uploadTickets,
  userSeasonHistory,
  userStats,
  users,
  validators,
  verificationMaskedView,
  verifications,
  verifyCaptcha,
  verifyPassword,
  voidBattle,
  voteBattle,
  workDownloads,
  works,
  worksReviewOn,
} from "./shared.js";

export function register(add) {
// ---------------------------------------------------------------- 擂台（PK）
add('GET', '/api/battles', async (ctx) => {
  settleDueSeasons();
  const scope = ['arena', 'mine', 'history'].includes(ctx.query.get('scope')) ? ctx.query.get('scope') : 'arena';
  if (scope === 'mine' && !ctx.user) throw new HttpError(401, '请先登录');
  // lane=real / lane=aigc —— 擂台页切赛道用；不传就是两条赛道的混合流
  const lane = ctx.query.get('lane') === 'aigc' ? 'aigc' : ctx.query.get('lane') === 'real' ? 'real' : '';
  return { items: listBattles({ scope, viewerId: ctx.user?.id || 0, limit: 24, lane }), scope, lane };
});

add('POST', '/api/battles', async (ctx) => {
  if (!limiter(`battle:${ctx.user.id}`, 12, 24 * 3600 * 1000)) throw new HttpError(429, '今天发起的对决有点多了');
  const opponentId = clampInt(ctx.body.opponentId, 1, 1e9, 0);
  const workId = clampInt(ctx.body.workId, 1, 1e9, 0);
  if (!opponentId || !workId) throw new HttpError(400, '请选择你的作品和对手');
  const id = createBattle({
    challengerId: ctx.user.id,
    opponentId,
    workId,
    theme: cleanText(ctx.body.theme, 20),
    message: guardText(cleanText(ctx.body.message, 60), 'battle', ctx.user.id, 'battle').text,
  });
  return { battle: getBattle(id, ctx.user.id), message: '战书已送出，等对方应战' };
}, { auth: 'user', limit: 16 * 1024 });

add('GET', '/api/battles/:id', async (ctx) => {
  const b = getBattle(clampInt(ctx.params.id, 1, 1e9, 0), ctx.user?.id || 0);
  if (!b) throw new HttpError(404, '对决不存在');
  return { battle: b };
});

/**
 * 发起复赛：只能由原局当事人点，对手自动取另一方。
 * 7 天内的复赛不改 ELO、积分减半（防互刷），超过 7 天按普通局结算。
 */
add('POST', '/api/battles/:id/rematch', async (ctx) => {
  if (!limiter(`rematch:${ctx.user.id}`, 12, 24 * 3600 * 1000)) throw new HttpError(429, '今天发起的对决有点多了');
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const workId = clampInt(ctx.body.workId, 1, 1e9, 0);
  if (!workId) throw new HttpError(400, '请选择你的作品');
  const newId = createRematch({ battleId: id, challengerId: ctx.user.id, workId });
  return { id: newId, message: '复赛邀请已发出' };
}, { auth: 'user', limit: 8 * 1024 });

add('POST', '/api/battles/:id/accept', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const workId = clampInt(ctx.body.workId, 1, 1e9, 0);
  if (!workId) throw new HttpError(400, '请选择一张应战作品');
  acceptBattle(id, ctx.user.id, workId);
  return { battle: getBattle(id, ctx.user.id), message: '已应战，投票开始' };
}, { auth: 'user', limit: 8 * 1024 });

add('POST', '/api/battles/:id/decline', async (ctx) => {
  declineBattle(clampInt(ctx.params.id, 1, 1e9, 0), ctx.user.id);
  return { message: '已拒绝这场对决' };
}, { auth: 'user', body: false });

add('POST', '/api/battles/:id/vote', async (ctx) => {
  if (!limiter(`vote:${ctx.user.id}`, 120, 3600 * 1000)) throw new HttpError(429, '投票太频繁了');
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const res = voteBattle(id, ctx.user.id, String(ctx.body.side || ''));
  // 反作弊是**旁路**：指纹只是证据，绝不影响投票本身的成败。
  // 没有 X-Device-Id 的老客户端照样能投票，只是不产生聚集检测数据。
  const deviceHash = fingerprintOf(ctx.req);
  if (deviceHash) {
    try {
      afterVote({ battleId: id, userId: ctx.user.id, deviceHash });
    } catch (err) {
      logError(err, ctx.req);
    }
  }
  return { ...res, battle: getBattle(id, ctx.user.id) };
}, { auth: 'user', limit: 8 * 1024 });

add('GET', '/api/ladder', async (ctx) => {
  settleDueBattles();
  settleDueSeasons();
  // season=<id> 读历史赛季快照；不传就是当前季实时榜
  const seasonId = clampInt(ctx.query.get('season'), 0, 1e9, 0);
  // lane=aigc 读 AIGC 赛道的独立榜（rating_ai），与实拍榜互不干扰
  const lane = ctx.query.get('lane') === 'aigc' ? 'aigc' : 'real';
  const board = ladder({ seasonId, limit: 30, lane });
  const items = board.items.map((u) => ({
    id: u.id,
    displayName: u.displayName,
    avatarColor: u.avatarColor,
    rating: u.rating,
    peakRating: u.peakRating,
    rank: u.rank,
    wins: u.wins,
    losses: u.losses,
    battleCount: u.battles,
    tier: tierOf(u.rating),
  }));
  const me = ctx.user
    ? {
        user: publicUser(ctx.user),
        tier: tierOf(lane === 'aigc' ? ctx.user.rating_ai : ctx.user.rating),
        rank: users.rankOf(ctx.user.id, lane)?.rank ?? null,
        rating: lane === 'aigc' ? ctx.user.rating_ai : ctx.user.rating,
        // 战绩按赛道给：AIGC 榜上显示的是 AI 赛场的胜负，不是实拍的总账
        wins: lane === 'aigc' ? ctx.user.wins_ai : ctx.user.wins,
        losses: lane === 'aigc' ? ctx.user.losses_ai : ctx.user.losses,
        battleCount: lane === 'aigc' ? ctx.user.battle_count_ai : ctx.user.battle_count,
      }
    : null;
  return { items, me, season: board.season, seasons: listSeasons(12), lane };
});

/** 当前赛季信息：剩余天数、总人数，前端据此显示「距赛季结束 N 天」 */
add('GET', '/api/season', async () => {
  settleDueSeasons();
  return { season: seasonInfo(), history: listSeasons(12) };
});

add('GET', '/api/me/works', async (ctx) => {
  const rows = db
    .prepare(
      `SELECT id, title, thumb, kind, like_count, media_type, is_ai, duration FROM works
       WHERE user_id = ? AND status = 'published' ORDER BY created_at DESC LIMIT 40`,
    )
    .all(ctx.user.id);
  return {
    items: rows.map((r) => ({
      id: r.id,
      title: r.title,
      thumb: r.thumb,
      kind: r.kind,
      likeCount: r.like_count,
      mediaType: r.media_type || 'photo',
      isAi: r.is_ai ? 1 : 0,
      lane: r.is_ai ? 'aigc' : 'real',
      duration: r.duration || 0,
    })),
  };
}, { auth: 'user' });

}
