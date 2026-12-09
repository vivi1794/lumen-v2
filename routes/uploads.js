/**
 * 上传票据 / 作品发布 / 删除 / 下架原语 / 点赞收藏书签。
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
  THEME_CHAMPION_POINTS,
  TICKET_TTL_MS,
  TIERS,
  UPLOAD_DIR,
  UPLOAD_EXTS,
  UPLOAD_SLOTS,
  VIDEO_BODY_LIMIT,
  VIDEO_EXTS,
  acceptBattle,
  adminRedemptions,
  afterVote,
  assertMessageable,
  autoJoinByTag,
  awardPoints,
  blocks,
  bookmarks,
  bucket,
  checkImage,
  imageReviewDecision,
  checkSmsCode,
  clampInt,
  cleanText,
  clearSession,
  closeBrief,
  closeSeason,
  collectOrphanFiles,
  comments,
  consents,
  conversations,
  createBattle,
  createBrief,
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
  getBrief,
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
  joinBrief,
  json,
  ladder,
  legalDoc,
  legalVersions,
  lexicon,
  likes,
  limiter,
  listBattles,
  listBriefs,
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
  settleBrief,
  settleDueBattles,
  settleDueSeasons,
  smsCodes,
  smsProvider,
  sniffImage,
  sniffVideo,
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
  aiDetect,
} from "./shared.js";

export function register(add) {
// ---------------------------------------------------------------- 上传票据
// 上传拆成两步：先申请票据拿到每个尺寸的上传目标，再把图片字节直传过去，
// 最后只提交「引用」。图片因此不必以 base64 塞进 JSON 请求体（base64 会让请求体膨胀约 33%），
// 接上对象存储后图片更是完全不经过应用服务器。

/** 尺寸档位：full 大图 / md 详情页中图 / thumb 列表缩略图 */

add('POST', '/api/uploads/tickets', async (ctx) => {
  if (!limiter(`ticket:${ctx.user.id}`, 60, 60 * 60 * 1000)) throw new HttpError(429, '操作过于频繁，请稍后再试');
  const b = ctx.body;
  const kind = b.kind === 'practice' ? 'practice' : 'showcase';
  const list = Array.isArray(b.slots) ? b.slots.slice(0, 4) : [];
  if (!list.length) throw new HttpError(400, '没有选择文件');

  const stamp = Date.now();
  const rand = crypto.randomBytes(4).toString('hex');
  const slots = [];
  for (const s of list) {
    const name = String(s?.slot || '');
    const spec = UPLOAD_SLOTS[name];
    if (!spec) throw new HttpError(400, '上传档位无效');
    const contentType = String(s?.contentType || 'image/jpeg');
    // 视频档走视频格式白名单，其余档位走图片白名单 —— 两套不混。
    const isVideo = spec.kind === 'video';
    const ext = isVideo ? VIDEO_EXTS[contentType] : UPLOAD_EXTS[contentType];
    if (!ext) throw new HttpError(400, isVideo ? '仅支持 MP4 / WebM 视频' : '仅支持 JPG / PNG / WebP');
    if (!clampInt(s?.bytes, 0, spec.maxBytes, 0)) throw new HttpError(400, '文件数据缺失');
    slots.push({
      slot: name,
      key: `w-${stamp}-${rand}${spec.suffix}.${ext}`,
      ext,
      contentType,
      maxBytes: spec.maxBytes,
      bytes: clampInt(s?.bytes, 0, spec.maxBytes, 0),
      uploaded: false,
      url: '',
    });
  }

  const id = crypto.randomBytes(16).toString('hex');
  const expiresAt = Date.now() + TICKET_TTL_MS;
  uploadTickets.create({ id, userId: ctx.user.id, kind, slots, expiresAt });

  const storage = getStorage();
  const targets = slots.map((s) => {
    if (storage.kind === 's3') {
      // 对象存储：返回预签名 URL，浏览器直接 PUT 上去，不经过应用服务器
      const t = storage.presignPut(storage.objectKey(s.key), {
        contentType: s.contentType,
        expiresSec: Math.floor(TICKET_TTL_MS / 1000),
      });
      return { slot: s.slot, url: t.url, method: 'PUT', headers: t.headers, external: true };
    }
    // 本地：走本站的直传端点，由服务端落盘。
    // 视频走单独的端点 —— 体积上限差两个数量级，不该和图片共用一个限额。
    if (s.slot === 'video') {
      return {
        slot: s.slot,
        url: `/api/uploads/putv/${id}`,
        method: 'POST',
        headers: { 'content-type': s.contentType },
        external: false,
      };
    }
    return {
      slot: s.slot,
      url: `/api/uploads/put/${id}/${s.slot}`,
      method: 'POST',
      headers: { 'content-type': s.contentType },
      external: false,
    };
  });

  return { ticketId: id, kind, targets, expiresAt };
}, { auth: 'user', limit: 64 * 1024 });

