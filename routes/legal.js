/**
 * 协议与账号：协议文件 / 当前用户 / 改密码 / 注销。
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
// ---------------------------------------------------------------- 协议文件
// 正文放在服务端（lib/legal.js）：注册留痕的版本号必须和用户看到的正文对得上，
// 两处各存一份迟早对不上。
add('GET', '/api/legal', async () => ({
  items: LEGAL_KEYS.map((k) => ({
    key: k,
    version: LEGAL_DOCS[k].version,
    title: LEGAL_DOCS[k].title,
  })),
}));

add('GET', '/api/legal/:doc', async (ctx) => {
  const doc = legalDoc(ctx.params.doc);
  if (!doc) throw new HttpError(404, '没有这份协议');
  return doc;
});

// 我同意过哪些协议、哪一版（用户自己看）
add('GET', '/api/me/consents', async (ctx) => ({ items: consents.listByUser(ctx.user.id) }), { auth: 'user' });

// 管理员看全站同意记录（合规留痕）
add('GET', '/api/admin/consents', async () => ({ items: consents.listAll(200) }), { auth: 'admin' });

add('POST', '/api/auth/login', async (ctx) => {
  const key = `login:${ctx.ip}:${String(ctx.body.username || '').slice(0, 20)}`;
  // 演示期放宽到 20 次/10 分钟，方便切换账号；生产建议 5–10 次
  if (!limiter(key, 20, 10 * 60 * 1000)) throw new HttpError(429, '尝试次数过多，请 10 分钟后再试');
  const username = String(ctx.body.username || '').trim();
  // 自适应：同一账号或同一 IP 连续失败到阈值后才要验证码
  requireCaptcha(ctx, failures.needsCaptcha({ username, ip: ctx.ip }));
  const row = users.byUsername(username);
  const ok = row && verifyPassword(String(ctx.body.password || ''), row.password_hash);
  if (!ok) {
    failures.bump('user', username.toLowerCase());
    failures.bump('ip', failures.ipTarget(ctx.ip));
    // 失败后告诉前端「现在需要验证码」，下一次请求就会带上验证码框
    const need = failures.needsCaptcha({ username, ip: ctx.ip });
    throw new HttpError(401, '用户名或密码错误', need ? { needCaptcha: true } : {});
  }
  if (row.status === 'banned') throw new HttpError(403, '该账号已被封禁，如有疑问请联系管理员');
  if (row.status === 'deleted') throw new HttpError(403, '该账号已注销');

  // 二次验证：绑定了手机号的用户，登录还需要短信验证码。
  // 第一次不带 code 的请求会拿到 needPhoneCode，前端弹出验证码框再提交一次。
  if (PHONE_2FA && row.phone && row.phone_verified_at) {
    const smsCode = String(ctx.body.phoneCode || '').trim();
    if (!smsCode) {
      throw new HttpError(401, '请输入手机验证码', { needPhoneCode: true, phone: maskPhone(row.phone) });
    }
    checkSmsCode({ phone: row.phone, purpose: 'login', code: smsCode });
  }

  // 登录成功 → 账号与 IP 两个维度的失败计数都复位
  // （一次成功登录证明这个出口不是纯恶意，共用出口的其他人不会被误伤）
  failures.onLoginSuccess({ username, ip: ctx.ip });
  issueSession(ctx.res, row.id, ctx.req);
  return { user: publicUser(row) };
}, { limit: 8 * 1024 });

add('POST', '/api/auth/logout', async (ctx) => {
  clearSession(ctx.req, ctx.res);
  return { loggedOut: true };
}, { body: false });

add('GET', '/api/me', async (ctx) => {
  if (!ctx.user) return { user: null };
  const me = users.byId(ctx.user.id);
  return {
    user: publicUser(ctx.user),
    tier: tierOf(ctx.user.rating),
    tiers: TIERS.map(({ key, name, min, color }) => ({ key, name, min, color })),
    stats: userStats(ctx.user.id),
    points: pointsHistory(ctx.user.id, 20),
    // 手机号只回脱敏值，完整号码不出这个接口
    phone: me?.phone ? { bound: true, verified: !!me.phone_verified_at, masked: maskPhone(me.phone) } : { bound: false },
    // 实名认证状态（原文永远不出这个接口）
    verification: {
      enabled: piiEnabled(),
      verified: !!me?.verified_at,
      status: me?.verified_at ? 'approved' : verifications.byUser(ctx.user.id)?.status || 'none',
      reason: verifications.byUser(ctx.user.id)?.reason || '',
    },
  };
});

add('PATCH', '/api/me', async (ctx) => {
  const b = ctx.body;
  let displayName;
  let bio;
  if (b.displayName !== undefined) {
    displayName = cleanText(b.displayName, 20);
    if (displayName.length < 1) throw new HttpError(400, '昵称不能为空');
    displayName = guardText(displayName, 'displayName', ctx.user.id, 'profile').text;
  }
  if (b.bio !== undefined) {
    bio = guardText(cleanText(b.bio, 160), 'bio', ctx.user.id, 'profile').text;
  }
  const avatarColor = typeof b.avatarColor === 'string' && /^#[0-9a-f]{6}$/i.test(b.avatarColor) ? b.avatarColor : undefined;
  users.update(ctx.user.id, { displayName, bio, avatarColor });
  return { user: publicUser(users.byId(ctx.user.id)) };
}, { auth: 'user' });

/**
 * 注销账号
 * ---------------------------------------------------------------
 * 策略：**软注销 + 匿名化**，不硬删数据。
 *
 * | 数据 | 处理 |
 * | --- | --- |
 * | 账号 | status = 'deleted'，会话全部销毁，密码置为随机（登不进去） |
 * | 昵称/头像/简介 | 「已注销用户」+ 灰色头像 + 简介清空 |
 * | 手机号/实名 | 清空（个人可识别信息不留） |
 * | 作品 | **全部软下架**，署名匿名。行与文件留着（已结算的对决还要显示配图） |
 * | 评论 | 默认保留；勾选「同时删除我的评论」才删 |
 * | 私信 | 历史保留，对端显示「该用户已注销」 |
 *
 * 为什么作品是下架而不是彻底删：作品文件可能被已结算的对决指着，
 * 硬删会留下孤儿文件；而且积分账要能对得上（走的是和「删作品」同一条下架原语）。
 */
