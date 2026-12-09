/**
 * 作品审核 / 举报管理 / 用户管理 / 活动与奖励管理。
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
// ---------------------------------------------------------------- 作品审核
/**
 * 「先审后发」的审核队列。
 *
 * 机器审核（lib/imagecheck.js）没配第三方账号时只挡文本，
 * 图片违规挡不住 —— 所以开了 GUANGYU_WORKS_REVIEW 之后，
 * 新作品先落在这个队列里，由管理员看图放行。
 */
add('GET', '/api/admin/works/pending', async () => ({
  items: works.pendingReview(50),
  reviewOn: worksReviewOn(),
}), { auth: 'admin' });

add('POST', '/api/admin/works/:id/moderate', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const w = works.byId(id, 0);
  if (!w) throw new HttpError(404, '作品不存在');
  const action = ctx.body.action === 'reject' ? 'reject' : 'approve';
  const note = cleanText(ctx.body.note || '', 200);
  if (action === 'reject' && note.length < 2) throw new HttpError(400, '请写明驳回原因');
  transaction(() => {
    works.moderate(id, action, ctx.user.id, note);
    modlogs.add({
      targetType: 'work',
      targetId: id,
      userId: ctx.user.id,
      action: action === 'reject' ? 'review:rejected' : 'review:approved',
      excerpt: note || titleExcerpt(id),
    });
    // 驳回 = 这件作品不该公开，直接下架（走同一条下架原语，积分照常冲正）
    if (action === 'reject') takeDownWork(id, ctx.user.id);
  });
  return { message: action === 'reject' ? '已驳回并下架' : '已放行' };
}, { auth: 'admin', limit: 8 * 1024 });


add('GET', '/api/admin/reports', async (ctx) => ({
  items: reports.list(ctx.query.get('status') === 'all' ? '' : 'open'),
}), { auth: 'admin' });

add('POST', '/api/admin/reports/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const status = ['resolved', 'dismissed'].includes(ctx.body.status) ? ctx.body.status : 'resolved';
  reports.resolve(id, ctx.user.id, status);
  if (ctx.body.removeTarget) {
    const r = db.prepare('SELECT * FROM reports WHERE id = ?').get(id);
    // 处理举报并下架作品：与管理后台的「下架」走同一个原语（评论一并软删 + 写 deleted_at + 清采纳标记），
    // 同样不退建议者的 30 分——建议者没有过错。
    if (r?.target_type === 'work') {
      transaction(() => {
        works.takeDown(r.target_id);
        works.clearAdoptMark(r.target_id);
      });
    }
    if (r?.target_type === 'comment') comments.setStatus(r.target_id, 'removed');
  }
  return { message: '已处理' };
}, { auth: 'admin' });

add('GET', '/api/admin/users', async (ctx) => {
  const q = cleanText(ctx.query.get('q') || '', 20);
  const rows = users.list({ q, limit: 100 });
  return {
    items: rows.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      avatarColor: u.avatar_color,
      role: u.role,
      status: u.status,
      createdAt: u.created_at,
      workCount: u.work_count,
    })),
  };
}, { auth: 'admin' });

add('PATCH', '/api/admin/users/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  if (id === ctx.user.id) throw new HttpError(400, '不能修改自己的账号状态');
  const target = users.byId(id);
  if (!target) throw new HttpError(404, '用户不存在');
  if (ctx.body.status !== undefined) {
    const status = ctx.body.status === 'banned' ? 'banned' : 'active';
    users.setStatus(id, status);
    modlogs.add({ targetType: 'user', targetId: id, userId: ctx.user.id, action: `admin:${status}` });
  }
  if (ctx.body.role !== undefined) {
    users.setRole(id, ctx.body.role === 'admin' ? 'admin' : 'user');
  }
  return { message: '已更新' };
}, { auth: 'admin', limit: 8 * 1024 });

add('GET', '/api/admin/events', async (ctx) => {
  const all = events
    .list({ scope: 'upcoming', viewerId: ctx.user.id, includeDrafts: true, limit: 100 })
    .concat(events.list({ scope: 'past', viewerId: ctx.user.id, includeDrafts: true, limit: 100 }));
  const seen = new Set();
  return { items: all.filter((e) => (seen.has(e.id) ? false : seen.add(e.id))) };
}, { auth: 'admin' });