add('POST', '/api/uploads/put/:ticketId/:slot', async (ctx) => {
  const t = uploadTickets.byId(String(ctx.params.ticketId || ''));
  if (!t) throw new HttpError(404, '上传票据不存在或已过期');
  if (t.userId !== ctx.user.id) throw new HttpError(403, '无权使用该上传票据');
  if (t.state !== 'pending') throw new HttpError(409, '该上传票据已被使用');
  if (t.expiresAt < Date.now()) throw new HttpError(410, '上传票据已过期，请重新上传');
  const slotName = String(ctx.params.slot || '');
  const slot = t.slots.find((s) => s.slot === slotName);
  if (!slot) throw new HttpError(400, '上传档位无效');
  // 视频走专用端点（体积上限差两个数量级），这里只收图片
  if (slot.slot === 'video') throw new HttpError(400, '视频请走视频上传端点');
  if (slot.uploaded) throw new HttpError(409, '该尺寸已经上传过了');

  const buf = ctx.raw || Buffer.alloc(0);
  if (!buf.length) throw new HttpError(400, '没有收到图片数据');
  if (buf.length > slot.maxBytes) {
    throw new HttpError(413, `图片过大（上限 ${Math.round(slot.maxBytes / 1048576)}MB），请压缩后重试`);
  }
  const ext = sniffImage(buf);
  if (!ext) throw new HttpError(400, '图片内容校验失败，请更换文件');
  if (ext !== slot.ext) throw new HttpError(400, '图片格式与声明不一致');

  const saved = await getStorage().save(slot.key, buf);
  slot.uploaded = true;
  slot.url = saved.url;
  slot.bytes = buf.length;
  uploadTickets.saveSlots(t.id, t.slots);
  return { slot: slot.slot, url: saved.url, bytes: saved.bytes };
}, { auth: 'user', raw: true, limit: 7 * 1024 * 1024 });

/**
 * 视频原片直传。
 *
 * 与图片分开的原因有两个：
 *   ① 体积上限差两个数量级（100MB vs 6MB），共用一个限额要么卡死视频、要么把图片端点撑开
 *   ② 校验逻辑不同 —— 图片看魔数，视频看容器格式（ftyp / EBML）
 *
 * 原片直传、不转码：服务端没有编解码能力，转码要引入外部依赖。
 */
add('POST', '/api/uploads/putv/:ticketId', async (ctx) => {
  const t = uploadTickets.byId(String(ctx.params.ticketId || ''));
  if (!t) throw new HttpError(404, '上传票据不存在或已过期');
  if (t.userId !== ctx.user.id) throw new HttpError(403, '无权使用该上传票据');
  if (t.state !== 'pending') throw new HttpError(409, '该上传票据已被使用');
  if (t.expiresAt < Date.now()) throw new HttpError(410, '上传票据已过期，请重新上传');
  const slot = t.slots.find((s) => s.slot === 'video');
  if (!slot) throw new HttpError(400, '该票据没有视频档位');
  if (slot.uploaded) throw new HttpError(409, '该视频已经上传过了');

  const buf = ctx.raw || Buffer.alloc(0);
  if (!buf.length) throw new HttpError(400, '没有收到视频数据');
  if (buf.length > slot.maxBytes) {
    throw new HttpError(413, `视频过大（上限 ${Math.round(slot.maxBytes / 1048576)}MB），请压缩后重试`);
  }
  const ext = sniffVideo(buf);
  if (!ext) throw new HttpError(400, '视频内容校验失败，请更换文件');
  if (ext !== slot.ext) throw new HttpError(400, '视频格式与声明不一致');

  const saved = await getStorage().save(slot.key, buf);
  slot.uploaded = true;
  slot.url = saved.url;
  slot.bytes = buf.length;
  uploadTickets.saveSlots(t.id, t.slots);
  return { slot: slot.slot, url: saved.url, bytes: saved.bytes };
}, { auth: 'user', raw: true, limit: VIDEO_BODY_LIMIT });