add('POST', '/api/me/delete', async (ctx) => {
  const me = users.byId(ctx.user.id);
  if (!me) throw new HttpError(404, '用户不存在');
  // 不可逆操作，必须验证当前密码：不能只靠会话
  if (!verifyPassword(String(ctx.body.password || ''), me.password_hash)) {
    throw new HttpError(401, '密码不正确');
  }
  const purgeComments = ctx.body.purgeComments === true;
  const userId = me.id;

  const takenDown = transaction(() => {
    // 1) 作品全部软下架（和手动删作品同一条路径，积分照常冲正）
    const ids = db.prepare("SELECT id FROM works WHERE user_id = ? AND status = 'published'").all(userId).map((r) => r.id);
    for (const id of ids) takeDownWork(id, userId);

    // 2) 评论：可选删除
    if (purgeComments) {
      db.prepare("UPDATE comments SET status = 'deleted' WHERE user_id = ? AND status = 'published'").run(userId);
    }

    // 3) 账号匿名化 + 个人可识别信息清空
    db.prepare(
      `UPDATE users SET
         status = 'deleted',
         display_name = '已注销用户',
         avatar_color = '#6b6b6b',
         bio = '',
         phone = '',
         phone_verified_at = 0,
         verified_at = 0,
         password_hash = ?
       WHERE id = ?`,
    ).run(hashPassword(crypto.randomBytes(24).toString('base64url')), userId);

    // 4) 实名记录整体删掉（原文本来就不留，脱敏值也不留）
    db.prepare('DELETE FROM verifications WHERE user_id = ?').run(userId);

    // 5) 会话全部作废
    sessions.destroyAllFor(userId);

    // 6) 留痕
    modlogs.add({
      targetType: 'user',
      targetId: userId,
      userId,
      action: 'account:deleted',
      excerpt: `用户注销账号${purgeComments ? '（同时删除评论）' : ''}`,
    });
    return ids.length;
  });

  return { message: '账号已注销', worksTakenDown: takenDown, commentsDeleted: purgeComments };
}, { auth: 'user', limit: 8 * 1024 });

}
