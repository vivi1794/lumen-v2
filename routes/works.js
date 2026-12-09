/**
 * 作品浏览与下载。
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
// ---------------------------------------------------------------- 作品
add('GET', '/api/works', async (ctx) => {
  const q = ctx.query;
  const limit = clampInt(q.get('limit'), 1, 48, 24);
  const page = clampInt(q.get('page'), 1, 500, 1);
  const res = works.list({
    viewerId: ctx.user?.id || 0,
    isAdmin: ctx.user?.role === 'admin',
    sort: q.get('sort') === 'hot' ? 'hot' : q.get('sort') === 'advice' ? 'advice' : 'latest',
    kind: q.get('kind') === 'practice' ? 'practice' : q.get('kind') === 'showcase' ? 'showcase' : '',
    // 两个正交的过滤维度：media（photo/video）与 ai（0/1）
    media: q.get('media') === 'photo' ? 'photo' : q.get('media') === 'video' ? 'video' : '',
    ai: q.get('ai') === '1' ? '1' : q.get('ai') === '0' ? '0' : '',
    tag: cleanText(q.get('tag') || '', 20),
    q: cleanText(q.get('q') || '', 40),
    authorId: clampInt(q.get('author'), 0, 1e9, 0),
    limit,
    offset: (page - 1) * limit,
  });
  return { ...res, page };
});

add('GET', '/api/works/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const w = works.byId(id, ctx.user?.id || 0);
  if (!w) throw new HttpError(404, '作品不存在或已被移除');
  if (w.status !== 'published' && ctx.user?.role !== 'admin' && ctx.user?.id !== w.author.id) {
    throw new HttpError(403, w.status === 'removed' ? '该作品已被移除' : '该作品正在审核中');
  }
  // 待审作品：只有作者与管理员能打开
  if (
    w.moderationStatus === 'pending' &&
    ctx.user?.role !== 'admin' &&
    ctx.user?.id !== w.author.id
  ) {
    throw new HttpError(403, '该作品正在审核中');
  }
  const best = comments.bestOf(id);
  const uid = ctx.user?.id || 0;
  const isAuthor = uid && w.author.id === uid;
  const isAdmin = ctx.user?.role === 'admin';
  const owned = uid ? workDownloads.hasPaid(id, uid) : false;
  // 本次下载实际要扣多少分：作者本人、管理员、已付费过的人都是 0
  const cost = w.downloadPolicy === 'points' && !isAuthor && !isAdmin && !owned ? w.downloadPoints : 0;
  return {
    work: w,
    bestAdvice: best ? { id: best.id, content: best.content } : null,
    download: {
      policy: w.downloadPolicy,
      points: w.downloadPoints,
      count: workDownloads.countByWork(id),
      owned,
      cost,
      free: w.downloadPolicy === 'free',
    },
  };
});

// ---------------------------------------------------------------- 下载
// 门槛由摄影师自己设置，作用在 1800px 大图档上：
//   none   —— 不开放下载
//   free   —— 自由下载
//   points —— 积分下载，积分从下载者转到摄影师，平台不抽成
add('POST', '/api/works/:id/download', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const w = works.rawForDownload(id);
  if (!w) throw new HttpError(404, '作品不存在');
  if (w.status !== 'published' && ctx.user.role !== 'admin' && w.user_id !== ctx.user.id) {
    throw new HttpError(403, '该作品暂时不可下载');
  }
  const policy = w.download_policy || 'none';
  if (policy === 'none') throw new HttpError(400, '作者没有开放下载');

  const isAuthor = w.user_id === ctx.user.id;
  const isAdmin = ctx.user.role === 'admin';

  // 先把文件准备好，再扣分 —— 反过来的话，文件读不到就会「扣了分却拿不到东西」
  // 视频作品下载的是**原片**，照片作品下载的是大图档 —— 门槛管的都是「大件」。
  const isVideo = (w.media_type || 'photo') === 'video';
  const sourceUrl = isVideo ? w.video_url : w.file;
  const storage = getStorage();
  const key = storage.keyFromUrl(sourceUrl);
  if (!key) throw new HttpError(500, '文件地址无效');
  const safeTitle = String(w.title || 'photo').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60);
  const ext = isVideo ? (key.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4') : 'jpg';
  const filename = `${safeTitle}.${ext}`;

  let localBuf = null;
  if (storage.kind === 'local') {
    try {
      localBuf = fs.readFileSync(path.join(UPLOAD_DIR, key));
    } catch {
      throw new HttpError(404, '文件已不在服务器上');
    }
  }

  let cost = 0;
  if (policy === 'points' && !isAuthor && !isAdmin) {
    // 积分档：同一个人对同一件作品只扣一次，之后再下载免费
    if (!workDownloads.hasPaid(id, ctx.user.id)) {
      cost = Math.max(0, Math.round(w.download_points || 0));
      if (cost > 0) {
        transferPoints(ctx.user.id, w.user_id, cost, `下载作品《${w.title}》`, { type: 'download', id });
      }
    }
  }
  workDownloads.record({ workId: id, userId: ctx.user.id, cost });

  if (storage.kind === 'local') {
    // 本地磁盘：直接把字节送出去，URL 不外泄
    ctx.res.writeHead(200, {
      'content-type': isVideo ? `video/${ext}` : 'application/octet-stream',
      'content-disposition': `attachment; filename="photo.${ext}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'content-length': localBuf.length,
      'cache-control': 'no-store',
      'x-download-cost': String(cost),
      'x-download-filename': encodeURIComponent(filename),
    });
    ctx.res.end(localBuf);
    return undefined;
  }

  // 对象存储：给预签名 GET，浏览器直接去对象存储取，图片不过应用服务器
  const target = storage.presignGet(storage.objectKey(key), { expiresSec: 300 });
  return { url: target.url, filename, cost };
}, { auth: 'user', body: false });

}
