/**
 * 私信 / 拉黑 / 通知。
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
// ---------------------------------------------------------------- 私信
// **治理是捆绑交付的，不是可选项。**
// 只做发送端而不做拉黑/举报/限流，等于给内容治理开了后门：
// 被审核拦下的导流、约炮请求，搬到私信里就完全合规了。

add('GET', '/api/messages', async (ctx) => {
  const list = conversations.listFor(ctx.user.id);
  const peers = publicUsers(list.map((c) => c.peerId));
  const peerMap = new Map(peers.map((p) => [p.id, p]));
  return {
    items: list.map((c) => ({ ...c, peer: peerMap.get(c.peerId) || null })),
    requests: conversations.requestsFor(ctx.user.id),
    sentRequests: conversations.sentRequests(ctx.user.id),
    unread: conversations.unreadCount(ctx.user.id),
  };
}, { auth: 'user' });

add('GET', '/api/messages/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const conv = conversations.byId(id);
  if (!conv) throw new HttpError(404, '会话不存在');
  const peerId = conversations.peerId(conv, ctx.user.id);
  if (blocks.blockedBy(ctx.user.id, peerId)) throw new HttpError(404, '会话不存在');
  conversations.markRead(id, ctx.user.id);
  const peer = publicUsers([peerId])[0] || null;
  return {
    messages: conversations.messages(id),
    peer,
    status: conv.status,
    peerId,
  };
}, { auth: 'user' });

add('POST', '/api/messages', async (ctx) => {
  const toUserId = clampInt(ctx.body.toUserId, 1, 1e9, 0);
  const raw = cleanText(ctx.body.content, 500);
  if (!toUserId) throw new HttpError(400, '不知道要发给谁');
  if (toUserId === ctx.user.id) throw new HttpError(400, '不能给自己发私信');
  if (!raw) throw new HttpError(400, '消息不能为空');
  assertMessageable(toUserId);
  if (blocks.isBlocked(toUserId, ctx.user.id)) throw new HttpError(403, '对方已拒收你的消息');
  if (blocks.isBlocked(ctx.user.id, toUserId)) throw new HttpError(403, '你已拉黑对方，解除后才能发消息');

  const conv = conversations.find(ctx.user.id, toUserId);
  // 频率限制：陌生人请求有配额，已建立的会话另算
  if (!conv || conv.status === 'pending') {
    if (!limiter(`msgreq:${ctx.user.id}`, 10, 60 * 60 * 1000)) {
      throw new HttpError(429, '发得太快了，后再试');
    }
  } else if (!limiter(`msg:${ctx.user.id}`, 60, 60 * 1000)) {
    throw new HttpError(429, '发得太快了，稍后再试');
  }
  // 被拒绝过要等一阵才能再发起（防骚扰，但留了出路）
  if (conv && conv.status === 'declined') {
    if (Date.now() - conv.updated_at < 30 * 60 * 1000) {
      throw new HttpError(403, '对方暂时不接受你的消息');
    }
    conversations.setStatus(conv.id, 'pending');
  }

  const t = guardText(raw, 'message', ctx.user.id, 'message', 0, '私信内容');
  const res = sendMessage(ctx.user.id, toUserId, t.text);
  return {
    ...res,
    pending: res.status === 'pending',
    message: res.status === 'pending' ? '消息已发出，等对方接受后才能继续聊' : '已发送',
  };
}, { auth: 'user', limit: 16 * 1024 });

add('POST', '/api/messages/:id/accept', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const conv = conversations.byId(id);
  if (!conv) throw new HttpError(404, '会话不存在');
  if (conv.user_b !== ctx.user.id) throw new HttpError(403, '无权处理该请求');
  conversations.setStatus(id, 'accepted');
  notifications.add({
    userId: conv.user_a,
    type: 'message_accepted',
    actorId: ctx.user.id,
    targetType: 'conversation',
    targetId: id,
    payload: { conversationId: id },
  });
  return { status: 'accepted', message: '已接受，现在可以继续聊' };
}, { auth: 'user' });

add('POST', '/api/messages/:id/decline', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const conv = conversations.byId(id);
  if (!conv) throw new HttpError(404, '会话不存在');
  if (conv.user_b !== ctx.user.id) throw new HttpError(403, '无权处理该请求');
  conversations.setStatus(id, 'declined');
  notifications.add({
    userId: conv.user_a,
    type: 'message_declined',
    actorId: ctx.user.id,
    targetType: 'conversation',
    targetId: id,
    payload: { conversationId: id },
  });
  return { status: 'declined', message: '已拒绝' };
}, { auth: 'user' });

add('POST', '/api/messages/:id/report', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const conv = conversations.byId(id);
  if (!conv) throw new HttpError(404, '会话不存在');
  if (conv.user_a !== ctx.user.id && conv.user_b !== ctx.user.id) {
    throw new HttpError(403, '无权举报该会话');
  }
  const reason = guardText(cleanText(ctx.body.reason, 200), 'report', ctx.user.id, 'report').text;
  if (reason.length < 2) throw new HttpError(400, '请简要说明举报原因');
  reports.create({ targetType: 'message', targetId: id, reporterId: ctx.user.id, reason });
  return { message: '已提交，我们会尽快处理' };
}, { auth: 'user', limit: 8 * 1024 });

// ---------------------------------------------------------------- 拉黑
add('POST', '/api/users/:id/block', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  if (id === ctx.user.id) throw new HttpError(400, '不能拉黑自己');
  if (!users.byId(id)) throw new HttpError(404, '用户不存在');
  blocks.add(ctx.user.id, id);
  return { blocked: true, message: '已拉黑：对方发不出消息，也看不到你的会话' };
}, { auth: 'user' });

add('POST', '/api/users/:id/unblock', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  blocks.remove(ctx.user.id, id);
  return { blocked: false, message: '已解除拉黑' };
}, { auth: 'user' });

add('GET', '/api/blocks', async (ctx) => ({ items: blocks.list(ctx.user.id) }), { auth: 'user' });

// ---------------------------------------------------------------- 通知
add('GET', '/api/notifications', async (ctx) => ({
  items: notifications.list(ctx.user.id, 40),
  unread: notifications.unreadCount(ctx.user.id),
}), { auth: 'user' });

add('POST', '/api/notifications/read', async (ctx) => {
  const ids = Array.isArray(ctx.body.ids) ? ctx.body.ids.map(Number).filter(Boolean) : [];
  const marked = ids.length ? notifications.markRead(ctx.user.id, ids) : notifications.markAllRead(ctx.user.id);
  return { marked, unread: notifications.unreadCount(ctx.user.id) };
}, { auth: 'user', limit: 8 * 1024 });

// 顶栏角标用：一次拿到两个未读数
add('GET', '/api/unread', async (ctx) => ({
  notifications: notifications.unreadCount(ctx.user.id),
  messages: conversations.unreadCount(ctx.user.id),
}), { auth: 'user' });

}