add('POST', '/api/uploads/confirm/:ticketId/:slot', async (ctx) => {
  const ticketId = String(ctx.params.ticketId || '');
  const ticket = uploadTickets.byId(ticketId);
  if (!ticket) throw new HttpError(404, '上传票据不存在或已过期');
  if (ticket.userId !== ctx.user.id) throw new HttpError(403, '无权使用该上传票据');
  if (ticket.state !== 'pending') throw new HttpError(409, '该上传票据已被使用');
  if (ticket.expiresAt < Date.now()) throw new HttpError(410, '上传票据已过期，请重新上传');

  const slotName = String(ctx.params.slot || '');
  const slot = ticket.slots.find((s) => s.slot === slotName);
  if (!slot) throw new HttpError(400, '上传档位无效');
  if (slot.uploaded) throw new HttpError(409, '该档位已经确认过了');

  const storage = getStorage();
  if (storage.kind !== 's3' || typeof storage.headObject !== 'function') {
    throw new HttpError(400, '当前存储不支持外部上传确认');
  }
  const object = await storage.headObject(slot.key);
  if (!object) throw new HttpError(400, '对象存储中没有找到上传文件');
  if (!Number.isSafeInteger(object.bytes) || object.bytes < 1 || object.bytes > slot.maxBytes || object.bytes !== slot.bytes) {
    throw new HttpError(400, '上传文件大小与票据不符');
  }

  return transaction(() => {
    const current = uploadTickets.byId(ticketId);
    if (!current) throw new HttpError(404, '上传票据不存在或已过期');
    if (current.userId !== ctx.user.id) throw new HttpError(403, '无权使用该上传票据');
    if (current.state !== 'pending') throw new HttpError(409, '该上传票据已被使用');
    if (current.expiresAt < Date.now()) throw new HttpError(410, '上传票据已过期，请重新上传');
    const currentSlot = current.slots.find((s) => s.slot === slotName);
    if (!currentSlot) throw new HttpError(400, '上传档位无效');
    if (currentSlot.uploaded) throw new HttpError(409, '该档位已经确认过了');
    if (currentSlot.key !== slot.key || currentSlot.bytes !== object.bytes || currentSlot.maxBytes !== slot.maxBytes) {
      throw new HttpError(409, '上传票据已变化，请重新上传');
    }

    currentSlot.uploaded = true;
    currentSlot.url = storage.url(storage.objectKey(currentSlot.key));
    currentSlot.bytes = object.bytes;
    uploadTickets.saveSlots(current.id, current.slots);
    return { slot: currentSlot.slot, url: currentSlot.url, bytes: currentSlot.bytes };
  });
}, { auth: 'user' });

