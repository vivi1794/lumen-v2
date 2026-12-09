/**
 * 管理后台（含管理员侧）。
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
// ---- 管理员侧 ----
add('GET', '/api/admin/verifications', async () => {
  if (!PII_KEY) throw new HttpError(400, '本服务未启用实名认证');
  verifications.purgeExpired();
  const items = verifications.listAll(100).map((v) => verificationMaskedView(v, users.byId(v.user_id)));
  return { items, pending: items.filter((v) => v.status === 'pending').length };
}, { auth: 'admin' });

// 查看原文：二次授权（要再输一次管理员密码）+ 写审计日志
add('POST', '/api/admin/verifications/:id/plain', async (ctx) => {
  if (!PII_KEY) throw new HttpError(400, '本服务未启用实名认证');
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const v = verifications.byId(id);
  if (!v) throw new HttpError(404, '记录不存在');
  // 二次授权：验证当前管理员的密码
  const admin = users.byId(ctx.user.id);
  if (!admin || !verifyPassword(String(ctx.body.password || ''), admin.password_hash)) {
    throw new HttpError(401, '密码不正确');
  }
  if (!v.real_name_enc) throw new HttpError(410, '这条记录已通过审核，原文不再保留');
  let realName;
  let idCard;
  try {
    realName = decryptPii(v.real_name_enc, PII_KEY);
    idCard = decryptPii(v.id_card_enc, PII_KEY);
  } catch {
    throw new HttpError(500, '解密失败，请检查密钥是否正确');
  }
  // 查看明文必须留痕
  piiAudit.add({ actorId: ctx.user.id, targetUserId: v.user_id, action: 'view_plain' });
  return { realName, idCard, birthday: idCardBirthday(idCard) };
}, { auth: 'admin', limit: 8 * 1024 });

// 通过
add('POST', '/api/admin/verifications/:id/approve', async (ctx) => {
  if (!PII_KEY) throw new HttpError(400, '本服务未启用实名认证');
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const v = verifications.byId(id);
  if (!v) throw new HttpError(404, '记录不存在');
  if (v.status !== 'pending') throw new HttpError(409, '这条记录已经处理过了');
  transaction(() => {
    verifications.approve(id, ctx.user.id, cleanText(ctx.body.reason || '', 100));
    piiAudit.add({ actorId: ctx.user.id, targetUserId: v.user_id, action: 'approve' });
  });
  return { message: '已通过，原文已清除' };
}, { auth: 'admin', limit: 8 * 1024 });

// 驳回
add('POST', '/api/admin/verifications/:id/reject', async (ctx) => {
  if (!PII_KEY) throw new HttpError(400, '本服务未启用实名认证');
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const v = verifications.byId(id);
  if (!v) throw new HttpError(404, '记录不存在');
  if (v.status !== 'pending') throw new HttpError(409, '这条记录已经处理过了');
  const reason = cleanText(ctx.body.reason || '', 100);
  if (reason.length < 2) throw new HttpError(400, '请写明驳回原因');
  transaction(() => {
    verifications.reject(id, ctx.user.id, reason);
    piiAudit.add({ actorId: ctx.user.id, targetUserId: v.user_id, action: 'reject' });
  });
  return { message: '已驳回，原文已清除，30 天后删除本条记录' };
}, { auth: 'admin', limit: 8 * 1024 });

// 审计日志
add('GET', '/api/admin/pii-audit', async (ctx) => {
  const userId = clampInt(ctx.query.get('userId'), 0, 1e9, 0);
  const items = userId ? piiAudit.listByTarget(userId, 100) : piiAudit.listRecent(100);
  return { items };
}, { auth: 'admin' });

// ---------------------------------------------------------------- 管理后台
add('GET', '/api/admin/stats', async () => {
  const one = (sql, ...a) => db.prepare(sql).get(...a).n;
  return {
    stats: {
      ...stats.overview(),
      battlesVoting: one("SELECT COUNT(*) AS n FROM battles WHERE status = 'voting'"),
      battlesFinished: one("SELECT COUNT(*) AS n FROM battles WHERE status = 'finished'"),
      pendingRedemptions: one("SELECT COUNT(*) AS n FROM redemptions WHERE status = 'pending'"),
    },
    log: modlogs.list(8),
  };
}, { auth: 'admin' });

add('GET', '/api/admin/works', async (ctx) => {
  const status = ['published', 'pending', 'rejected', 'removed'].includes(ctx.query.get('status'))
    ? ctx.query.get('status')
    : 'published';
  const rows = db
    .prepare(
      `SELECT w.*, u.display_name, u.username FROM works w JOIN users u ON u.id = w.user_id
       WHERE w.status = ? ORDER BY w.created_at DESC LIMIT 60`,
    )
    .all(status);
  return {
    items: rows.map((r) => ({
      id: r.id,
      title: r.title,
      thumb: r.thumb,
      status: r.status,
      createdAt: r.created_at,
      author: { id: r.user_id, displayName: r.display_name, username: r.username },
      likeCount: r.like_count,
      commentCount: r.comment_count,
    })),
  };
}, { auth: 'admin' });

add('POST', '/api/admin/works/:id/status', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const status = String(ctx.body.status || '');
  if (!['published', 'pending', 'rejected', 'removed'].includes(status)) throw new HttpError(400, '状态无效');
  if (!works.byId(id, 0)) throw new HttpError(404, '作品不存在');
  if (status === 'removed') {
    // 管理员下架：与作者删除共用「下架」原语（评论一并软删 + 写 deleted_at + 清掉采纳标记），
    // 但**不冲正那 30 分**——建议者没有过错，不该为作品被下架买单。
    // 采纳标记必须清掉：评论已被软删、采纳关系已不存在，
    // 留着 best_advice_awarded=1 会让「作者之后再删一次」把这笔分冲掉（时序依赖极脆弱）。
    transaction(() => {
      works.takeDown(id);
      works.clearAdoptMark(id);
    });
  } else {
    works.setStatus(id, status);
  }
  modlogs.add({ targetType: 'work', targetId: id, userId: ctx.user.id, action: `admin:${status}` });
  return { status };
}, { auth: 'admin' });

add('GET', '/api/admin/lexicon', async () => ({ items: lexicon.all() }), { auth: 'admin' });

add('POST', '/api/admin/lexicon', async (ctx) => {
  const word = cleanText(ctx.body.word, 20).toLowerCase();
  if (!word) throw new HttpError(400, '请填写词条');
  const level = ['block', 'mask', 'review'].includes(ctx.body.level) ? ctx.body.level : 'mask';
  const category = cleanText(ctx.body.category, 20) || '未分类';
  if (lexicon.byWord(word)) throw new HttpError(409, '该词条已存在');
  lexicon.add({ word, level, category });
  reloadLexicon();
  return { message: '已添加' };
}, { auth: 'admin' });

add('PATCH', '/api/admin/lexicon/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const patch = {};
  if (ctx.body.level !== undefined) patch.level = ['block', 'mask', 'review'].includes(ctx.body.level) ? ctx.body.level : 'mask';
  if (ctx.body.category !== undefined) patch.category = cleanText(ctx.body.category, 20) || '未分类';
  if (ctx.body.enabled !== undefined) patch.enabled = ctx.body.enabled ? 1 : 0;
  lexicon.update(id, patch);
  reloadLexicon();
  return { message: '已更新' };
}, { auth: 'admin', limit: 8 * 1024 });

add('DELETE', '/api/admin/lexicon/:id', async (ctx) => {
  lexicon.remove(clampInt(ctx.params.id, 1, 1e9, 0));
  reloadLexicon();
  return { deleted: true };
}, { auth: 'admin', body: false });

add('POST', '/api/admin/test-text', async (ctx) => {
  const text = cleanText(ctx.body.text, 500);
  const result = moderator.filter(text);
  return { result, explain: moderator.explain(result) };
}, { auth: 'admin', limit: 8 * 1024 });

// 存储占用与孤儿文件。上传文件以前从不回收，磁盘只增不减 ——
// 后台要能看见「占了多少、有多少是没人要的」，并支持手动清理。
add('GET', '/api/admin/sms-codes', async () => {
  smsCodes.cleanup();
  return {
    provider: smsProvider.kind,
    providerName: smsProvider.name,
    // local 模式下验证码是明文可见的（方便自测），真实短信模式只回哈希
    items: smsCodes.listRecent(50).map((r) => ({
      id: r.id,
      phone: maskPhone(r.phone),
      code: r.code_plain || '（已发送真实短信，平台不保存明文）',
      purpose: r.purpose,
      attempts: r.attempts,
      used: !!r.used_at,
      createdAt: r.created_at,
    })),
  };
}, { auth: 'admin' });

add('GET', '/api/admin/storage', async () => {
  const storage = getStorage();
  const usage = storage.usage();
  const report = collectOrphanFiles({ dryRun: true, storage });
  return {
    kind: storage.kind,
    bytes: usage.bytes,
    files: usage.files,
    scanned: report.scanned,
    referenced: report.referenced,
    orphanCount: report.removed.length,
    orphanBytes: report.removedBytes,
    pendingTickets: uploadTickets.pendingCount(),
    sample: report.removed.slice(0, 20),
    skipped: report.skipped || '',
  };
}, { auth: 'admin' });

add('POST', '/api/admin/storage/gc', async () => {
  const r = collectOrphanFiles();
  const expired = expireStaleTickets();
  return {
    removed: r.removed.length,
    removedBytes: r.removedBytes,
    kept: r.kept.length,
    expired,
    message: `已回收 ${r.removed.length} 个孤儿文件、${expired} 张过期票据`,
  };
}, { auth: 'admin', body: false });

add('GET', '/api/admin/modlogs', async () => ({ items: modlogs.list(100) }), { auth: 'admin' });

}