add('POST', '/api/admin/events', async (ctx) => {
  const b = ctx.body;
  const title = cleanText(b.title, 60);
  if (!title) throw new HttpError(400, '请填写活动标题');
  const startsAt = Date.parse(b.startsAt);
  if (!Number.isFinite(startsAt)) throw new HttpError(400, '请填写正确的开始时间');
  const endsAt = b.endsAt ? Date.parse(b.endsAt) : 0;
  if (!Number.isFinite(endsAt)) throw new HttpError(400, '结束时间格式错误');

  let cover = '';
  if (b.coverImage) {
    cover = (await saveUpload(`e-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, b.coverImage, { maxBytes: 4 * 1024 * 1024 })).url;
  } else if (typeof b.cover === 'string' && b.cover.startsWith('/uploads/')) {
    cover = b.cover;
  }

  const id = events.create({
    creatorId: ctx.user.id,
    title,
    cover,
    city: cleanText(b.city, 20),
    venue: cleanText(b.venue, 60),
    address: cleanText(b.address, 120),
    startsAt,
    endsAt: Number.isFinite(endsAt) ? endsAt : 0,
    capacity: clampInt(b.capacity, 0, 10000, 0),
    feeCents: clampInt(b.feeCents, 0, 10_000_000, 0),
    description: cleanText(b.description, 2000),
    status: ['published', 'draft', 'cancelled'].includes(b.status) ? b.status : 'published',
    checkinCode: cleanText(b.checkinCode, 12).toUpperCase() || crypto.randomBytes(3).toString('hex').toUpperCase(),
  });
  return { id, event: pubEvent(events.byId(id, ctx.user.id), ctx.user) };
}, { auth: 'admin', limit: 6 * 1024 * 1024 });

add('PATCH', '/api/admin/events/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  if (!events.byId(id)) throw new HttpError(404, '活动不存在');
  const b = ctx.body;
  const patch = {};
  if (b.title !== undefined) patch.title = cleanText(b.title, 60);
  if (b.city !== undefined) patch.city = cleanText(b.city, 20);
  if (b.venue !== undefined) patch.venue = cleanText(b.venue, 60);
  if (b.address !== undefined) patch.address = cleanText(b.address, 120);
  if (b.startsAt !== undefined) {
    const t = Date.parse(b.startsAt);
    if (!Number.isFinite(t)) throw new HttpError(400, '开始时间格式错误');
    patch.startsAt = t;
  }
  if (b.endsAt !== undefined) {
    const t = b.endsAt ? Date.parse(b.endsAt) : 0;
    if (!Number.isFinite(t)) throw new HttpError(400, '结束时间格式错误');
    patch.endsAt = t;
  }
  if (b.capacity !== undefined) patch.capacity = clampInt(b.capacity, 0, 10000, 0);
  if (b.feeCents !== undefined) patch.feeCents = clampInt(b.feeCents, 0, 10_000_000, 0);
  if (b.description !== undefined) patch.description = cleanText(b.description, 2000);
  if (b.status !== undefined) patch.status = ['published', 'draft', 'cancelled'].includes(b.status) ? b.status : 'published';
  if (b.checkinCode !== undefined) patch.checkinCode = cleanText(b.checkinCode, 12).toUpperCase();
  if (b.coverImage) {
    patch.cover = (await saveUpload(`e-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, b.coverImage, { maxBytes: 4 * 1024 * 1024 })).url;
  }
  events.update(id, patch);
  return { event: pubEvent(events.byId(id, ctx.user.id), ctx.user) };
}, { auth: 'admin', limit: 6 * 1024 * 1024 });

add('DELETE', '/api/admin/events/:id', async (ctx) => {
  events.remove(clampInt(ctx.params.id, 1, 1e9, 0));
  return { deleted: true };
}, { auth: 'admin', body: false });

add('GET', '/api/admin/rewards', async () => ({ items: listRewards({ includeHidden: true }) }), { auth: 'admin' });

add('POST', '/api/admin/rewards', async (ctx) => {
  const b = ctx.body;
  const title = cleanText(b.title, 40);
  if (!title) throw new HttpError(400, '请填写奖品名称');
  const cost = clampInt(b.cost, 1, 1_000_000, 0);
  if (!cost) throw new HttpError(400, '请填写所需积分');
  let image = '';
  if (b.imageData) image = (await saveUpload(`r-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, b.imageData, { maxBytes: 3 * 1024 * 1024 })).url;
  db.prepare(
    'INSERT INTO rewards (title, description, cost, stock, image, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(title, cleanText(b.description, 200), cost, clampInt(b.stock, 0, 9999, 0), image, 'published', Date.now());
  return { items: listRewards({ includeHidden: true }), message: '奖品已上架' };
}, { auth: 'admin', limit: 4 * 1024 * 1024 });

add('PATCH', '/api/admin/rewards/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const map = { title: 'title', description: 'description', cost: 'cost', stock: 'stock', status: 'status' };
  for (const [k, col] of Object.entries(map)) {
    if (ctx.body[k] !== undefined) {
      const v = k === 'cost' || k === 'stock' ? clampInt(ctx.body[k], k === 'cost' ? 1 : 0, 1_000_000, 0) : cleanText(String(ctx.body[k]), 200);
      db.prepare(`UPDATE rewards SET ${col} = ? WHERE id = ?`).run(v, id);
    }
  }
  return { items: listRewards({ includeHidden: true }), message: '已更新' };
}, { auth: 'admin', limit: 8 * 1024 });

add('DELETE', '/api/admin/rewards/:id', async (ctx) => {
  db.prepare('DELETE FROM rewards WHERE id = ?').run(clampInt(ctx.params.id, 1, 1e9, 0));
  return { items: listRewards({ includeHidden: true }), deleted: true };
}, { auth: 'admin', body: false });

add('GET', '/api/admin/redemptions', async () => ({ items: adminRedemptions(100) }), { auth: 'admin' });

add('POST', '/api/admin/redemptions/:id', async (ctx) => {
  return { ...setRedemptionStatus(clampInt(ctx.params.id, 1, 1e9, 0), String(ctx.body.status || '')), message: '已更新' };
}, { auth: 'admin', limit: 8 * 1024 });

add('POST', '/api/admin/battles/:id/settle', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const res = finishBattle(id);
  if (!res) throw new HttpError(409, '这场对决不在投票中，无法结算');
  return { ...res, battle: getBattle(id, ctx.user.id), message: '已结算' };
}, { auth: 'admin', limit: 8 * 1024 });


}
