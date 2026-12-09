/**
 * 风控看板。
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
// ---------------------------------------------------------------- 风控看板
/**
 * 反作弊的唯一出口：**只展示与人工处置，不自动惩罚**。
 * 规格 §5.3 的边界很清楚 —— 家庭共用设备是常态，撞指纹不是罪证。
 */
add('GET', '/api/admin/risk', async (ctx) => {
  const status = ['open', 'resolved', 'dismissed', 'all'].includes(ctx.query.get('status'))
    ? ctx.query.get('status')
    : 'open';
  return {
    summary: riskSummary(),
    rules: RISK_RULES,
    flags: listRiskFlags({ status, limit: 100 }),
    devices: listDevices({ limit: 50 }),
  };
}, { auth: 'admin' });

/** 处理一条标记：resolved = 确实有问题且已处置；dismissed = 误报 */
add('POST', '/api/admin/risk/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const status = ['resolved', 'dismissed'].includes(ctx.body.status) ? ctx.body.status : '';
  if (!status) throw new HttpError(400, '处置结果无效');
  const row = db.prepare('SELECT * FROM risk_flags WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, '标记不存在');
  resolveRiskFlag(id, status, ctx.user.id);
  modlogs.add({
    targetType: row.target_type || 'risk',
    targetId: row.target_id,
    userId: ctx.user.id,
    action: `risk:${status}`,
    excerpt: `${row.kind} ${row.detail}`.slice(0, 120),
  });
  return { message: status === 'dismissed' ? '已忽略（判定为误报）' : '已标记为处理完毕' };
}, { auth: 'admin', limit: 8 * 1024 });

/**
 * 作废一局可疑对决。
 *
 * 走 arena.voidBattle：voting 直接作废不产生 ELO；finished 会反向冲正
 * 段位分、战绩与已发积分 —— 否则「先结算再作废」等于白送分。
 * 记录不删除：物理删除会级联抹掉证据（v1 的教训）。
 */
add('POST', '/api/admin/battles/:id/void', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const reason = cleanText(ctx.body.reason || '', 200);
  const done = voidBattle(id, reason || '风控作废', ctx.user.id);
  if (!done) throw new HttpError(409, '这局对决已经作废过了');
  modlogs.add({
    targetType: 'battle',
    targetId: id,
    userId: ctx.user.id,
    action: 'risk:voided',
    excerpt: reason || '风控作废',
  });
  return { message: done.fromStatus === 'finished' ? '已作废，段位分与积分已冲正' : '已作废，这局不计段位' };
}, { auth: 'admin', limit: 8 * 1024 });

}
