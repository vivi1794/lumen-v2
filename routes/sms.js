/**
 * 手机号与短信。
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
// ---------------------------------------------------------------- 手机号与短信

/**
 * 短信服务是可插拔的：默认 local（验证码进日志与后台），
 * 配了 GUANGYU_SMS=smsbao / aliyun 及其凭据才走真实短信。
 */

/**
 * 发一个短信验证码。
 * @returns {{id:string, phone:string}} 码的 id 与手机号（明文码只回给 local 模式）
 */

// 申请短信验证码。
// 无论账号是否存在都返回同样的文案 —— 不能用来探测「哪个用户名存在」。
add('POST', '/api/auth/sms/code', async (ctx) => {
  const purpose = ['bind', 'reset', 'login'].includes(ctx.body.purpose) ? ctx.body.purpose : 'reset';
  const generic = { sent: true, message: '如果该账号可用，验证码已经发出' };

  if (purpose === 'bind') {
    if (!ctx.user) throw new HttpError(401, '请先登录');
    const phone = String(ctx.body.phone || '').trim();
    if (!isValidPhone(phone)) throw new HttpError(400, '手机号格式不对');
    const taken = users.byPhone(phone);
    if (taken && taken.id !== ctx.user.id) throw new HttpError(409, '这个手机号已经绑到别的账号了');
    if (!limiter(`sms:bind:${ctx.user.id}`, SMS_HOURLY_LIMIT, 3600_000)) throw new HttpError(429, '发得太频繁了');
    await sendSmsCode({ phone, purpose: 'bind', userId: ctx.user.id });
    return { ...generic, phone: maskPhone(phone) };
  }

  // reset / login：按用户名找有手机号的账号
  const username = String(ctx.body.username || '').trim();
  const row = username ? users.byUsername(username) : null;
  if (!row || !row.phone || !row.phone_verified_at) return generic;
  if (!limiter(`sms:${purpose}:${row.id}`, SMS_HOURLY_LIMIT, 3600_000)) throw new HttpError(429, '发得太频繁了');
  await sendSmsCode({ phone: row.phone, purpose, userId: row.id });
  return generic;
});

// 绑定手机号（需要当前密码确认，防会话劫持）
add('POST', '/api/auth/phone/bind', async (ctx) => {
  const phone = String(ctx.body.phone || '').trim();
  if (!isValidPhone(phone)) throw new HttpError(400, '手机号格式不对');
  const password = String(ctx.body.password || '');
  const me = users.byId(ctx.user.id);
  if (!me || !verifyPassword(password, me.password_hash)) {
    throw new HttpError(401, '密码不正确');
  }
  const taken = users.byPhone(phone);
  if (taken && taken.id !== ctx.user.id) throw new HttpError(409, '这个手机号已经绑到别的账号了');
  checkSmsCode({ phone, purpose: 'bind', code: ctx.body.code });
  users.setPhone(ctx.user.id, phone);
  users.verifyPhone(ctx.user.id);
  return { message: '手机号已绑定', phone: maskPhone(phone) };
}, { auth: 'user', limit: 8 * 1024 });

// 解除手机号绑定（也要密码确认）
add('POST', '/api/auth/phone/unbind', async (ctx) => {
  const me = users.byId(ctx.user.id);
  if (!me || !verifyPassword(String(ctx.body.password || ''), me.password_hash)) {
    throw new HttpError(401, '密码不正确');
  }
  users.clearPhone(ctx.user.id);
  return { message: '手机号已解除绑定' };
}, { auth: 'user', limit: 8 * 1024 });

// 忘记密码：用短信码重置
add('POST', '/api/auth/reset', async (ctx) => {
  const username = String(ctx.body.username || '').trim();
  const row = username ? users.byUsername(username) : null;
  // 不存在的账号也要走完流程再报错，避免账号枚举
  if (!row || !row.phone || !row.phone_verified_at) {
    throw new HttpError(400, '该账号没有绑定手机号，无法用短信重置');
  }
  if (!limiter(`reset:${row.id}`, 5, 3600_000)) throw new HttpError(429, '尝试次数过多，请稍后再试');
  checkSmsCode({ phone: row.phone, purpose: 'reset', code: ctx.body.code });
  const p = validators.password(ctx.body.newPassword);
  if (!p.ok) throw new HttpError(400, p.message);
  transaction(() => {
    users.setPassword(row.id, hashPassword(p.value));
    // 改密码后把所有会话作废
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
  });
  return { message: '密码已重置，请用新密码登录' };
}, { limit: 8 * 1024 });

// 登录状态下改密码
// 为什么要单独做这个接口：原来「忘记密码」只能靠短信重置，而短信通道默认是 local
// （验证码只写日志，用户收不到）。真实环境里一旦用户忘了密码，账号就永久没了 ——
// 管理员也救不回来。这条接口让用户自己就能改密码。
add('POST', '/api/auth/change-password', async (ctx) => {
  const me = users.byId(ctx.user.id);
  if (!me) throw new HttpError(404, '用户不存在');
  // 必须验证当前密码：只靠会话不够 —— 会话被劫持时，攻击者就能把密码改掉
  if (!verifyPassword(String(ctx.body.currentPassword || ''), me.password_hash)) {
    throw new HttpError(401, '当前密码不正确');
  }
  const p = validators.password(ctx.body.newPassword);
  if (!p.ok) throw new HttpError(400, p.message);
  if (verifyPassword(p.value, me.password_hash)) throw new HttpError(400, '新密码不能与当前密码相同');
  const kicked = transaction(() => {
    users.setPassword(me.id, hashPassword(p.value));
    // 密码泄露过，其他设备的登录必须一起失效；当前这个会话保留，用户不会被自己踢下线
    return sessions.destroyAllFor(me.id, ctx.user.token || '');
  });
  return { message: '密码已修改', otherSessionsRevoked: kicked };
}, { auth: 'user', limit: 8 * 1024 });

}
