/**
 * 评论 / 有帮助 / 最佳建议。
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
// ---------------------------------------------------------------- 评论
add('GET', '/api/works/:id/comments', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  return { items: comments.list(id) };
});

add('POST', '/api/works/:id/comments', async (ctx) => {
  const workId = clampInt(ctx.params.id, 1, 1e9, 0);
  const work = liveWork(workId);
  if (!work) throw new HttpError(404, '作品不存在');
  if (!limiter(`comment:${ctx.user.id}`, 30, 5 * 60 * 1000)) throw new HttpError(429, '评论太快了，休息一下');
  const content = cleanText(ctx.body.content, 500);
  if (!content) throw new HttpError(400, '评论不能为空');

  let parentId = ctx.body.parentId ? clampInt(ctx.body.parentId, 1, 1e9, 0) : null;
  if (parentId) {
    const parent = comments.byId(parentId);
    if (!parent || parent.work_id !== workId) parentId = null;
  }

  const g = guardText(content, 'comment', ctx.user.id, 'comment', workId, '评论');
  const kind = ctx.body.kind === 'advice' ? 'advice' : 'comment';
  const id = comments.create({ workId, userId: ctx.user.id, parentId, content: g.text, kind });
  // @提及：被点到名的人收到通知，能跳回上下文
  notifyMentions(g.text, { actorId: ctx.user.id, targetType: 'comment', targetId: id });
  let pointsEarned = 0;
  if (kind === 'advice' && work?.kind === 'practice' && work.author.id !== ctx.user.id) {
    pointsEarned = POINT_RULES.advice;
    awardPoints(ctx.user.id, pointsEarned, '给出拍摄建议');
  }
  return { comment: comments.byIdPublic(id), hint: g.hint || '', pointsEarned };
}, { auth: 'user', limit: 16 * 1024 });

add('POST', '/api/comments/:id/helpful', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const c = comments.byId(id);
  if (!c) throw new HttpError(404, '评论不存在');
  // 已软删的评论不再接受「有用」：评论被删（本人删除或随作品下架一并软删）后不该还能被打标
  if (c.status !== 'published') throw new HttpError(404, '评论不存在');
  return comments.toggleHelpful(id, ctx.user.id);
}, { auth: 'user', body: false });

add('POST', '/api/works/:id/best-advice', async (ctx) => {
  const workId = clampInt(ctx.params.id, 1, 1e9, 0);
  const w = liveWork(workId);
  if (!w) throw new HttpError(404, '作品不存在');
  if (w.author.id !== ctx.user.id) throw new HttpError(403, '只有作者可以采纳建议');
  if (w.kind !== 'practice') throw new HttpError(400, '只有练习作品可以采纳建议');
  const commentId = clampInt(ctx.body.commentId, 1, 1e9, 0);
  const target = comments.setBest(workId, commentId);
  awardPoints(target.user_id, POINT_RULES.bestAdvice, '建议被采纳', { type: 'best_advice', id: commentId });
  return { commentId, pointsEarned: POINT_RULES.bestAdvice };
}, { auth: 'user', limit: 8 * 1024 });

add('DELETE', '/api/comments/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const c = comments.byId(id);
  if (!c) throw new HttpError(404, '评论不存在');
  if (c.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, '无权删除');
  const wasBest = comments.remove(id);
  // 被采纳的建议被删除 → 冲正那笔 +30，并把作品恢复为「可再次采纳」
  if (wasBest?.wasBest) {
    works.clearBestAdvice(wasBest.workId, id);
    reversePoints(wasBest.adviceUserId, POINT_RULES.bestAdvice, '建议被采纳后被删除，积分冲正', {
      type: 'best_advice',
      id,
    });
  }
  return { deleted: true };
}, { auth: 'user', body: false });

}
