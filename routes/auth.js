/**
 * 鉴权：验证码 / 注册 / 登录 / 退出。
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
// ---------------------------------------------------------------- 鉴权

// 图形验证码。SVG 里没有文字节点，脚本只能去做图像识别。
add('GET', '/api/captcha', async (ctx) => {
  if (!limiter(`captcha:${ctx.ip}`, 30, 10 * 60 * 1000)) throw new HttpError(429, '验证码请求过于频繁');
  const { id, svg } = createCaptcha();
  return { id, svg };
});

/**
 * 校验请求里带的验证码。
 * 失败时抛 400 并带上 needCaptcha，前端据此显示验证码输入框。
 */

add('POST', '/api/auth/register', async (ctx) => {
  if (!limiter(`reg:${ctx.ip}`, 10, 10 * 60 * 1000)) throw new HttpError(429, '注册过于频繁，请稍后再试');
  const u = validators.username(ctx.body.username);
  if (!u.ok) throw new HttpError(400, u.message);
  const p = validators.password(ctx.body.password);
  if (!p.ok) throw new HttpError(400, p.message);
  // 注册必须勾选三件套（前端会拦一道，这里再拦一道 —— 不能只靠前端）
  if (ctx.body.agreement !== true) {
    throw new HttpError(400, '请先阅读并同意《用户协议》《隐私政策》《社区公约》');
  }
  // 自适应：同一个 IP 已经注册过几个账号后才要验证码，正常用户不受打扰
  requireCaptcha(ctx, failures.registerNeedsCaptcha({ ip: ctx.ip }));
  if (users.byUsername(u.value)) throw new HttpError(409, '该用户名已被使用');

  const displayName = cleanText(ctx.body.displayName || u.value, 20) || u.value;
  // 管理员是**预置**的，不再由「第一个注册的人」自动获得。
  // 旧逻辑（users.count() === 0 → admin）会让任何人抢先注册就拿到后台，
  // 现在管理员账号一律由 scripts/ensure-admin.mjs 创建。
  const id = users.create({
    username: u.value,
    passwordHash: hashPassword(p.value),
    displayName,
    avatarColor: pickColor(u.value),
  });
  // 协议同意留痕：三份各记一行，记的是版本号
  const ipHash = failures.ipTarget(ctx.ip);
  for (const [doc, version] of Object.entries(legalVersions())) {
    consents.add({ userId: id, doc, version, ipHash });
  }
  // 注册成功 → 这个 IP 的注册计数 +1
  failures.onRegisterSuccess({ ip: ctx.ip });
  issueSession(ctx.res, id, ctx.req);
  return { user: publicUser(users.byId(id)) };
}, { body: true, limit: 8 * 1024 });

}
