/**
 * 策展合集。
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
// ---------------------------------------------------------------- 策展合集
/** 合集对外的形状 */
function curationPublic(c, viewerId = 0) {
  const workIds = curations.workIds(c.id);
  return {
    id: c.id,
    userId: c.user_id,
    username: c.username || '',
    displayName: c.display_name || '',
    avatarColor: c.avatar_color || '#555',
    title: c.title,
    description: c.description || '',
    cover: c.cover || '',
    visibility: c.visibility,
    workCount: c.work_count ?? workIds.length,
    workIds,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    mine: viewerId ? c.user_id === viewerId : false,
  };
}

add('GET', '/api/curations', async (ctx) => {
  const items = curations.listPublic(40).map((c) => curationPublic(c, ctx.user?.id || 0));
  return { items };
});

add('GET', '/api/users/:id/curations', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  if (!users.byId(id)) throw new HttpError(404, '用户不存在');
  const isSelf = ctx.user && ctx.user.id === id;
  const list = curations.listByUser(id);
  // 别人的私密合集不展示
  const items = list.filter((c) => isSelf || c.visibility === 'public').map((c) => curationPublic(c, ctx.user?.id || 0));
  return { items };
});

add('GET', '/api/curations/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const c = curations.byId(id);
  if (!c) throw new HttpError(404, '合集不存在');
  const owner = users.byId(c.user_id);
  const isOwner = ctx.user && ctx.user.id === c.user_id;
  if (c.visibility !== 'public' && !isOwner) throw new HttpError(403, '这是私密合集');
  const workIds = curations.workIds(id);
  const items = workIds.length
    ? works.list({ viewerId: ctx.user?.id || 0, limit: 60 }).items.filter((w) => workIds.includes(w.id))
    : [];
  return {
    curation: curationPublic({ ...c, username: owner?.username, display_name: owner?.display_name, avatar_color: owner?.avatar_color }, ctx.user?.id || 0),
    items,
  };
});

add('POST', '/api/curations', async (ctx) => {
  const title = cleanText(ctx.body.title, 40);
  if (!title) throw new HttpError(400, '请给合集起个名字');
  const description = cleanText(ctx.body.description || '', 200);
  const visibility = ctx.body.visibility === 'private' ? 'private' : 'public';
  const id = curations.create({ userId: ctx.user.id, title, description, visibility });
  return { curation: curationPublic(curations.byId(id), ctx.user.id) };
}, { auth: 'user', limit: 8 * 1024 });

add('PATCH', '/api/curations/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const c = curations.byId(id);
  if (!c) throw new HttpError(404, '合集不存在');
  if (c.user_id !== ctx.user.id) throw new HttpError(403, '只能改自己的合集');
  const patch = {};
  if (ctx.body.title !== undefined) {
    const t2 = cleanText(ctx.body.title, 40);
    if (!t2) throw new HttpError(400, '请给合集起个名字');
    patch.title = t2;
  }
  if (ctx.body.description !== undefined) patch.description = cleanText(ctx.body.description, 200);
  if (ctx.body.visibility !== undefined) patch.visibility = ctx.body.visibility === 'private' ? 'private' : 'public';
  curations.update(id, patch);
  return { curation: curationPublic(curations.byId(id), ctx.user.id) };
}, { auth: 'user', limit: 8 * 1024 });

add('DELETE', '/api/curations/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const c = curations.byId(id);
  if (!c) throw new HttpError(404, '合集不存在');
  if (c.user_id !== ctx.user.id) throw new HttpError(403, '只能删自己的合集');
  curations.remove(id);
  return { deleted: true };
}, { auth: 'user', body: false });

// 往合集里加作品 —— **只能加自己的作品**
add('POST', '/api/curations/:id/works', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const c = curations.byId(id);
  if (!c) throw new HttpError(404, '合集不存在');
  if (c.user_id !== ctx.user.id) throw new HttpError(403, '只能改自己的合集');
  const workId = clampInt(ctx.body.workId, 1, 1e9, 0);
  const w = works.byId(workId, ctx.user.id);
  if (!w) throw new HttpError(404, '作品不存在');
  if (w.author.id !== ctx.user.id) throw new HttpError(403, '只能把自己的作品放进合集');
  const added = curations.addWork(id, workId);
  // 第一件作品进来时自动拿它当封面 —— 否则合集卡永远是一块占位色
  if (added && !c.cover) {
    const cover = w.thumb || w.file || '';
    if (cover) curations.update(id, { cover });
  }
  return { added, curation: curationPublic(curations.byId(id), ctx.user.id) };
}, { auth: 'user', limit: 8 * 1024 });

add('DELETE', '/api/curations/:id/works/:workId', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const c = curations.byId(id);
  if (!c) throw new HttpError(404, '合集不存在');
  if (c.user_id !== ctx.user.id) throw new HttpError(403, '只能改自己的合集');
  curations.removeWork(id, clampInt(ctx.params.workId, 1, 1e9, 0));
  return { curation: curationPublic(curations.byId(id), ctx.user.id) };
}, { auth: 'user', body: false });

}
