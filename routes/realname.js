/**
 * 实名认证。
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
// ---------------------------------------------------------------- 实名认证
/**
 * 实名认证。评审的九问在这里落地：
 * - 加密在**服务端**做，前端只把明文 POST 过来
 * - 密钥来自环境变量 GUANGYU_PII_KEY；**没配置就整个功能关闭**（绝不明文存储）
 * - 审核员默认只看脱敏值；查看原文要二次授权，且一定写审计日志
 * - 审核通过 → **不保留原文**（只留脱敏值与审核时间）
 * - 驳回 → 原文当场清除，30 天后整条记录删除
 * - 用户可自己发起删除；管理员不能随意删（只有用户发起或到期自动清除）
 * - 告知同意是**独立的勾选项**，不混在通用协议里
 */

add('GET', '/api/me/verification', async (ctx) => {
  if (!piiEnabled()) return { enabled: false, status: 'disabled' };
  const v = verifications.byUser(ctx.user.id);
  const me = users.byId(ctx.user.id);
  return {
    enabled: true,
    verified: !!me?.verified_at,
    status: v ? v.status : 'none',
    reason: v?.reason || '',
    createdAt: v?.created_at || 0,
    // 用户自己也能看到自己提交过的脱敏值
    realName: v?.real_name_mask || '',
    idCard: v?.id_card_mask || '',
  };
}, { auth: 'user' });

// 提交实名信息
add('POST', '/api/me/verification', async (ctx) => {
  if (!PII_KEY) throw new HttpError(400, '本服务未启用实名认证');
  const b = ctx.body;
  // 独立的告知同意勾选，不能混在通用协议里
  if (b.consent !== true) throw new HttpError(400, '请先阅读并同意实名认证说明');
  const realName = cleanText(b.realName || '', 20);
  const idCard = String(b.idCard || '').trim().toUpperCase();
  if (!isValidRealName(realName)) throw new HttpError(400, '请填写真实姓名');
  if (!isValidIdCard(idCard)) throw new HttpError(400, '身份证号格式不对');

  const existing = verifications.byUser(ctx.user.id);
  if (existing && existing.status === 'pending') {
    throw new HttpError(409, '你已有一份待审核的提交，请等审核结果');
  }
  const cardHash = idCardHash(idCard, PII_KEY);
  if (verifications.idCardTaken(cardHash, ctx.user.id)) {
    throw new HttpError(409, '这个身份证已经绑定到别的账号了');
  }

  const realNameEnc = encryptPii(realName, PII_KEY);
  const idCardEnc = encryptPii(idCard, PII_KEY);
  const realNameMask = maskName(realName);
  const idCardMask = maskIdCard(idCard);

  transaction(() => {
    if (existing) {
      // 重新提交：换掉旧记录
      db.prepare('DELETE FROM verifications WHERE id = ?').run(existing.id);
      // 重新提交 = 回到审核流程，实名标记先摘掉，
      // 免得「已通过」与「待审核」两个状态同时成立
      db.prepare('UPDATE users SET verified_at = 0 WHERE id = ?').run(ctx.user.id);
    }
    verifications.create({ userId: ctx.user.id, realNameEnc, idCardEnc, realNameMask, idCardMask, idCardHash: cardHash });
    piiAudit.add({ actorId: ctx.user.id, targetUserId: ctx.user.id, action: 'submit' });
  });
  return { message: '已提交，等待审核', realName: realNameMask, idCard: idCardMask };
}, { auth: 'user', limit: 8 * 1024 });

// 用户自己发起删除实名信息
add('POST', '/api/me/verification/delete', async (ctx) => {
  if (!PII_KEY) throw new HttpError(400, '本服务未启用实名认证');
  const n = verifications.purgeByUser(ctx.user.id);
  piiAudit.add({ actorId: ctx.user.id, targetUserId: ctx.user.id, action: 'delete_request' });
  return { message: n ? '实名信息已删除' : '没有可删除的实名信息' };
}, { auth: 'user', body: false });

}