add('POST', '/api/works', async (ctx) => {
  if (!limiter(`upload:${ctx.user.id}`, 30, 60 * 60 * 1000)) throw new HttpError(429, '发布过于频繁，请稍后再试');
  const b = ctx.body;
  const title = cleanText(b.title, 60);
  if (!title) throw new HttpError(400, '请填写作品标题');

  const descInput = cleanText(b.description, 900);
  const tags = (Array.isArray(b.tags) ? b.tags : [])
    .map((t) => cleanText(String(t), 14).replace(/^#/, ''))
    .filter(Boolean)
    .slice(0, 6);

  const t = guardText(`${title}\n${descInput}\n${tags.join(' ')}`, 'work', ctx.user.id, 'work', 0, '作品信息');
  // 打码：分别处理标题与简介，避免把换行结构当成命中区
  let titleOut = title;
  let descOut = descInput;
  if (t.action === 'mask') {
    titleOut = moderator.filter(title).text;
    descOut = moderator.filter(descInput).text;
  }

  // 图片来源有两条路：
  // ① uploadId —— 已通过票据直传落到存储上，这里只登记引用（当前前端走这条）
  // ② image(base64) —— 旧链路，保留以兼容既有调用方
  //
  // 视频作品走 uploadId 且必须带封面：原片 100MB，不能以 base64 进 JSON 请求体。
  const mediaType = b.mediaType === 'video' ? 'video' : 'photo';
  let fileUrl = '';
  let fileMdUrl = '';
  let thumbUrl = '';
  let videoUrl = '';
  let videoBytes = 0;
  let ticket = null;
  if (b.uploadId) {
    ticket = uploadTickets.byId(String(b.uploadId));
    if (!ticket) throw new HttpError(404, '上传票据不存在');
    if (ticket.userId !== ctx.user.id) throw new HttpError(403, '无权使用该上传票据');
    if (ticket.state !== 'pending') throw new HttpError(409, '该上传票据已被使用');
    if (ticket.expiresAt < Date.now()) throw new HttpError(410, '上传票据已过期，请重新上传');
    if (mediaType === 'video') {
      const vSlot = ticket.slots.find((s) => s.slot === 'video');
      if (!vSlot || !vSlot.uploaded || !vSlot.url) throw new HttpError(400, '视频尚未上传完成');
      const pSlot = ticket.slots.find((s) => s.slot === 'poster');
      if (!pSlot || !pSlot.uploaded || !pSlot.url) throw new HttpError(400, '封面尚未上传完成');
      videoUrl = vSlot.url;
      videoBytes = vSlot.bytes || 0;
      // 封面兼作缩略图与详情页图 —— 视频详情页首帧就用它
      fileUrl = pSlot.url;
      fileMdUrl = pSlot.url;
      thumbUrl = pSlot.url;
    } else {
      const fullSlot = ticket.slots.find((s) => s.slot === 'full');
      if (!fullSlot || !fullSlot.uploaded || !fullSlot.url) throw new HttpError(400, '图片尚未上传完成');
      fileUrl = fullSlot.url;
      const mdSlot = ticket.slots.find((s) => s.slot === 'md');
      fileMdUrl = mdSlot && mdSlot.uploaded ? mdSlot.url : '';
      const thSlot = ticket.slots.find((s) => s.slot === 'thumb');
      thumbUrl = thSlot && thSlot.uploaded ? thSlot.url : fileUrl;
    }
  } else if (mediaType === 'video') {
    throw new HttpError(400, '视频作品请通过上传流程提交');
  } else {
    const full = await saveUpload(`w-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`, b.image, { maxBytes: 6 * 1024 * 1024 });
    fileUrl = full.url;
    let thumb = full;
    if (b.thumb && b.thumb !== b.image) {
      try {
        thumb = await saveUpload(`t-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`, b.thumb, { maxBytes: 1.5 * 1024 * 1024 });
      } catch {
        thumb = full;
      }
    }
    thumbUrl = thumb.url;
  }

  const width = clampInt(b.width, 0, 40000, 0);
  const height = clampInt(b.height, 0, 40000, 0);
  const color = typeof b.color === 'string' && /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#1a1a1a';
  const kind = b.kind === 'practice' ? 'practice' : 'showcase';

  // 下载门槛：由摄影师自己设置，作用在 1800px 大图档上。
  // 积分下载的积分归摄影师，平台不抽成（与社区公约第七条一致）。
  const policy = ['none', 'free', 'points'].includes(b.downloadPolicy) ? b.downloadPolicy : 'none';
  // 这里允许 0，才能区分「没填」与「填了 0」；下限判断放在下一行单独做
  const dlPoints = policy === 'points' ? clampInt(b.downloadPoints, 0, 100000, 0) : 0;
  if (policy === 'points' && dlPoints < 1) throw new HttpError(400, '请设置下载所需积分');

  // AIGC 声明：勾了「本作品由 AI 生成或辅助生成」就**必须**填工具与流程说明。
  // 这不是可选的补充说明 —— 赛道隔离靠它兜底：没说实话的作品进不了 AIGC 赛道，
  // 事后被审核确认冒充实拍则禁赛 + 扣分 + 记风控。
  const isAi = b.isAi === true || b.isAi === 1 || b.isAi === '1';
  let aiTool = '';
  let aiNote = '';
  if (isAi) {
    aiTool = cleanText(b.aiTool, 60);
    aiNote = cleanText(b.aiNote, 400);
    if (!aiTool) throw new HttpError(400, '请填写使用的 AI 生成工具');
    if (!aiNote) throw new HttpError(400, '请说明 AI 生成流程');
  }
  const duration = mediaType === 'video' ? clampInt(b.duration, 0, 36000, 0) : 0;

  // 未审/需复核始终进待审队列；手动开关还会让机器已通过的作品也先审后发。
  // 只有明确通过且手动开关关闭时才直接公开。
  const imageVerdict = await checkImage(thumbUrl || fileUrl);
  const reviewOn = worksReviewOn();
  const imageDecision = imageReviewDecision(imageVerdict, reviewOn);
  if (imageDecision.action === 'reject') throw new HttpError(422, '作品未通过图片审核');
  const { moderationStatus, pendingReview } = imageDecision;
  // AI 自动检测的接入位。没配检测能力时**明确返回「没审」**，不能当成「没问题」。
  const aiVerdict = isAi ? await aiDetect(thumbUrl || fileUrl) : null;

  const id = works.create({
    userId: ctx.user.id,
    title: titleOut,
    description: descOut,
    tags,
    kind,
    camera: cleanText(b.camera, 40),
    lens: cleanText(b.lens, 40),
    aperture: cleanText(b.aperture, 20),
    shutter: cleanText(b.shutter, 20),
    iso: cleanText(b.iso, 12),
    file: fileUrl,
    fileMd: fileMdUrl,
    thumb: thumbUrl,
    color,
    width,
    height,
    status: 'published',
    downloadPolicy: policy,
    downloadPoints: dlPoints,
    moderationStatus,
    moderationNote: pendingReview
      ? `机器审核：${imageVerdict?.reason || imageVerdict?.action || '需人工复核'}`
      : aiVerdict
        ? `AI 检测：${aiVerdict.reason || aiVerdict.action}`
        : '',
    mediaType,
    isAi,
    aiTool,
    aiNote,
    videoUrl,
    duration,
    videoBytes,
  });
  // 票据一次性：作品建成才作废。建失败的话，已直传的文件会由 GC 当作孤儿回收
  if (ticket) uploadTickets.consume(ticket.id);
  // 主题挑战自动参赛：窗口内发布带命题标签的作品即视为参赛（设计文档 §3.1）
  const briefs = autoJoinByTag(ctx.user.id, id, tags);
  // 作品说明里也可以 @ 人（游伟提的"发作品也能 @"）
  notifyMentions(descOut, { actorId: ctx.user.id, targetType: 'work', targetId: id });
  if (t.action !== 'ok') modlogs.add({ targetType: 'work', targetId: id, userId: ctx.user.id, action: t.action, categories: '', excerpt: titleOut });
  const earned = kind === 'practice' ? POINT_RULES.practice : POINT_RULES.publish;
  awardPoints(ctx.user.id, earned, kind === 'practice' ? '发布练习作品' : '发布作品');
  return {
    work: works.byId(id, ctx.user.id),
    hint: t.hint || '',
    pointsEarned: earned,
    moderationStatus,
    pendingReview,
    briefs,
  };
}, { auth: 'user', limit: 12 * 1024 * 1024 });

add('DELETE', '/api/works/:id', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  const w = works.byId(id, 0);
  if (!w) throw new HttpError(404, '作品不存在');
  if (w.author.id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, '无权删除');
  // 软删除与冲正在同一个事务里：冲正出岔子就整体回滚，
  // 不会出现「作品已经没了、那 30 分却还挂着」的半截状态。
  takeDownWork(id, ctx.user.id);
  // 不删除文件：已结算的对决仍要显示参赛作品配图，文件清理由管理员的后台动作负责
  return { deleted: true };
}, { auth: 'user', body: false });


add('POST', '/api/works/:id/like', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  if (!liveWork(id)) throw new HttpError(404, '作品不存在');
  return likes.toggle(ctx.user.id, id);
}, { auth: 'user', body: false });

add('POST', '/api/works/:id/bookmark', async (ctx) => {
  const id = clampInt(ctx.params.id, 1, 1e9, 0);
  if (!liveWork(id)) throw new HttpError(404, '作品不存在');
  return bookmarks.toggle(ctx.user.id, id);
}, { auth: 'user', body: false });

add('GET', '/api/me/bookmarks', async (ctx) => ({ items: bookmarks.listByUser(ctx.user.id) }), { auth: 'user' });

}
